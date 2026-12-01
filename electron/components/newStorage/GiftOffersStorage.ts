import createStore from "./createStore";
import { GiftLogEntry, GiftOffersSettings } from "../../interfaces/GiftOffers/GiftOffersInterface";
import { GIFT_LIMITS, sanitizeGiftLog, sanitizeGiftSettings } from "../GiftOffers/giftSettings";

const store = createStore();

/** Ключи в config.json. У старых установок их нет: настройки по умолчанию, журнал пуст. */
export const GIFT_OFFERS_KEY = "giftOffers";
export const GIFT_OFFERS_LOG_KEY = "giftOffersLog";

class GiftOffersStorage {
    static Get(): GiftOffersSettings {
        return sanitizeGiftSettings(store.get(GIFT_OFFERS_KEY));
    }
    static Save(settings: GiftOffersSettings) {
        store.set(GIFT_OFFERS_KEY, sanitizeGiftSettings(settings));
    }
    /** Новые записи — первыми. */
    static GetLog(): GiftLogEntry[] {
        return sanitizeGiftLog(store.get(GIFT_OFFERS_LOG_KEY));
    }
    static AppendLog(entry: GiftLogEntry) {
        store.set(GIFT_OFFERS_LOG_KEY, sanitizeGiftLog([entry, ...GiftOffersStorage.GetLog()]).slice(0, GIFT_LIMITS.maxLog));
    }
}

export default GiftOffersStorage;
