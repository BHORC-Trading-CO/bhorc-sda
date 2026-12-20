import BrowserSettingsStorage from "../newStorage/BrowserSettingsStorage";
import LanguageStorage from "../newStorage/LanguageStorage";
import { addInstalledExtensionDir, DEFAULT_BROWSER_SETTINGS, DEFAULT_START_LINK } from "./browserSettings";
import { withStoreLock } from "./extensionUpdates";
import { installWebStoreExtension, WebStoreInstallDeps } from "./webStoreExtension";

// С чем SDA приходит к новому пользователю: сайт QuickTrade в стартовых страницах и расширение
// QuickTrade.skin. Только при первом запуске на чистых данных: у тех, кто уже пользуется SDA,
// обновление ничего не добавляет. Дальше это обычные записи страницы Browser: их можно выключить
// или убрать, и сами они не возвращаются.

export const QUICKTRADE_LINK = "https://app.quicktrade.skin/";
/** https://chromewebstore.google.com/detail/quicktradeskin/clfbmigopfeojlpeejifcielhngijbpg */
export const QUICKTRADE_EXTENSION_ID = "clfbmigopfeojlpeejifcielhngijbpg";

/** Решается один раз — при первом запуске версии, в которой это появилось. */
export function applyFirstRunDefaults() {
    if (BrowserSettingsStorage.GetDefaultExtension() !== null) return;
    const isNew = !BrowserSettingsStorage.IsSaved() && !LanguageStorage.HasUserData();
    if (isNew) {
        BrowserSettingsStorage.Save({ ...DEFAULT_BROWSER_SETTINGS, startLinks: [DEFAULT_START_LINK, QUICKTRADE_LINK], extensions: [] });
    }
    BrowserSettingsStorage.SetDefaultExtension(isNew ? "pending" : "done");
}

/**
 * Скачать расширение по умолчанию, если оно ещё ждёт; true — добавлено. Не вышло (нет сети) —
 * ошибка, и оно ждёт следующей попытки.
 */
export async function installDefaultExtension(deps: WebStoreInstallDeps): Promise<boolean> {
    return withStoreLock(async () => {
        if (BrowserSettingsStorage.GetDefaultExtension() !== "pending") return false;
        const { dir } = await installWebStoreExtension(QUICKTRADE_EXTENSION_ID, deps);
        const current = BrowserSettingsStorage.Get();
        // Пока оно ждало, пользователь мог добавить его сам.
        const addedByUser = current.extensions.some((extension) => extension.path === dir);
        const update = addInstalledExtensionDir(dir, current);
        if (!update.ok) throw new Error(update.error.message);
        BrowserSettingsStorage.Save(update.settings);
        BrowserSettingsStorage.SetDefaultExtension(addedByUser ? "done" : "installed");
        return true;
    });
}

/** Это расширение поставила SDA? Страница Browser показывает это рядом с именем. */
export function isBundledExtension(id: string): boolean {
    return id === QUICKTRADE_EXTENSION_ID && BrowserSettingsStorage.GetDefaultExtension() === "installed";
}

/** Пользователь убрал расширения: добавленное потом заново — уже его выбор. */
export function forgetBundledExtension(removed: readonly string[]) {
    if (removed.some(isBundledExtension)) BrowserSettingsStorage.SetDefaultExtension("done");
}
