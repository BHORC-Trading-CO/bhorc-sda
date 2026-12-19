import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { BrowserExtensionSetting } from "../../interfaces/Browser/BrowserSettingsInterface";
import withDeadline from "../Functions/withDeadline";
import { inspectExtensionDir, MAX_MANIFEST_BYTES } from "./browserSettings";
import { EXTENSION_ID, isManagedExtensionDir } from "./webStoreExtension";

// Расширения из Chrome Web Store ставятся в профиль аккаунта самим магазином, а не грузятся как
// распакованные (--load-extension): в chrome://extensions это обычное расширение из магазина, без
// режима разработчика, и обновляет его браузер. Папка userData/browser_extensions/<id> остаётся:
// из неё страница Browser берёт имя, версию и иконку, а установка — manifest.json.
//
// Ставит страница магазина: на chromewebstore.google.com доступны chrome.webstorePrivate и
// chrome.management. Подтверждение установки — нативный диалог, через CDP его не нажать, поэтому
// браузер на такой запуск получает STORE_AUTO_CONFIRM_FLAG. Проверено на Chromium 160.

/** Лёгкая страница на домене магазина: API расширений там те же, что на странице расширения. */
export const STORE_API_PAGE = "https://chromewebstore.google.com/robots.txt";
/** Без этого флага установка из магазина ждёт нажатия в нативном диалоге. */
export const STORE_AUTO_CONFIRM_FLAG = "--apps-gallery-install-auto-confirm-for-tests=accept";
export const STORE_PAGE_TIMEOUT_MS = 30_000;
/** Одно расширение: скачивание CRX браузером (через прокси аккаунта) и установка. */
export const STORE_INSTALL_TIMEOUT_MS = 90_000;
export const STORE_CALL_TIMEOUT_MS = 15_000;

/** Чего настройки хотят от профиля. */
export interface StoreExtensionsWanted {
    /** Включённые: должны быть установлены и включены. */
    on: { id: string; manifest: string; name: string }[];
    /** Выключенные на странице Browser: если установлены — выключить. */
    off: string[];
    /** Убранные со страницы Browser: если установлены — удалить. */
    remove: string[];
}

/** Расширения из магазина в профиле: id → выключено ли. */
export type ProfileStoreExtensions = Map<string, { disabled: boolean }>;

/** Расширения списка, которые установила ссылка на магазин (папка userData/browser_extensions/<id>). */
export function isStoreExtension(extension: BrowserExtensionSetting, root: string): boolean {
    return isManagedExtensionDir(extension.path, root);
}

/**
 * Что должно быть в профиле. Включённое расширение со сломанной папкой пропускается с записью в лог,
 * как и распакованные: без manifest.json магазин установку не начнёт.
 */
export function wantedStoreExtensions(
    extensions: readonly BrowserExtensionSetting[],
    removed: readonly string[],
    root: string
): StoreExtensionsWanted {
    const wanted: StoreExtensionsWanted = { on: [], off: [], remove: [] };
    const listed = new Set<string>();
    for (const extension of extensions) {
        if (!isStoreExtension(extension, root)) continue;
        const id = path.basename(extension.path);
        if (listed.has(id)) continue;
        listed.add(id);
        if (!extension.enabled) {
            wanted.off.push(id);
            continue;
        }
        const info = inspectExtensionDir(extension.path);
        let manifest: string | null = null;
        if (info.ok) {
            try {
                const text = fs.readFileSync(path.join(extension.path, "manifest.json"), "utf8");
                if (text.length <= MAX_MANIFEST_BYTES) manifest = text.replace(/^\uFEFF/, "");
            } catch {}
        }
        if (info.ok && manifest !== null) wanted.on.push({ id, manifest, name: info.name });
        else console.log(`Расширение из Chrome Web Store пропущено при запуске браузера (${info.ok ? "manifest" : info.problem}): ${id}`);
    }
    for (const id of removed) {
        if (EXTENSION_ID.test(id) && !listed.has(id) && !wanted.remove.includes(id)) wanted.remove.push(id);
    }
    return wanted;
}

/** Расширение из магазина — location 1 (INTERNAL) с папкой версии; у удалённого остаётся пустая запись. */
function collectStoreExtensions(prefs: any, found: ProfileStoreExtensions) {
    const settings = prefs && prefs.extensions && prefs.extensions.settings;
    if (!settings || typeof settings !== "object") return;
    for (const id of Object.keys(settings)) {
        const entry = settings[id];
        if (!EXTENSION_ID.test(id) || !entry || typeof entry !== "object") continue;
        if (entry.location !== 1 || typeof entry.path !== "string") continue;
        // disable_reasons — список причин (раньше битовая маска); совсем старые профили — state: 0.
        const reasons = entry.disable_reasons;
        const disabled = Array.isArray(reasons) ? reasons.length > 0 : typeof reasons === "number" ? reasons !== 0 : entry.state === 0;
        found.set(id, { disabled });
    }
}

/**
 * Расширения из магазина по файлам профиля — до запуска браузера, только чтобы решить, нужна ли
 * синхронизация. Файлы только читаем: на Windows и macOS Chromium подписывает эти настройки и
 * правку извне сбрасывает. Файл не читается или устарел — не страшно: перед действиями состояние
 * ещё раз спрашивается у самого браузера.
 */
