import fsp from "fs/promises";
import path from "path";
import { BrowserExtensionSetting } from "../../interfaces/Browser/BrowserSettingsInterface";
import withDeadline from "../Functions/withDeadline";
import { EXTENSION_ID, isManagedExtensionDir } from "./webStoreExtension";

// Расширения, добавленные ссылкой на Chrome Web Store, браузеры аккаунтов грузят из папки
// userData/browser_extensions/<id> (--load-extension), как и выбранные на диске. Установка самим
// магазином (версия 1.3.1) в каждом профиле показывает нативный диалог с разрешениями, и запуск
// его ждёт: флага, который подтверждал бы установку сам, в Chromium 160 для Windows нет.
// ID у папки тот же, что в магазине, поэтому она встаёт на место копии из магазина без диалога.
//
// Здесь — только профили, где такая копия уже стоит: выключенное на странице Browser или убранное
// с неё выключаем, а включённому возвращаем состояние «включено» (--load-extension его не меняет).
// Убранное именно выключаем, а не удаляем: удаление тоже ждёт нажатия в нативном диалоге.

/** Лёгкая страница на домене магазина: на нём доступен chrome.management. */
export const STORE_API_PAGE = "https://chromewebstore.google.com/robots.txt";
export const STORE_PAGE_TIMEOUT_MS = 30_000;
export const STORE_CALL_TIMEOUT_MS = 15_000;

/** location в настройках профиля: установлено из магазина и загружено через --load-extension. */
const LOCATION_STORE = 1;
const LOCATION_COMMAND_LINE = 8;

/** Чего настройки хотят от профиля (ID расширений из магазина). */
export interface StoreExtensionsWanted {
    /** Включённые на странице Browser. */
    on: string[];
    /** Выключенные на странице Browser или убранные с неё. */
    off: string[];
}

/** Расширения в профиле: id → выключено ли, стоит ли копия из магазина. */
export type ProfileExtensions = Map<string, { disabled: boolean; fromStore: boolean }>;

/** Расширения списка, которые установила ссылка на магазин (папка userData/browser_extensions/<id>). */
export function isStoreExtension(extension: BrowserExtensionSetting, root: string): boolean {
    return isManagedExtensionDir(extension.path, root);
}

export function wantedStoreExtensions(
    extensions: readonly BrowserExtensionSetting[],
    removed: readonly string[],
    root: string
): StoreExtensionsWanted {
    const on = new Set<string>();
    const off = new Set<string>();
    for (const extension of extensions) {
        if (isStoreExtension(extension, root)) (extension.enabled ? on : off).add(path.basename(extension.path));
    }
    for (const id of removed) {
        if (EXTENSION_ID.test(id) && !on.has(id)) off.add(id);
    }
    return { on: [...on], off: [...off] };
}

function collectExtensions(prefs: any, found: ProfileExtensions) {
    const settings = prefs && prefs.extensions && prefs.extensions.settings;
    if (!settings || typeof settings !== "object") return;
    for (const id of Object.keys(settings)) {
        const entry = settings[id];
        // У удалённого расширения остаётся пустая запись.
        if (!EXTENSION_ID.test(id) || !entry || typeof entry !== "object" || typeof entry.path !== "string") continue;
        if (entry.location !== LOCATION_STORE && entry.location !== LOCATION_COMMAND_LINE) continue;
        // disable_reasons — список причин (раньше битовая маска); совсем старые профили — state: 0.
        const reasons = entry.disable_reasons;
        const disabled = Array.isArray(reasons) ? reasons.length > 0 : typeof reasons === "number" ? reasons !== 0 : entry.state === 0;
        found.set(id, { disabled, fromStore: entry.location === LOCATION_STORE });
    }
}

/**
 * Расширения по файлам профиля — до запуска браузера, чтобы решить, есть ли что менять. Файлы
 * только читаем: на Windows и macOS Chromium подписывает эти настройки и правку извне сбрасывает.
 */
export async function readProfileExtensions(profileDir: string): Promise<ProfileExtensions> {
    const found: ProfileExtensions = new Map();
    for (const file of ["Secure Preferences", "Preferences"]) {
        try {
            collectExtensions(JSON.parse(await fsp.readFile(path.join(profileDir, "Default", file), "utf8")), found);
        } catch {}
    }
    return found;
}

export interface StoreExtensionActions {
    enable: string[];
    disable: string[];
}

export function planStoreExtensions(wanted: StoreExtensionsWanted, installed: ProfileExtensions): StoreExtensionActions {
    return {
        enable: wanted.on.filter((id) => installed.get(id)?.disabled === true),
        // Загруженное через --load-extension без флага не запускается само: выключать нечего.
        disable: wanted.off.filter((id) => installed.get(id)?.fromStore === true && !installed.get(id)?.disabled),
    };
}

export function hasStoreActions(actions: StoreExtensionActions): boolean {
    return actions.enable.length + actions.disable.length > 0;
}

/** Что нужно от вкладки puppeteer. */
export interface StoreSyncPage {
    goto(url: string, options?: any): Promise<unknown>;
    evaluate(fn: any, ...args: any[]): Promise<any>;
}

declare const chrome: any;

/**
 * Включает и выключает расширения профиля. page — вкладка этого браузера, уже с прокси и
 * отпечатком; она уходит на STORE_API_PAGE. Ошибка одного расширения остальным не мешает;
 * возвращает строки для лога, они не переводятся (пусто — всё получилось). Бросает, только если
 * магазин недоступен.
 */
export async function syncStoreExtensions(page: StoreSyncPage, actions: StoreExtensionActions): Promise<string[]> {
    const timeout = (what: string) => () => new Error(`${what}: no reply in ${Math.round(STORE_CALL_TIMEOUT_MS / 1000)} s`);
    await page.goto(STORE_API_PAGE, { waitUntil: "domcontentloaded", timeout: STORE_PAGE_TIMEOUT_MS });
    const hasApi = await withDeadline(
        page.evaluate(() => typeof chrome !== "undefined" && !!chrome.management),
        STORE_CALL_TIMEOUT_MS,
        timeout("extension API")
    );
    if (!hasApi) throw new Error("the Chrome Web Store page has no extension management API");
    const problems: string[] = [];
    for (const [ids, enabled] of [[actions.enable, true], [actions.disable, false]] as const) {
        for (const id of ids) {
            const what = `${enabled ? "enable" : "disable"} ${id}`;
            try {
                const error = await withDeadline(
                    page.evaluate((target: string, state: boolean) => new Promise((resolve) => {
                        chrome.management.setEnabled(target, state, () => {
                            const failed = chrome.runtime.lastError;
                            resolve(failed ? failed.message || "failed" : null);
                        });
                    }), id, enabled),
                    STORE_CALL_TIMEOUT_MS,
                    timeout(what)
                );
                if (error) problems.push(`${what}: ${error}`);
            } catch (err) {
                problems.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
    }
    return problems;
}
