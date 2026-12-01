import type SteamAccount from "./SteamAccount";
import steamAccountManager from "./steamAccountManager";
import backgroundMode from "../AppSettings/backgroundMode";
import { isStaleOperation } from "./Functions/accountErrors";
import { GiftOfferError } from "./Functions/giftOffers";

// Объект, а не константы: тесты подменяют сроки.
export const GIFT_AUTO_ACCEPT_TIMING = {
    // После включения или запуска: входы аккаунтов ещё идут
    firstDelayMs: 30_000,
    // Пауза между проходами по всем аккаунтам
    cycleMs: 3 * 60_000,
    // Аккаунты идут по одному: без прокси все запросы уходят с одного адреса
    betweenAccountsMs: 500,
};

/**
 * Автопринятие подарочных обменов (SDA-67): пока настройка включена, по очереди обходит аккаунты
 * и принимает входящие предложения, где с нашей стороны предметов нет. Настройка читается перед
 * каждым аккаунтом: выключение останавливает обход, не дожидаясь конца прохода.
 */
export class GiftAutoAccept {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;

    constructor(
        private readonly enabled: () => boolean,
        private readonly accounts: () => SteamAccount[],
    ) { }

    /** После запуска и после смены настройки: запускает обход или отменяет запланированный. */
    sync() {
        if (!this.enabled()) {
            if (this.timer) clearTimeout(this.timer);
            this.timer = null;
            return;
        }
        if (!this.timer && !this.running) this.schedule(GIFT_AUTO_ACCEPT_TIMING.firstDelayMs);
    }

    private schedule(ms: number) {
        this.timer = setTimeout(() => {
            this.timer = null;
            this.cycle().catch(() => undefined);
        }, ms);
        (this.timer as { unref?: () => void }).unref?.();
    }

    async cycle(): Promise<void> {
        if (this.running || !this.enabled()) return;
        this.running = true;
        try {
            for (const account of this.accounts()) {
                if (!this.enabled()) break;
                const sent = await this.checkAccount(account);
                if (sent) await new Promise(resolve => setTimeout(resolve, GIFT_AUTO_ACCEPT_TIMING.betweenAccountsMs));
            }
        } finally {
            this.running = false;
            if (this.enabled() && !this.timer) this.schedule(GIFT_AUTO_ACCEPT_TIMING.cycleMs);
        }
    }

    /** true — аккаунт ходил в Steam. Сбой одного аккаунта обход не останавливает. */
    private async checkAccount(account: SteamAccount): Promise<boolean> {
        const id = account.params.id;
        try {
            const results = await account.acceptGiftOffers();
            if (results === null) return false;
            for (const result of results) {
                console.log(result.ok
                    ? `${id} - gift offer ${result.id} accepted`
                    : `${id} - gift offer ${result.id} was not accepted: ${result.reason}`);
            }
        } catch (err) {
            if (isStaleOperation(err)) return true;
            // Текст чужих ошибок не пишем: в нём бывает адрес запроса с токеном
            const reason = err instanceof GiftOfferError ? err.reason : String((err as { code?: unknown } | null)?.code || "failed");
            console.log(`${id} - gift offers were not checked: ${reason}`);
        }
        return true;
    }
}

export default new GiftAutoAccept(
    () => backgroundMode.getSettings().autoAcceptGifts,
    () => steamAccountManager.objects,
);
