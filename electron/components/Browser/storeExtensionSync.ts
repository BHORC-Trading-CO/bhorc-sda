import { randomBytes } from "crypto";
import fsp from "fs/promises";
import path from "path";
import { renameOver } from "../SteamAccount/Chrome/secureDnsPref";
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
 * Расширения по файлам профиля — до запуска браузера, чтобы решить, есть ли что менять. Здесь файлы
 * только читаем: на Windows и macOS Chromium подписывает эти настройки и правку извне сбрасывает
 * (убрать запись целиком можно, см. dropStaleExtensionRecords).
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

// --- Устаревшие записи профиля ----------------------------------------------------------------
// Копия из магазина оставляла в настройках профиля свой манифест. Когда то же расширение стало
// грузиться из папки (--load-extension), запись перешла на папку, а манифест в ней остался старым.
// При запуске Chromium читает манифест из папки, но при перезагрузке расширения (кнопки «Обновить» и
// «Перезагрузить» в chrome://extensions, chrome.runtime.reload) берёт сохранённый: версия на
// странице откатывается к той, что когда-то поставил магазин, а файлы остаются новыми.
//
// Править запись нельзя (Chromium её подписывает), а убрать целиком можно: проверено на Chromium 160
// для Windows — остальные записи остаются, браузер заводит новую без манифеста, как в свежем
// профиле; chrome.storage расширения сохраняется. Текст файла вокруг записи не меняем: после
// JSON.parse и JSON.stringify числа могли бы записаться иначе, а подписи считаются по значениям.

function skipSpace(text: string, at: number): number {
    while (at < text.length && " \t\r\n".includes(text[at])) at++;
    return at;
}

/** text[at] — открывающая кавычка; возвращает позицию после закрывающей. */
function stringEnd(text: string, at: number): number {
    for (let i = at + 1; i < text.length; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === '"') return i + 1;
    }
    throw new Error("unterminated string");
}

function valueEnd(text: string, at: number): number {
    const first = text[at];
    if (first === '"') return stringEnd(text, at);
    if (first === "{" || first === "[") {
        let depth = 0;
        for (let i = at; i < text.length; i++) {
            const char = text[i];
            if (char === '"') i = stringEnd(text, i) - 1;
            else if (char === "{" || char === "[") depth++;
            else if ((char === "}" || char === "]") && --depth === 0) return i + 1;
        }
        throw new Error("unterminated value");
    }
    let end = at;
    while (end < text.length && !",}] \t\r\n".includes(text[end])) end++;
    return end;
}

interface JsonMember {
    /** Кавычка ключа. */
    from: number;
    valueAt: number;
    /** Позиция после значения. */
    to: number;
    /** Запятая перед ключом; -1 — он первый. */
    commaBefore: number;
}

function findMember(text: string, objectAt: number, key: string): JsonMember | null {
    if (text[objectAt] !== "{") return null;
    let at = skipSpace(text, objectAt + 1);
    let commaBefore = -1;
    while (text[at] === '"') {
        const keyEnd = stringEnd(text, at);
        const colon = skipSpace(text, keyEnd);
        if (text[colon] !== ":") throw new Error("no colon");
        const valueAt = skipSpace(text, colon + 1);
        const to = valueEnd(text, valueAt);
        if (JSON.parse(text.slice(at, keyEnd)) === key) return { from: at, valueAt, to, commaBefore };
        const next = skipSpace(text, to);
        if (text[next] !== ",") return null;
        commaBefore = next;
        at = skipSpace(text, next + 1);
    }
    return null;
}

function cutMember(text: string, member: JsonMember): string {
    const after = skipSpace(text, member.to);
    if (text[after] === ",") return text.slice(0, member.from) + text.slice(after + 1);
    if (member.commaBefore >= 0) return text.slice(0, member.commaBefore) + text.slice(member.to);
    return text.slice(0, member.from) + text.slice(member.to);
}

/**
 * Текст файла настроек профиля без устаревших записей расширений ids и список убранных. Устаревшая —
 * запись копии из магазина или загруженного из папки расширения, в которой сохранён манифест.
 * null — убирать нечего или файл не разобрать; тогда его не трогаем.
 */
export function withoutStaleExtensionRecords(text: string, ids: readonly string[]): { text: string; removed: string[] } | null {
    try {
        const prefs = JSON.parse(text);
        const settings = prefs && prefs.extensions && prefs.extensions.settings;
        if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
        const stale = Array.from(new Set(ids)).filter((id) => {
            const entry = EXTENSION_ID.test(id) && Object.prototype.hasOwnProperty.call(settings, id) ? settings[id] : null;
            if (!entry || typeof entry !== "object" || !entry.manifest || typeof entry.manifest !== "object") return false;
            return entry.location === LOCATION_STORE || entry.location === LOCATION_COMMAND_LINE;
        });
        if (!stale.length) return null;
        let result = text;
        for (const id of stale) {
            const extensions = findMember(result, skipSpace(result, 0), "extensions");
            const all = extensions && findMember(result, extensions.valueAt, "settings");
            const record = all && findMember(result, all.valueAt, id);
            if (!record) return null;
            result = cutMember(result, record);
            delete settings[id];
        }
        // Всё остальное должно остаться тем же значением в значение.
        if (JSON.stringify(JSON.parse(result)) !== JSON.stringify(prefs)) return null;
        return { text: result, removed: stale };
    } catch {
        return null;
    }
}

/**
 * Убирает из профиля устаревшие записи расширений ids (тех, что запуск грузит из папки). Вызывать,
 * пока браузер профиля не работает. mayWrite спрашиваем прямо перед заменой файла: запуск могли
 * отменить, пока файл читался. Ошибки — в лог: запуск из-за этого не падает. Возвращает убранные ID.
 */
export async function dropStaleExtensionRecords(profileDir: string, ids: readonly string[], mayWrite: () => boolean): Promise<string[]> {
    const removed = new Set<string>();
    if (!ids.length) return [];
    for (const name of ["Secure Preferences", "Preferences"]) {
        const file = path.join(profileDir, "Default", name);
        const tmp = `${file}.sda-tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
        try {
            const update = withoutStaleExtensionRecords(await fsp.readFile(file, "utf8"), ids);
            if (!update) continue;
            await fsp.writeFile(tmp, update.text);
            if (!mayWrite()) {
                await fsp.rm(tmp, { force: true });
                break;
            }
            await renameOver(tmp, file);
            update.removed.forEach((id) => removed.add(id));
        } catch (err) {
            await Promise.resolve(fsp.rm(tmp, { force: true })).catch(() => undefined);
            const code = (err as NodeJS.ErrnoException).code;
            // Без пути: в тексте ошибки было бы имя пользователя.
            if (code !== "ENOENT") console.log(`Устаревшие записи расширений в ${name} не убраны: ${code || "unknown"}`);
        }
    }
    return [...removed];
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
