import createStore from "./createStore";
import BrowserSettingsInterface from "../../interfaces/Browser/BrowserSettingsInterface";
import { sanitizeBrowserSettings } from "../Browser/browserSettings";

const store = createStore();

/** Ключ в config.json. У старых установок его нет — Get отдаёт значения по умолчанию. */
export const BROWSER_SETTINGS_KEY = "browserSettings";
/**
 * ID расширений из Chrome Web Store, убранных со страницы Browser. В профилях аккаунтов могла
 * остаться копия, которую поставил магазин: каждый браузер выключает её при следующем запуске.
 */
export const REMOVED_STORE_EXTENSIONS_KEY = "browserRemovedStoreExtensions";
export const MAX_REMOVED_STORE_EXTENSIONS = 200;

/**
 * Расширение по умолчанию у нового пользователя: pending — ещё не скачано, installed — стоит и
 * поставлено SDA, done — вопрос закрыт (не новый пользователь, убрал или добавил сам).
 */
export const DEFAULT_EXTENSION_KEY = "browserDefaultExtension";
export type DefaultExtensionState = "pending" | "installed" | "done";

class BrowserSettingsStorage {
    /** Сохраняли ли настройки браузера хоть раз. */
    static IsSaved(): boolean {
        return store.get(BROWSER_SETTINGS_KEY) !== undefined;
    }
    /** null — ещё не решали (первый запуск или обновление со старой версии). */
    static GetDefaultExtension(): DefaultExtensionState | null {
        const saved = store.get(DEFAULT_EXTENSION_KEY);
        return saved === "pending" || saved === "installed" || saved === "done" ? saved : null;
    }
    static SetDefaultExtension(state: DefaultExtensionState) {
        store.set(DEFAULT_EXTENSION_KEY, state);
    }
    static Get(): BrowserSettingsInterface {
        return sanitizeBrowserSettings(store.get(BROWSER_SETTINGS_KEY));
    }
    static Save(settings: BrowserSettingsInterface) {
        store.set(BROWSER_SETTINGS_KEY, settings);
    }
    static GetRemovedStoreExtensions(): string[] {
        const saved = store.get(REMOVED_STORE_EXTENSIONS_KEY);
        return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
    }
    static AddRemovedStoreExtensions(ids: readonly string[]) {
        const merged = Array.from(new Set([...BrowserSettingsStorage.GetRemovedStoreExtensions(), ...ids]));
        store.set(REMOVED_STORE_EXTENSIONS_KEY, merged.slice(-MAX_REMOVED_STORE_EXTENSIONS));
    }
    /** Расширение снова поставили: выключать его в профилях больше не нужно. */
    static ForgetRemovedStoreExtension(id: string) {
        const saved = BrowserSettingsStorage.GetRemovedStoreExtensions();
        if (saved.includes(id)) store.set(REMOVED_STORE_EXTENSIONS_KEY, saved.filter((item) => item !== id));
    }
}

export default BrowserSettingsStorage;
