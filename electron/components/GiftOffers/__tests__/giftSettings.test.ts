jest.mock('../../SteamAccount/steamAccountManager', () => ({ __esModule: true, default: { objects: [] } }));
jest.mock('../../AppSettings/backgroundMode', () => ({ __esModule: true, default: { getSettings: () => ({ autoAcceptGifts: false }) } }));
jest.mock('../../application/application', () => ({ __esModule: true, default: { sendToMain: jest.fn() } }));

import { DEFAULT_GIFT_SETTINGS, GIFT_LIMITS, parseGiftPatch, sanitizeGiftLog, sanitizeGiftSettings } from '../giftSettings';
import GiftOffersStorage, { GIFT_OFFERS_KEY, GIFT_OFFERS_LOG_KEY } from '../../newStorage/GiftOffersStorage';
import createStore from '../../newStorage/createStore';
import GiftOffersChannels from '../../../interfaces/IpcChannels/GiftOffersChannels';
import { giftOffersGetListener, giftOffersSaveListener } from '../Listeners/giftOffersListeners';
import { getGiftSettings, saveGiftSettings } from '../../SteamAccount/giftAutoAccept';
import { setMainLanguage } from '../../../i18n';

// Настройки и журнал подарочных обменов (SDA-48): что принимается из config.json и из окна.

const ID = '76561198000000001';
const OTHER = '76561198000000002';
const entry = (over: object = {}) => ({ time: 1, accountId: 'a', accountName: 'login', offerId: '5000000001', partner: ID, items: 1, ...over });

beforeAll(() => setMainLanguage('en'));
beforeEach(() => {
    const store = createStore();
    store.delete(GIFT_OFFERS_KEY);
    store.delete(GIFT_OFFERS_LOG_KEY);
    saveGiftSettings(DEFAULT_GIFT_SETTINGS);
});

describe('stored settings', () => {
    it.each([undefined, null, 42, 'yes', [], [true]])('missing or garbage (%p) -> defaults', (raw) => {
        expect(sanitizeGiftSettings(raw)).toEqual(DEFAULT_GIFT_SETTINGS);
    });

    it('defaults: gifts from anyone, every account, every 3 minutes, escrow not checked', () => {
        expect(DEFAULT_GIFT_SETTINGS).toEqual({ senders: 'anyone', allowedSenders: [], skipEscrow: false, intervalMinutes: 3, scope: 'all', groupIds: [] });
    });

    it('each unusable field falls back on its own; the usable ones are kept, lists without repeats', () => {
        expect(sanitizeGiftSettings({
            senders: 'everyone', allowedSenders: [ID, ID, OTHER], skipEscrow: 'true', intervalMinutes: 0, scope: 'groups', groupIds: ['g1', 'g1'], extra: 1,
        })).toEqual({ ...DEFAULT_GIFT_SETTINGS, allowedSenders: [ID, OTHER], scope: 'groups', groupIds: ['g1'] });
    });

    it('a sender list with one bad id is not used at all', () => {
        expect(sanitizeGiftSettings({ senders: 'list', allowedSenders: [ID, 'me'] })).toEqual({ ...DEFAULT_GIFT_SETTINGS, senders: 'list' });
    });
});

describe('a save from the page', () => {
    it.each([
        [{ senders: 'own' }],
        [{ senders: 'list', allowedSenders: [ID] }],
        [{ skipEscrow: true }],
        [{ intervalMinutes: 1 }],
        [{ intervalMinutes: 60 }],
        [{ scope: 'groups', groupIds: ['0f3c9c5e-1111-4222-8333-444455556666'] }],
    ])('%j -> accepted as is', (patch) => {
        expect(parseGiftPatch(patch)).toEqual(patch);
    });

    it('unknown fields are dropped, repeats removed', () => {
        expect(parseGiftPatch({ skipEscrow: false, path: 'C:\\evil.exe', allowedSenders: [ID, ID] })).toEqual({ skipEscrow: false, allowedSenders: [ID] });
    });

    it.each([
        [{ senders: 'everyone' }, 'senders'],
        [{ allowedSenders: [ID, '123'] }, 'allowedSenders'],
        [{ allowedSenders: ID }, 'allowedSenders'],
        [{ allowedSenders: Array(GIFT_LIMITS.maxSenders + 1).fill(ID) }, 'allowedSenders'],
        [{ skipEscrow: 1 }, 'skipEscrow'],
        [{ intervalMinutes: 0 }, 'intervalMinutes'],
        [{ intervalMinutes: 61 }, 'intervalMinutes'],
        [{ intervalMinutes: 2.5 }, 'intervalMinutes'],
        [{ intervalMinutes: '3' }, 'intervalMinutes'],
        [{ scope: 'some' }, 'scope'],
        [{ groupIds: ['../x'] }, 'groupIds'],
        [{ skipEscrow: true, intervalMinutes: 0 }, 'intervalMinutes'],
    ])('%j -> rejected because of %s', (patch, field) => {
        expect(parseGiftPatch(patch)).toEqual({ rejected: field });
    });

    it.each([null, undefined, 'x', 5, [], {}, { path: 'x' }])('%p -> rejected', (patch) => {
        expect(parseGiftPatch(patch)).toEqual({ rejected: null });
    });
});

