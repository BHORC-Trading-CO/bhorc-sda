jest.mock('../steamAccountManager', () => ({ __esModule: true, default: { objects: [] } }));
jest.mock('../../AppSettings/backgroundMode', () => ({ __esModule: true, default: { getSettings: () => ({ autoAcceptGifts: false }) } }));

import { GiftAutoAccept, GIFT_AUTO_ACCEPT_TIMING } from '../giftAutoAccept';
import { GiftOfferError } from '../Functions/giftOffers';

// Фоновый обход подарочных обменов (SDA-67): работает только при включённой настройке.

const fakeAccount = (id: string, run: () => Promise<unknown> = async () => []) =>
    ({ params: { id }, acceptGiftOffers: jest.fn(run) }) as any;

let enabled = true;
let log: jest.SpyInstance;
const make = (accounts: any[]) => new GiftAutoAccept(() => enabled, () => accounts);

beforeEach(() => {
    enabled = true;
    jest.useFakeTimers();
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    Object.assign(GIFT_AUTO_ACCEPT_TIMING, { firstDelayMs: 1000, cycleMs: 5000, betweenAccountsMs: 0 });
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

it('setting off: no account is ever checked', async () => {
    enabled = false;
    const account = fakeAccount('a');
    make([account]).sync();
    await advance(60_000);
    expect(account.acceptGiftOffers).not.toHaveBeenCalled();
});

it('setting on: every account is checked after the first delay, then again each cycle', async () => {
    const accounts = [fakeAccount('a'), fakeAccount('b')];
    make(accounts).sync();
    await advance(999);
    expect(accounts[0].acceptGiftOffers).not.toHaveBeenCalled();
    await advance(1);
    expect(accounts.map(account => account.acceptGiftOffers.mock.calls.length)).toEqual([1, 1]);
    await advance(5000);
    expect(accounts.map(account => account.acceptGiftOffers.mock.calls.length)).toEqual([2, 2]);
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
    await advance(60_000);
    expect(first.acceptGiftOffers).toHaveBeenCalledTimes(1);
    expect(second.acceptGiftOffers).not.toHaveBeenCalled();
});

it('one account failing does not stop the round, and its error text is not logged', async () => {
    const broken = fakeAccount('a', async () => { throw new Error('https://api.steampowered.com/?access_token=secret-token'); });
    const refused = fakeAccount('b', async () => { throw new GiftOfferError('HTTP 403'); });
    const fine = fakeAccount('c', async () => [{ id: '1', ok: true }, { id: '2', ok: false, reason: 'not completed' }]);
    make([broken, refused, fine]).sync();
    await advance(1000);
    expect(fine.acceptGiftOffers).toHaveBeenCalledTimes(1);
    const lines = log.mock.calls.map(call => String(call[0]));
    expect(lines).toEqual([
        'a - gift offers were not checked: failed',
        'b - gift offers were not checked: HTTP 403',
        'c - gift offer 1 accepted',
        'c - gift offer 2 was not accepted: not completed',
    ]);
});
