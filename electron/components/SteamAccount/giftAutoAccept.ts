import type SteamAccount from "./SteamAccount";
import steamAccountManager from "./steamAccountManager";
import backgroundMode from "../AppSettings/backgroundMode";
import LinksStorage from "../newStorage/LinksStorage";
import GiftOffersStorage from "../newStorage/GiftOffersStorage";
import application from "../application/application";
import GiftOffersChannels from "../../interfaces/IpcChannels/GiftOffersChannels";
import { GiftLogEntry, GiftOffersSettings, GiftOffersView } from "../../interfaces/GiftOffers/GiftOffersInterface";
import { getSteamID64 } from "../Functions/steamAccountSearch";
import { isStaleOperation } from "./Functions/accountErrors";
import { GiftOfferError, GiftPolicy } from "./Functions/giftOffers";

// Объект, а не константы: тесты подменяют сроки.
export const GIFT_AUTO_ACCEPT_TIMING = {
    // После включения или запуска: входы аккаунтов ещё идут
    firstDelayMs: 30_000,
    // Пауза между проходами — настройка «раз в N минут» ± эта доля, каждый раз случайно
    jitter: 0.3,
    // Аккаунты идут по одному, со случайной паузой: без прокси все запросы уходят с одного адреса
    betweenAccountsMs: [500, 2000] as [number, number],
};

const between = (min: number, max: number) => min + Math.random() * (max - min);

export interface GiftAutoAcceptDeps {
    enabled(): boolean;
    accounts(): SteamAccount[];
    settings(): GiftOffersSettings;
    /** Группы аккаунтов (id аккаунта -> id группы): один снимок на проход */
    groups(): Record<string, string | null | undefined>;
    /** Принятый подарок: журнал, окно, подписчики */
    onAccepted(entry: GiftLogEntry): void;
}

/** SteamID64 аккаунтов этого SDA, включая архивные: для режима «только от своих». */
export function ownSteamIds(accounts: SteamAccount[]): Set<string> {
    const ids = new Set<string>();
    for (const account of accounts) {
        const saved = getSteamID64(account.params.maFile);
        if (saved) ids.add(saved);
        const live = account.community?.steamID?.getSteamID64?.();
        if (live) ids.add(live);
    }
    return ids;
}

/** Чьи подарки принимаются при этих настройках. */
export function giftPolicy(settings: GiftOffersSettings, accounts: SteamAccount[]): GiftPolicy {
    const allowed = settings.senders === "own" ? ownSteamIds(accounts)
        : settings.senders === "list" ? new Set(settings.allowedSenders) : null;
    return { allowSender: (partner) => allowed === null || allowed.has(partner), skipEscrow: settings.skipEscrow };
}

/**
 * Автопринятие подарочных обменов (SDA-48): пока настройка включена, по очереди обходит аккаунты
 * и принимает входящие предложения, где с нашей стороны предметов нет. Настройки читаются перед
 * каждым аккаунтом: выключение и смена фильтров действуют, не дожидаясь конца прохода.
 */
export class GiftAutoAccept {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;

    constructor(private readonly deps: GiftAutoAcceptDeps) { }

    /** После запуска и после смены настройки: запускает обход или отменяет запланированный. */
    sync() {
        if (!this.deps.enabled()) {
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

    private nextPauseMs(): number {
        const base = this.deps.settings().intervalMinutes * 60_000;
        const { jitter } = GIFT_AUTO_ACCEPT_TIMING;
        return Math.round(base * between(1 - jitter, 1 + jitter));
    }

    private inScope(account: SteamAccount, settings: GiftOffersSettings, groups: Record<string, string | null | undefined>): boolean {
        if (settings.scope === "all") return true;
        const group = groups[account.params.id];
        return !!group && settings.groupIds.includes(group);
    }

    async cycle(): Promise<void> {
        if (this.running || !this.deps.enabled()) return;
        this.running = true;
        try {
            const accounts = this.deps.accounts();
            const groups = this.deps.groups();
            for (const account of accounts) {
                if (!this.deps.enabled()) break;
                const settings = this.deps.settings();
                if (!this.inScope(account, settings, groups)) continue;
                const sent = await this.checkAccount(account, giftPolicy(settings, accounts));
                if (sent) await new Promise(resolve => setTimeout(resolve, between(...GIFT_AUTO_ACCEPT_TIMING.betweenAccountsMs)));
            }
        } finally {
            this.running = false;
            if (this.deps.enabled() && !this.timer) this.schedule(this.nextPauseMs());
        }
    }

    /** true — аккаунт ходил в Steam. Сбой одного аккаунта обход не останавливает. */
    private async checkAccount(account: SteamAccount, policy: GiftPolicy): Promise<boolean> {
        const id = account.params.id;
        try {
            const results = await account.acceptGiftOffers(policy);
            if (results === null) return false;
            for (const result of results) {
                // Пропущенные фильтрами повторяются каждый проход: в консоль их не пишем
                if (result.skipped) continue;
                if (!result.ok) {
                    console.log(`${id} - gift offer ${result.id} was not accepted: ${result.reason}`);
                    continue;
                }
                console.log(`${id} - gift offer ${result.id} accepted`);
                try {
                    this.deps.onAccepted({
                        time: Date.now(), accountId: id, accountName: account.params.accountName,
                        offerId: result.id, partner: result.partner, items: result.items,
                    });
                } catch (err) {
                    console.log(`${id} - gift offer ${result.id} was not recorded: ${String((err as { message?: unknown } | null)?.message)}`);
                }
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

// --- Настройки, журнал и подписчики приложения ---

let settings: GiftOffersSettings | null = null;
export const getGiftSettings = (): GiftOffersSettings => settings || (settings = GiftOffersStorage.Get());
export function saveGiftSettings(next: GiftOffersSettings) {
    GiftOffersStorage.Save(next);
    settings = GiftOffersStorage.Get();
}
export const giftOffersView = (): GiftOffersView => ({ settings: getGiftSettings(), log: GiftOffersStorage.GetLog() });

type GiftListener = (entry: GiftLogEntry) => void;
const listeners = new Set<GiftListener>();
/** Подписка на принятые подарки (для уведомлений, SDA-34). Возвращает отписку. */
export function onGiftAccepted(listener: GiftListener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export default new GiftAutoAccept({
    enabled: () => backgroundMode.getSettings().autoAcceptGifts,
    accounts: () => steamAccountManager.objects,
    settings: getGiftSettings,
    groups: () => LinksStorage.Get().groups || {},
    onAccepted: (entry) => {
        GiftOffersStorage.AppendLog(entry);
        application.sendToMain(GiftOffersChannels.GIFT_OFFERS_GET, giftOffersView());
        for (const listener of listeners) {
            try { listener(entry); } catch { /* подписчик не должен ломать обход */ }
        }
    },
});