describe('the log', () => {
    it('newest first, capped, kept under its own key', () => {
        for (let i = 1; i <= GIFT_LIMITS.maxLog + 5; i++) GiftOffersStorage.AppendLog(entry({ time: i, offerId: String(i) }));
        const log = GiftOffersStorage.GetLog();
        expect(log).toHaveLength(GIFT_LIMITS.maxLog);
        expect(log[0].offerId).toBe(String(GIFT_LIMITS.maxLog + 5));
        expect(createStore().get(GIFT_OFFERS_KEY)).toEqual(DEFAULT_GIFT_SETTINGS);
    });

    it.each([
        ['not a list', { a: 1 }],
        ['a broken entry', [entry({ partner: 'someone' }), entry({ offerId: 'x' }), entry({ items: -1 }), null, 'x']],
    ])('%s in config.json -> empty log', (_name, raw) => {
        expect(sanitizeGiftLog(raw)).toEqual([]);
    });

    it('extra fields of an entry are not kept', () => {
        expect(sanitizeGiftLog([{ ...entry(), token: 'secret' }])).toEqual([entry()]);
    });
});

describe('IPC', () => {
    const makeEvent = () => ({ reply: jest.fn() }) as any;
    const replies = (event: any, channel: string) => event.reply.mock.calls.filter((call: any[]) => call[0] === channel).map((call: any[]) => call[1]);

    it('get replies with the settings and the log', () => {
        GiftOffersStorage.AppendLog(entry());
        const event = makeEvent();
        giftOffersGetListener(event);
        expect(replies(event, GiftOffersChannels.GIFT_OFFERS_GET)).toEqual([{ settings: DEFAULT_GIFT_SETTINGS, log: [entry()] }]);
    });

    it('save merges the changed fields, stores them and replies with the full state', () => {
        const event = makeEvent();
        giftOffersSaveListener(event, { senders: 'list', allowedSenders: [ID] });
        giftOffersSaveListener(event, { skipEscrow: true });
        const expected = { ...DEFAULT_GIFT_SETTINGS, senders: 'list', allowedSenders: [ID], skipEscrow: true };
        expect(replies(event, GiftOffersChannels.GIFT_OFFERS_GET)[1].settings).toEqual(expected);
        expect(replies(event, GiftOffersChannels.GIFT_OFFERS_ERROR)).toEqual([]);
        expect(GiftOffersStorage.Get()).toEqual(expected);
        expect(getGiftSettings()).toEqual(expected);
    });

    it.each([
        [{ allowedSenders: ['me'] }, /SteamID64/],
        [{ intervalMinutes: 500 }, /1 to 60/],
        [{ senders: 'everyone' }, /unexpected values/],
    ])('rejected save %j: the reason and the unchanged state come back', (patch, reason) => {
        const event = makeEvent();
        giftOffersSaveListener(event, patch);
        expect(replies(event, GiftOffersChannels.GIFT_OFFERS_ERROR)[0].message).toMatch(reason);
        expect(replies(event, GiftOffersChannels.GIFT_OFFERS_GET)).toEqual([{ settings: DEFAULT_GIFT_SETTINGS, log: [] }]);
        expect(GiftOffersStorage.Get()).toEqual(DEFAULT_GIFT_SETTINGS);
    });
});
