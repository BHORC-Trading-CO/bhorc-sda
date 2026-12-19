import createStore from "./createStore";
import BrowserSettingsInterface from "../../interfaces/Browser/BrowserSettingsInterface";
import { sanitizeBrowserSettings } from "../Browser/browserSettings";

const store = createStore();

/** Ключ в config.json. У старых установок его нет — Get отдаёт значения по умолчанию. */
export const BROWSER_SETTINGS_KEY = "browserSettings";
/**
 * ID расширений из Chrome Web Store, убранных со страницы Browser. Они ещё стоят в профилях
 * аккаунтов: каждый браузер удаляет их у себя при следующем запуске.
 */
export const REMOVED_STORE_EXTENSIONS_KEY = "browserRemovedStoreExtensions";
export const MAX_REMOVED_STORE_EXTENSIONS = 200;

class BrowserSettingsStorage {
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
    /** Расширение снова поставили: удалять его из профилей больше не нужно. */
    static ForgetRemovedStoreExtension(id: string) {
        const saved = BrowserSettingsStorage.GetRemovedStoreExtensions();
        if (saved.includes(id)) store.set(REMOVED_STORE_EXTENSIONS_KEY, saved.filter((item) => item !== id));
    }
}

export default BrowserSettingsStorage;
