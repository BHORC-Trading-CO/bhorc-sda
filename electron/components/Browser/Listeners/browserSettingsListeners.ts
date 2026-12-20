import path from "path";
import { app, BrowserWindow, dialog, IpcMainEvent, OpenDialogOptions } from "electron";
import BrowserChannels from "../../../interfaces/IpcChannels/BrowserChannels";
import { BrowserInstallResult, BrowserSettingsError, BrowserSettingsSection } from "../../../interfaces/Browser/BrowserSettingsInterface";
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
import { storeChromeVersion } from "../browserVersion";
import { t } from "../../../i18n";

function replySettings(event: IpcMainEvent) {
    const view = buildBrowserSettingsView(BrowserSettingsStorage.Get());
    const root = webStoreRoot();
    // Расширение из магазина страница показывает ссылкой на него, а не служебной папкой в userData.
    const extensions = view.extensions.map((extension) =>
        isManagedExtensionDir(extension.path, root)
            ? { ...extension, storeUrl: webStorePageUrl(path.basename(extension.path)) }
            : extension
    );
    event.reply(BrowserChannels.BROWSER_SETTINGS_GET, { ...view, extensions });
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
                // Из профилей аккаунтов его удалит следующий запуск каждого браузера.
                const root = webStoreRoot();
                const ids = removed.filter((dir) => isManagedExtensionDir(dir, root)).map((dir) => path.basename(dir));
                if (ids.length) BrowserSettingsStorage.AddRemovedStoreExtensions(ids);
                removeManagedExtensionDirs(removed, root);
            }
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
    };
}

/** Установка одна за раз: две параллельные писали бы в одну папку root/<id>. */
let installing = false;

/**
 * SDA-29: ссылка на Chrome Web Store со страницы. Ссылку проверяет и расширение качает main;
 * в список попадает только папка, которую он сам распаковал. Из неё берутся имя, версия и иконка;
 * в браузеры аккаунтов расширение ставит сам магазин при их запуске (storeExtensionSync).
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
        const installed = await installWebStoreExtension(link, deps);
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
