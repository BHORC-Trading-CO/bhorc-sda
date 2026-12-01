jest.mock('../steamAccountManager', () => ({ __esModule: true, default: { objects: [] } }));
jest.mock('../../AppSettings/backgroundMode', () => ({ __esModule: true, default: { getSettings: () => ({ autoAcceptGifts: false }) } }));
jest.mock('../../application/application', () => ({ __esModule: true, default: { sendToMain: jest.fn() } }));

import { GiftAutoAccept, GIFT_AUTO_ACCEPT_TIMING, giftPolicy, ownSteamIds } from '../giftAutoAccept';
import { GiftOfferError } from '../Functions/giftOffers';
import { DEFAULT_GIFT_SETTINGS } from '../../GiftOffers/giftSettings';
import { GiftLogEntry, GiftOffersSettings } from '../../../interfaces/GiftOffers/GiftOffersInterface';

// Фоновый обход подарочных обменов (SDA-48): работает только при включённой настройке, обходит
// выбранные аккаунты, принимает подарки разрешённых отправителей и записывает принятое.

const OWN_A = '76561198000000001';
const OWN_B = '76561198000000002';
const STRANGER = '76561198000000099';

const fakeAccount = (id: string, run: (policy?: any) => Promise<unknown> = async () => [], steamId?: string) =>
    ({ params: { id, accountName: `login-${id}`, maFile: steamId ? { Session: { SteamID: steamId } } : {} }, acceptGiftOffers: jest.fn(run) }) as any;

let enabled = true;
let settings: GiftOffersSettings;
let groups: Record<string, string | null>;
let accepted: GiftLogEntry[];
let log: jest.SpyInstance;
const make = (accounts: any[]) => new GiftAutoAccept({
    enabled: () => enabled, accounts: () => accounts, settings: () => settings, groups: () => groups,
    onAccepted: (entry) => { accepted.push(entry); },
});

beforeEach(() => {
    enabled = true;
    settings = { ...DEFAULT_GIFT_SETTINGS, intervalMinutes: 1 };
    groups = {};
    accepted = [];
    jest.useFakeTimers();
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    Object.assign(GIFT_AUTO_ACCEPT_TIMING, { firstDelayMs: 1000, jitter: 0, betweenAccountsMs: [0, 0] });
});
afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

/** Даёт пройти таймерам и промисам обхода. */
const advance = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    // Паузы между аккаунтами — тоже таймеры (0 мс): несколько кругов
    for (let round = 0; round < 10; round++) {
        for (let i = 0; i < 20; i++) await Promise.resolve();
        jest.advanceTimersByTime(0);
    }
};
const calls = (accounts: any[]) => accounts.map(account => account.acceptGiftOffers.mock.calls.length);

it('setting off: no account is ever checked', async () => {
    enabled = false;
    const account = fakeAccount('a');
    make([account]).sync();
    await advance(600_000);
    expect(account.acceptGiftOffers).not.toHaveBeenCalled();
});

it('setting on: every account is checked after the first delay, then again after the set interval', async () => {
    const accounts = [fakeAccount('a'), fakeAccount('b')];
    make(accounts).sync();
    await advance(999);
    expect(calls(accounts)).toEqual([0, 0]);
    await advance(1);
    expect(calls(accounts)).toEqual([1, 1]);
    await advance(59_000);
    expect(calls(accounts)).toEqual([1, 1]);
    await advance(1000);
    expect(calls(accounts)).toEqual([2, 2]);
});

it('the pause between rounds is the interval, randomized by the jitter share', async () => {
    GIFT_AUTO_ACCEPT_TIMING.jitter = 0.3;
    settings = { ...settings, intervalMinutes: 10 };
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const account = fakeAccount('a');
    make([account]).sync();
    await advance(1000);
    await advance(7 * 60_000 - 1);
    expect(account.acceptGiftOffers).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(account.acceptGiftOffers).toHaveBeenCalledTimes(2);
});

it('a repeated sync does not start a second round', async () => {
    const account = fakeAccount('a');
    const checker = make([account]);
    checker.sync();
    checker.sync();
    await advance(1000);
    checker.sync();
    expect(account.acceptGiftOffers).toHaveBeenCalledTimes(1);
});

it('switched off before the first round: the planned round is cancelled; on again -> it runs', async () => {
    const account = fakeAccount('a');
    const checker = make([account]);
    checker.sync();
    enabled = false;
    checker.sync();
    await advance(10_000);
    expect(account.acceptGiftOffers).not.toHaveBeenCalled();
    enabled = true;
    checker.sync();
    await advance(1000);
    expect(account.acceptGiftOffers).toHaveBeenCalledTimes(1);
});

it('switched off in the middle of a round: the remaining accounts are not checked and no round is planned', async () => {
    const second = fakeAccount('b');
    const first = fakeAccount('a', async () => { enabled = false; return []; });
    make([first, second]).sync();
    await advance(1000);
    await advance(600_000);
    expect(calls([first, second])).toEqual([1, 0]);
});

