import path from "path";
import { app, BrowserWindow, dialog, IpcMainEvent, OpenDialogOptions } from "electron";
import BrowserChannels from "../../../interfaces/IpcChannels/BrowserChannels";
import { BrowserCheckUpdatesResult, BrowserInstallResult, BrowserSettingsError, BrowserSettingsSection, BrowserSettingsView } from "../../../interfaces/Browser/BrowserSettingsInterface";
import BrowserSettingsStorage from "../../newStorage/BrowserSettingsStorage";
import { addExtensionDir, addInstalledExtensionDir, buildBrowserSettingsView, validateSettingsUpdate } from "../browserSettings";
import {
    downloadToBuffer,
    EXTRACT_TIMEOUT_MS,
    extractZipBuffer,
    installWebStoreExtension,
    isManagedExtensionDir,
    removeManagedExtensionDirs,
    WEBSTORE_DIR_NAME,
    WebStoreInstallDeps,
    WebStoreInstallError,
    webStorePageUrl,
} from "../webStoreExtension";
import { applyFirstRunDefaults, forgetBundledExtension, installDefaultExtension, isBundledExtension } from "../browserDefaults";
import { storeChromeVersion } from "../browserVersion";
import {
    applyIfIdle, checkStatus, discardPendingUpdates, extensionsInUse, pendingUpdate, UPDATE_FIRST_CHECK_MS, UPDATE_INTERVAL_MS, updateStoreExtensions, withStoreLock,
} from "../extensionUpdates";
import application from "../../application/application";
import { t } from "../../../i18n";

function settingsView(): BrowserSettingsView {
    const view = buildBrowserSettingsView(BrowserSettingsStorage.Get());
    const root = webStoreRoot();
    // Расширение из магазина страница показывает ссылкой на него, а не служебной папкой в userData.
    const extensions = view.extensions.map((extension) => {
        if (!isManagedExtensionDir(extension.path, root)) return extension;
        const id = path.basename(extension.path);
        const update = pendingUpdate(root, id);
        const check = checkStatus(root, id);
        return {
            ...extension, storeUrl: webStorePageUrl(id),
            ...(update ? { update } : {}), ...(check ? { check } : {}), ...(isBundledExtension(id) ? { bundled: true } : {}),
        };
    });
    return { ...view, extensions };
}

function replySettings(event: IpcMainEvent) {
    event.reply(BrowserChannels.BROWSER_SETTINGS_GET, settingsView());
}

function replyError(event: IpcMainEvent, error: BrowserSettingsError) {
    event.reply(BrowserChannels.BROWSER_SETTINGS_ERROR, error);
}

/** Непредвиденное исключение — тем же каналом, в блок, из которого пришёл запрос. */
function replyException(event: IpcMainEvent, section: BrowserSettingsSection, err: unknown) {
    replyError(event, { section, message: err instanceof Error ? err.message : String(err) });
}

export function browserSettingsGetListener(event: IpcMainEvent) {
    try {
        // Браузеры могли закрыться: скачанные версии расширений уже можно ставить.
        applyIfIdle(webStoreRoot());
        replySettings(event);
    } catch (err) {
        replyException(event, "links", err);
    }
}

/** Сохранение со страницы. При отказе страница получает текст ошибки и сохранённое состояние обратно. */
export function browserSettingsSaveListener(event: IpcMainEvent, incoming: unknown) {
    try {
        const current = BrowserSettingsStorage.Get();
        const update = validateSettingsUpdate(incoming, current);
        if (update.ok) {
            BrowserSettingsStorage.Save(update.settings);
            // SDA-29: убранное из списка расширение из магазина больше не нужно и на диске.
            const kept = new Set(update.settings.extensions.map((extension) => extension.path));
            const removed = current.extensions.map((extension) => extension.path).filter((dir) => !kept.has(dir));
            if (removed.length) {
                // Копию, которую в профили поставил магазин, выключит следующий запуск каждого браузера.
                const root = webStoreRoot();
                const ids = removed.filter((dir) => isManagedExtensionDir(dir, root)).map((dir) => path.basename(dir));
                if (ids.length) BrowserSettingsStorage.AddRemovedStoreExtensions(ids);
                forgetBundledExtension(ids);
                removeManagedExtensionDirs(removed, root);
            }
            if (current.autoUpdateExtensions && !update.settings.autoUpdateExtensions) discardPendingUpdates(webStoreRoot(), storeExtensionIds());
            if (!current.autoUpdateExtensions && update.settings.autoUpdateExtensions) checkExtensionUpdatesQuietly();
        } else replyError(event, update.error);
        replySettings(event);
    } catch (err) {
        replyException(event, "links", err);
    }
}

/**
 * Папку расширения выбирают только в нативном диалоге main: путь не набирается в renderer.
 * Ответ приходит и при отмене — страница снимает состояние «выбор папки».
 */
export async function browserPickExtensionListener(event: IpcMainEvent) {
    try {
        const options: OpenDialogOptions = {
            title: t("browser.pickExtension.title"),
            message: t("browser.pickExtension.message"),
            buttonLabel: t("browser.pickExtension.button"),
            properties: ["openDirectory"],
        };
        const parent = BrowserWindow.fromWebContents(event.sender);
        const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
        if (!result.canceled && result.filePaths.length) {
            const update = addExtensionDir(result.filePaths[0], BrowserSettingsStorage.Get());
            if (update.ok) BrowserSettingsStorage.Save(update.settings);
            else replyError(event, update.error);
        }
        replySettings(event);
    } catch (err) {
        replyException(event, "extensions", err);
        try {
            replySettings(event);
        } catch {}
    }
}

