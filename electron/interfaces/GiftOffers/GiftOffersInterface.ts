/**
 * Gift trade offers (SDA-48): how the background check behaves, config.json key "giftOffers".
 * The master switch is AppSettingsInterface.autoAcceptGifts; installs without this key read as the
 * defaults: gifts from anyone, every active account, a check about every 3 minutes.
 */
export type GiftSenderMode = "anyone" | "own" | "list";
export type GiftScope = "all" | "groups";

export interface GiftOffersSettings {
    /** Whose gifts are accepted: anyone, only accounts kept in this SDA, or the SteamID64 list below. */
    senders: GiftSenderMode;
    /** SteamID64 of allowed senders, used with senders = "list". */
    allowedSenders: string[];
    /** Leave a gift alone when accepting it would put the items on a trade hold (escrow). */
    skipEscrow: boolean;
    /** Pause between rounds over the accounts, in minutes; each pause is randomized around it. */
    intervalMinutes: number;
    /** Which accounts are checked: all active ones, or only those in the groups below. */
    scope: GiftScope;
    groupIds: string[];
}

export type GiftOffersPatch = { [K in keyof GiftOffersSettings]?: GiftOffersSettings[K] };

/** One accepted gift, config.json key "giftOffersLog" (newest first, capped). */
export interface GiftLogEntry {
    /** Unix time, ms */
    time: number;
    accountId: string;
    accountName: string;
    offerId: string;
    /** SteamID64 of the sender */
    partner: string;
    items: number;
}

export interface GiftOffersView {
    settings: GiftOffersSettings;
    log: GiftLogEntry[];
}

/** A rejected save; message is already translated in main. */
export interface GiftOffersError {
    message: string;
}