export async function readProfileStoreExtensions(profileDir: string): Promise<ProfileStoreExtensions> {
    const found: ProfileStoreExtensions = new Map();
    for (const file of ["Secure Preferences", "Preferences"]) {
        try {
            collectStoreExtensions(JSON.parse(await fsp.readFile(path.join(profileDir, "Default", file), "utf8")), found);
        } catch {}
    }
    return found;
}

export interface StoreExtensionActions {
    install: StoreExtensionsWanted["on"];
    enable: string[];
    disable: string[];
    uninstall: string[];
}

export function planStoreExtensions(wanted: StoreExtensionsWanted, installed: ProfileStoreExtensions): StoreExtensionActions {
    return {
        install: wanted.on.filter((item) => !installed.has(item.id)),
        enable: wanted.on.filter((item) => installed.get(item.id)?.disabled === true).map((item) => item.id),
        disable: wanted.off.filter((id) => installed.get(id)?.disabled === false),
        uninstall: wanted.remove.filter((id) => installed.has(id)),
    };
}

export function hasStoreActions(actions: StoreExtensionActions): boolean {
    return actions.install.length + actions.enable.length + actions.disable.length + actions.uninstall.length > 0;
}

/** Что нужно от вкладки puppeteer. */
export interface StoreSyncPage {
    goto(url: string, options?: any): Promise<unknown>;
    evaluate(fn: any, ...args: any[]): Promise<any>;
    target(): { createCDPSession(): Promise<{ send(method: string, params?: any): Promise<any>; detach(): Promise<void> }> };
}

declare const chrome: any;

/**
 * Приводит расширения из магазина в профиле к настройкам. page — вкладка этого браузера, уже с
 * прокси и отпечатком; она уходит на STORE_API_PAGE. Ошибка одного расширения остальным не мешает;
 * возвращает строки для лога, они не переводятся (пусто — всё получилось). Бросает, только если магазин недоступен.
 */
export async function syncStoreExtensions(page: StoreSyncPage, wanted: StoreExtensionsWanted): Promise<string[]> {
    const timeout = (ms: number, what: string) => () => new Error(`${what}: no reply in ${Math.round(ms / 1000)} s`);
    await page.goto(STORE_API_PAGE, { waitUntil: "domcontentloaded", timeout: STORE_PAGE_TIMEOUT_MS });
    const list: { id: string; enabled: boolean }[] | null = await withDeadline(
        page.evaluate(() => new Promise((resolve) => {
            if (typeof chrome === "undefined" || !chrome.webstorePrivate || !chrome.management) return resolve(null);
            chrome.management.getAll((items: any[]) => resolve((items || []).map((item) => ({ id: item.id, enabled: item.enabled }))));
        })),
        STORE_CALL_TIMEOUT_MS,
        timeout(STORE_CALL_TIMEOUT_MS, "extension list")
    );
    if (!list) throw new Error("the Chrome Web Store page has no extension install API");
    const installed: ProfileStoreExtensions = new Map(list.map((item) => [item.id, { disabled: !item.enabled }]));
    const actions = planStoreExtensions(wanted, installed);
    const problems: string[] = [];
    const attempt = async (what: string, ms: number, call: () => Promise<string | null>) => {
        try {
            const error = await withDeadline(call(), ms, timeout(ms, what));
            if (error) problems.push(`${what}: ${error}`);
        } catch (err) {
            problems.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
        }
    };

    for (const item of actions.install) {
        await attempt(`install ${item.id}`, STORE_INSTALL_TIMEOUT_MS, () =>
            page.evaluate((details: { id: string; manifest: string; localizedName: string }) => new Promise((resolve) => {
                chrome.webstorePrivate.beginInstallWithManifest3(details, (result: string) => {
                    const failed = chrome.runtime.lastError;
                    if (failed || result) return resolve((failed && failed.message) || result);
                    chrome.webstorePrivate.completeInstall(details.id, () => {
                        const error = chrome.runtime.lastError;
                        resolve(error ? error.message || "install failed" : null);
                    });
                });
            }), { id: item.id, manifest: item.manifest, localizedName: item.name })
        );
    }
    for (const [ids, enabled] of [[actions.enable, true], [actions.disable, false]] as const) {
        for (const id of ids) {
            await attempt(`${enabled ? "enable" : "disable"} ${id}`, STORE_CALL_TIMEOUT_MS, () =>
                page.evaluate((target: string, state: boolean) => new Promise((resolve) => {
                    chrome.management.setEnabled(target, state, () => {
                        const error = chrome.runtime.lastError;
                        resolve(error ? error.message || "failed" : null);
                    });
                }), id, enabled)
            );
        }
    }
    if (actions.uninstall.length) {
        // Удаление чужого расширения Chromium разрешает только по действию пользователя: userGesture есть у CDP.
        const session = await page.target().createCDPSession();
        try {
            for (const id of actions.uninstall) {
                await attempt(`uninstall ${id}`, STORE_CALL_TIMEOUT_MS, async () => {
                    const reply = await session.send("Runtime.evaluate", {
                        userGesture: true,
                        awaitPromise: true,
                        returnByValue: true,
                        expression: `new Promise((resolve) => chrome.management.uninstall(${JSON.stringify(id)}, { showConfirmDialog: false }, () => {
                            const error = chrome.runtime.lastError;
                            resolve(error ? error.message || "failed" : null);
                        }))`,
                    });
                    if (reply && reply.exceptionDetails) return String(reply.exceptionDetails.text || "failed");
                    return (reply && reply.result && reply.result.value) || null;
                });
            }
        } finally {
            await session.detach().catch(() => undefined);
        }
    }
    return problems;
}
