jest.mock('../../application/application', () => ({ __esModule: true, default: { sendToMain: jest.fn() } }));
const mockRoute = { proxy: null as any, proxyState: 'none', proxyId: null as string | null };
jest.mock('../../Manager/Manager', () => ({ __esModule: true, default: { GetSteamAccountLinkedData: () => mockRoute } }));
jest.mock('../../newStorage/SteamAccountStorage', () => ({ __esModule: true, default: { EditData: jest.fn() } }));

import nock from 'nock';
import SteamAccount from '../SteamAccount';
import { GIFT_OFFER_TIMING, parseGiftOffers } from '../Functions/giftOffers';
import { STEAM_MOBILE_USER_AGENT } from '../Functions/steamUserAgent';

// Подарочные обмены (SDA-67): принимается только то, где с нашей стороны предметов нет.

const STEAM_ID = '76561198000000001';
const TOKEN = 'synthetic.web.token';
const PARTNER_ACCOUNT_ID = 39734273;
const PARTNER_ID64 = '76561198000000001';
const item = { appid: 730, contextid: '2', assetid: '1', amount: '1' };
const offer = (over: Record<string, unknown> = {}) => ({
    tradeofferid: '5000000001', accountid_other: PARTNER_ACCOUNT_ID, trade_offer_state: 2, is_our_offer: false,
    items_to_receive: [item], ...over,
});
const listBody = (...offers: object[]) => ({ response: { trade_offers_received: offers } });

const account = (id = 'gift-test') => {
    const instance = new SteamAccount({ id, accountName: 'fake', maFile: {}, secondary: {} } as any);
    instance.community.setCookies([`steamLoginSecure=${STEAM_ID}%7C%7C${TOKEN}`, 'sessionid=synthetic-session']);
    return instance;
};
const api = () => nock('https://api.steampowered.com', { reqheaders: { 'user-agent': STEAM_MOBILE_USER_AGENT } });
const list = (body: object, status = 200) => api().get('/IEconService/GetTradeOffers/v1/')
    .query(query => query.access_token === TOKEN && query.get_received_offers === '1' && query.active_only === '1')
    .reply(status, body);

beforeEach(() => {
    nock.disableNetConnect();
    GIFT_OFFER_TIMING.betweenAcceptsMs = 0;
    mockRoute.proxy = null; mockRoute.proxyState = 'none'; mockRoute.proxyId = null;
});
afterEach(() => {
    const pending = nock.pendingMocks();
    nock.cleanAll(); nock.enableNetConnect(); jest.restoreAllMocks();
    expect(pending).toEqual([]);
});

describe('which offers are gifts', () => {
    it('we give nothing and receive something -> gift, with the sender SteamID64', () => {
        expect(parseGiftOffers(listBody(offer()))).toEqual([{ id: '5000000001', partner: PARTNER_ID64, items: 1 }]);
        expect(parseGiftOffers(listBody(offer({ items_to_give: [] })))).toHaveLength(1);
    });

    it.each([
        ['we give an item', { items_to_give: [item] }],
        ['items_to_give is not a list', { items_to_give: {} }],
        ['items_to_give is null', { items_to_give: null }],
        ['nothing to receive', { items_to_receive: [] }],
        ['items_to_receive missing', { items_to_receive: undefined }],
        ['not active (accepted)', { trade_offer_state: 3 }],
        ['in escrow', { trade_offer_state: 11 }],
        ['our own offer', { is_our_offer: true }],
        ['is_our_offer missing', { is_our_offer: undefined }],
        ['offer id is not a number', { tradeofferid: '1/../../x' }],
        ['offer id is numeric type', { tradeofferid: 5000000001 }],
        ['no sender', { accountid_other: undefined }],
        ['sender is not an account id', { accountid_other: '39734273' }],
    ])('%s -> left alone', (_name, over) => {
        expect(parseGiftOffers(listBody(offer(over)))).toEqual([]);
    });

    it.each([null, undefined, 'text', [], {}, { response: {} }, { response: { trade_offers_received: {} } }, listBody(null as any, 'x' as any)])(
        'unexpected response %p -> nothing', (body) => {
            expect(parseGiftOffers(body)).toEqual([]);
        });
});

describe('SteamAccount.acceptGiftOffers', () => {
    it('accepts the gift with the account session and leaves the offer where we give items', async () => {
        list(listBody(offer(), offer({ tradeofferid: '5000000002', items_to_give: [item] })));
        let form: any;
        nock('https://steamcommunity.com', { reqheaders: { referer: 'https://steamcommunity.com/tradeoffer/5000000001/' } })
            .matchHeader('cookie', /sessionid=synthetic-session/)
            .post('/tradeoffer/5000000001/accept', body => { form = body; return true; })
            .reply(200, { tradeid: '777' });
        expect(await account().acceptGiftOffers()).toEqual([{ id: '5000000001', ok: true }]);
        expect(form).toEqual({ sessionid: 'synthetic-session', serverid: '1', tradeofferid: '5000000001', partner: PARTNER_ID64, captcha: '' });
    });

    it('no gifts -> nothing is sent to steamcommunity.com', async () => {
        list(listBody(offer({ items_to_give: [item] })));
        expect(await account().acceptGiftOffers()).toEqual([]);
    });

    it("Steam refuses one gift: its reason is kept and the next gift is still accepted", async () => {
        list(listBody(offer(), offer({ tradeofferid: '5000000002' })));
        nock('https://steamcommunity.com').post('/tradeoffer/5000000001/accept').reply(500, { strError: 'There was an error accepting this trade offer. (28)' });
        nock('https://steamcommunity.com').post('/tradeoffer/5000000002/accept').reply(200, { tradeid: '778' });
        expect(await account().acceptGiftOffers()).toEqual([
            { id: '5000000001', ok: false, reason: 'There was an error accepting this trade offer. (28)' },
            { id: '5000000002', ok: true },
        ]);
    });

    it('a reply that asks for a confirmation is not counted as accepted', async () => {
        list(listBody(offer()));
        nock('https://steamcommunity.com').post('/tradeoffer/5000000001/accept').reply(200, { tradeid: null, needs_mobile_confirmation: true });
        expect(await account().acceptGiftOffers()).toEqual([{ id: '5000000001', ok: false, reason: 'not completed' }]);
    });

    it('the list request fails: the error carries the status and never the token', async () => {
        list({}, 403);
        const error = await account().acceptGiftOffers().catch(err => err);
        expect(error.reason).toBe('HTTP 403');
        expect(String(error.message) + String(error.stack)).not.toContain(TOKEN);
    });

    it.each([
        ['archived', (instance: SteamAccount) => { instance.params.deleted = true; }],
        ['its proxy is missing', (instance: SteamAccount) => { instance.proxyState = 'missing'; }],
        ['the sign-in failed', (instance: SteamAccount) => { instance.sessionError = new Error('expired'); }],
        ['not signed in yet', (instance: SteamAccount) => { instance.community.steamID = null as any; }],
    ])('account that is %s is skipped without a request', async (_name, change) => {
        const instance = account();
        change(instance);
        expect(await instance.acceptGiftOffers()).toBeNull();
    });

    it('archived while the list was loading: the gift is not accepted', async () => {
        const instance = account();
        api().get('/IEconService/GetTradeOffers/v1/').query(true).reply(200, () => {
            instance.editParams({ deleted: true });
            return listBody(offer());
        });
        await expect(instance.acceptGiftOffers()).rejects.toMatchObject({ code: 'STALE_OPERATION' });
    });
});