function webStoreRoot(): string {
    return path.join(app.getPath("userData"), WEBSTORE_DIR_NAME);
}

export function defaultWebStoreDeps(): WebStoreInstallDeps {
    return {
        root: webStoreRoot(),
        // Сборку CRX сервер подбирает под версию Chrome — берём версию браузеров аккаунтов,
        // а не Chromium самого Electron (98): для неё многие расширения сервер не отдаёт.
        chromeVersion: storeChromeVersion(),
        download: (url) => downloadToBuffer(url),
        extract: extractZipBuffer,
        extractTimeoutMs: EXTRACT_TIMEOUT_MS,
        inUse: extensionsInUse,
    };
}

/** Установка одна за раз: две параллельные писали бы в одну папку root/<id>. */
let installing = false;

/**
 * SDA-29: ссылка на Chrome Web Store со страницы. Ссылку проверяет и расширение качает main;
 * в список попадает только папка, которую он сам распаковал. Из неё берутся имя, версия и иконка;
 * браузеры аккаунтов грузят расширение из неё же при следующем запуске.
 * По окончании — ответ на тот же канал, чтобы страница сняла состояние «установка».
 */
export async function browserInstallExtensionListener(
    event: IpcMainEvent,
    link: unknown,
    deps: WebStoreInstallDeps = defaultWebStoreDeps()
) {
    const done = (result: BrowserInstallResult) => event.reply(BrowserChannels.BROWSER_INSTALL_EXTENSION, result);
    if (installing) {
        replyError(event, { section: "extensions", message: t("errors.browser.webStore.busy") });
        done({ ok: false });
        return;
    }
    installing = true;
    let ok = false;
    try {
        const installed = await withStoreLock(() => installWebStoreExtension(link, deps));
        const update = addInstalledExtensionDir(installed.dir, BrowserSettingsStorage.Get());
        if (update.ok) {
            BrowserSettingsStorage.Save(update.settings);
            BrowserSettingsStorage.ForgetRemovedStoreExtension(installed.id);
            ok = true;
        } else replyError(event, update.error);
    } catch (err) {
        if (!(err instanceof WebStoreInstallError)) console.log(`Установка расширения из Chrome Web Store не удалась: ${err}`);
        replyException(event, "extensions", err);
    } finally {
        installing = false;
    }
    try {
        replySettings(event);
    } catch {}
    done({ ok });
}

function storeExtensionIds(): string[] {
    const root = webStoreRoot();
    return BrowserSettingsStorage.Get().extensions
        .filter((extension) => isManagedExtensionDir(extension.path, root))
        .map((extension) => path.basename(extension.path));
}

function publishSettings() {
    application.sendToMain(BrowserChannels.BROWSER_SETTINGS_GET, settingsView());
}

async function checkExtensionUpdates() {
    const isEnabled = () => BrowserSettingsStorage.Get().autoUpdateExtensions;
    if (!isEnabled()) return;
    const ids = storeExtensionIds();
    if (!ids.length) return;
    await updateStoreExtensions(ids, defaultWebStoreDeps(), isEnabled);
    // И без новых версий: страница показывает, когда проверяли и последняя ли версия стоит.
    publishSettings();
}

/** Проверка по кнопке идёт одна: повторное нажатие ждёт её же. */
let manualCheck: Promise<unknown> | null = null;

/**
 * Кнопка «Проверить обновления» на странице Browser: то же, что проверка по расписанию, но сейчас
 * и при выключенном автообновлении — пользователь попросил сам. Новая версия качается и встаёт,
 * когда браузеры аккаунтов закрыты; не удалось проверить — расширение помечается на странице.
 */
export async function browserCheckUpdatesListener(event: IpcMainEvent, deps: WebStoreInstallDeps = defaultWebStoreDeps()) {
    const done = (result: BrowserCheckUpdatesResult) => event.reply(BrowserChannels.BROWSER_CHECK_UPDATES, result);
    let ok = false;
    try {
        if (!manualCheck) {
            manualCheck = updateStoreExtensions(storeExtensionIds(), deps).finally(() => { manualCheck = null; });
        }
        await manualCheck;
        ok = true;
    } catch (err) {
        replyException(event, "extensions", err);
    }
    try {
        replySettings(event);
    } catch {}
    done({ ok });
}

function checkExtensionUpdatesQuietly() {
    checkExtensionUpdates().catch((err) => console.log(`Проверка обновлений расширений: ${err}`));
}

function installDefaultExtensionQuietly() {
    installDefaultExtension(defaultWebStoreDeps()).then(
        (added) => { if (added) publishSettings(); },
        (err) => console.log(`Расширение по умолчанию пока не установлено: ${err}`)
    );
}

/**
 * Запуск SDA: расширение по умолчанию у нового пользователя (сразу, затем до удачи — каждые 4 часа и
 * при каждом запуске) и обновления расширений из Chrome Web Store (вскоре после запуска и каждые 4 часа).
 */
export function startBrowserExtensions() {
    applyFirstRunDefaults();
    installDefaultExtensionQuietly();
    setTimeout(() => {
        installDefaultExtensionQuietly();
        checkExtensionUpdatesQuietly();
    }, UPDATE_FIRST_CHECK_MS);
    setInterval(() => {
        installDefaultExtensionQuietly();
        checkExtensionUpdatesQuietly();
    }, UPDATE_INTERVAL_MS);
}
