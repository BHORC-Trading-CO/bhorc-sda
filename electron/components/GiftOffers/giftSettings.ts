import { GiftLogEntry, GiftOffersPatch, GiftOffersSettings } from "../../interfaces/GiftOffers/GiftOffersInterface";

// Настройки подарочных обменов (SDA-48). Всё, что приходит из config.json и по IPC, проверяется
// здесь: непонятное значение из файла заменяется значением по умолчанию, из окна — отклоняется.

export const GIFT_LIMITS = { minInterval: 1, maxInterval: 60, maxSenders: 500, maxGroups: 200, maxLog: 200 };

export const DEFAULT_GIFT_SETTINGS: GiftOffersSettings = {
    senders: "anyone",
    allowedSenders: [],
    skipEscrow: false,
    intervalMinutes: 3,
    scope: "all",
    groupIds: [],
};

/** SteamID64 обычного аккаунта: 17 цифр, начинается с 7656119. */
export const isSteamID64 = (value: unknown): value is string =>
    typeof value === "string" && /^7656119\d{10}$/.test(value);

const isInterval = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= GIFT_LIMITS.minInterval && value <= GIFT_LIMITS.maxInterval;
const isSenders = (value: unknown): value is GiftOffersSettings["senders"] =>
    value === "anyone" || value === "own" || value === "list";
const isScope = (value: unknown): value is GiftOffersSettings["scope"] => value === "all" || value === "groups";
const isIdList = (value: unknown, max: number, isId: (id: unknown) => boolean): value is string[] =>
    Array.isArray(value) && value.length <= max && value.every(isId);
const isGroupId = (value: unknown) => typeof value === "string" && /^[\w-]{1,64}$/.test(value);
const unique = (list: string[]) => [...new Set(list)];

const CHECKS: { [K in keyof GiftOffersSettings]: (value: unknown) => boolean } = {
    senders: isSenders,
    allowedSenders: (value) => isIdList(value, GIFT_LIMITS.maxSenders, isSteamID64),
    skipEscrow: (value) => typeof value === "boolean",
    intervalMinutes: isInterval,
    scope: isScope,
    groupIds: (value) => isIdList(value, GIFT_LIMITS.maxGroups, isGroupId),
};
const KEYS = Object.keys(CHECKS) as (keyof GiftOffersSettings)[];

/** Значение из config.json (нет ключа, часть полей, мусор): каждое непригодное поле — по умолчанию. */
export function sanitizeGiftSettings(raw: unknown): GiftOffersSettings {
    const value = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const settings: Record<string, unknown> = { ...DEFAULT_GIFT_SETTINGS, allowedSenders: [], groupIds: [] };
    for (const key of KEYS) {
        if (!CHECKS[key](value[key])) continue;
        settings[key] = Array.isArray(value[key]) ? unique(value[key] as string[]) : value[key];
    }
    return settings as unknown as GiftOffersSettings;
}

/**
 * Изменённые поля со страницы настроек. Одно непригодное поле отклоняет всё сохранение:
 * rejected — имя поля, из-за которого (null — пришло вообще не то).
 */
export function parseGiftPatch(incoming: unknown): GiftOffersPatch | { rejected: keyof GiftOffersSettings | null } {
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return { rejected: null };
    const value = incoming as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const key of KEYS) {
        if (!(key in value)) continue;
        if (!CHECKS[key](value[key])) return { rejected: key };
        patch[key] = Array.isArray(value[key]) ? unique(value[key] as string[]) : value[key];
    }
    if (Object.keys(patch).length === 0) return { rejected: null };
    return patch as GiftOffersPatch;
}

/** Журнал из config.json: только целые записи, не больше предела. */
export function sanitizeGiftLog(raw: unknown): GiftLogEntry[] {
    if (!Array.isArray(raw)) return [];
    const log: GiftLogEntry[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== "object") continue;
        const { time, accountId, accountName, offerId, partner, items } = entry as Record<string, unknown>;
        if (typeof time !== "number" || !Number.isFinite(time) || typeof accountId !== "string"
            || typeof accountName !== "string" || typeof offerId !== "string" || !/^\d{1,20}$/.test(offerId)
            || !isSteamID64(partner) || typeof items !== "number" || !Number.isInteger(items) || items < 0) continue;
        log.push({ time, accountId, accountName, offerId, partner, items });
        if (log.length >= GIFT_LIMITS.maxLog) break;
    }
    return log;
}