it('one account failing does not stop the round, and its error text is not logged', async () => {
    const broken = fakeAccount('a', async () => { throw new Error('https://api.steampowered.com/?access_token=secret-token'); });
    const refused = fakeAccount('b', async () => { throw new GiftOfferError('HTTP 403'); });
    const fine = fakeAccount('c', async () => [
        { id: '1', partner: STRANGER, items: 2, ok: true },
        { id: '2', partner: STRANGER, items: 1, ok: false, reason: 'not completed' },
        { id: '3', partner: STRANGER, items: 1, ok: false, skipped: 'sender' },
    ]);
    make([broken, refused, fine]).sync();
    await advance(1000);
    expect(log.mock.calls.map(call => String(call[0]))).toEqual([
        'a - gift offers were not checked: failed',
        'b - gift offers were not checked: HTTP 403',
        'c - gift offer 1 accepted',
        'c - gift offer 2 was not accepted: not completed',
    ]);
});

it('only an accepted gift is recorded: account, sender, offer and item count', async () => {
    jest.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    const account = fakeAccount('a', async () => [
        { id: '1', partner: STRANGER, items: 2, ok: true },
        { id: '2', partner: STRANGER, items: 1, ok: false, reason: 'HTTP 500' },
        { id: '3', partner: STRANGER, items: 1, ok: false, skipped: 'escrow' },
    ]);
    make([account]).sync();
    await advance(1000);
    expect(accepted).toEqual([{ time: Date.parse('2026-12-01T10:00:01Z'), accountId: 'a', accountName: 'login-a', offerId: '1', partner: STRANGER, items: 2 }]);
});

it('a failing record does not stop the round', async () => {
    const first = fakeAccount('a', async () => [{ id: '1', partner: STRANGER, items: 1, ok: true }]);
    const second = fakeAccount('b');
    new GiftAutoAccept({
        enabled: () => true, accounts: () => [first, second], settings: () => settings, groups: () => groups,
        onAccepted: () => { throw new Error('disk full'); },
    }).sync();
    await advance(1000);
    expect(second.acceptGiftOffers).toHaveBeenCalledTimes(1);
});

describe('which accounts are checked', () => {
    it('scope "groups": only accounts of the selected groups', async () => {
        const accounts = [fakeAccount('a'), fakeAccount('b'), fakeAccount('c')];
        groups = { a: 'g1', b: 'g2', c: null };
        settings = { ...settings, scope: 'groups', groupIds: ['g1'] };
        make(accounts).sync();
        await advance(1000);
        expect(calls(accounts)).toEqual([1, 0, 0]);
    });

    it('scope "groups" with no group selected: nobody is checked', async () => {
        const accounts = [fakeAccount('a')];
        groups = { a: 'g1' };
        settings = { ...settings, scope: 'groups', groupIds: [] };
        make(accounts).sync();
        await advance(1000);
        expect(calls(accounts)).toEqual([0]);
    });

    it('a change of the scope applies to the accounts not reached yet', async () => {
        const second = fakeAccount('b');
        const first = fakeAccount('a', async () => { settings = { ...settings, scope: 'groups', groupIds: ['g1'] }; return []; });
        make([first, second]).sync();
        await advance(1000);
        expect(calls([first, second])).toEqual([1, 0]);
    });
});

describe('whose gifts are accepted', () => {
    const accounts = [fakeAccount('a', undefined, OWN_A), fakeAccount('b', undefined, OWN_B), fakeAccount('c')];

    it('own ids come from the saved sessions and from the live clients', () => {
        const live = { ...fakeAccount('d'), community: { steamID: { getSteamID64: () => STRANGER } } };
        expect([...ownSteamIds([...accounts, live])]).toEqual([OWN_A, OWN_B, STRANGER]);
    });

    it.each([
        ['anyone', {}, [true, true, true]],
        ['own', {}, [true, true, false]],
        ['list', { allowedSenders: [STRANGER] }, [false, false, true]],
        ['list', { allowedSenders: [] }, [false, false, false]],
    ] as const)('senders=%s %j', (senders, extra, expected) => {
        const policy = giftPolicy({ ...DEFAULT_GIFT_SETTINGS, senders, ...extra } as GiftOffersSettings, accounts);
        expect([OWN_A, OWN_B, STRANGER].map(id => policy.allowSender(id))).toEqual(expected);
    });

    it('the policy of the current settings reaches the account, with the escrow choice', async () => {
        settings = { ...settings, senders: 'own', skipEscrow: true };
        const account = fakeAccount('a', undefined, OWN_A);
        make([account]).sync();
        await advance(1000);
        const policy = account.acceptGiftOffers.mock.calls[0][0];
        expect(policy.skipEscrow).toBe(true);
        expect([policy.allowSender(OWN_A), policy.allowSender(STRANGER)]).toEqual([true, false]);
    });
});
