import fs from "fs";
import path from "path";
import { BrowserExtensionCheck, BrowserExtensionUpdate } from "../../interfaces/Browser/BrowserSettingsInterface";
import { inspectExtensionDir } from "./browserSettings";
import { compareVersions } from "./browserVersion";
import {
    applyReadyExtensions, fetchUnpackedExtension, moveToReady, readExtensionManifest, readyExtensionDir, WebStoreInstallDeps,
} from "./webStoreExtension";

// Обновление расширений, добавленных ссылкой на Chrome Web Store. Браузеры грузят их из папки
// userData/browser_extensions/<id> и сами не обновляют, поэтому новую версию ищет SDA: качает тем же
// путём, что и при установке (подпись CRX проверяется), и кладёт рядом (.ready-<id>). На место старой
// она встаёт, только когда ни один браузер аккаунта не работает: менять файлы под ним нельзя.
//
// Версия, которой нужно больше доступа, сама не ставится: расширение видит сессии Steam, а магазин в
// таком случае тоже спрашивает. Она запоминается (.hold-<id>.json), и страница предлагает обновить.

export const UPDATE_FIRST_CHECK_MS = 60_000;
// Раз в сутки было мало: версия, вышедшая сразу после проверки, сутки не приходила, а сам браузер
// расширение из папки не обновляет (кнопка «Обновить» в chrome://extensions лишь перечитывает папку).
// Chrome проверяет свои расширения примерно раз в 5 часов.
export const UPDATE_INTERVAL_MS = 4 * 60 * 60_000;

// --- Работающие браузеры --------------------------------------------------------------------

let browsersUsing = 0;

export function extensionsInUse(): boolean {
    return browsersUsing > 0;
}

/**
 * Браузер аккаунта запускается. Если он первый, сначала встают готовые обновления. Возвращает
 * функцию «браузер закрыт»; повторный вызов безвреден.
 */
export function holdStoreExtensions(root: string): () => void {
    applyIfIdle(root);
    browsersUsing++;
    let held = true;
    return () => {
        if (!held) return;
        held = false;
        browsersUsing--;
    };
}

export function applyIfIdle(root: string) {
    if (!extensionsInUse()) applyReadyExtensions(root);
}

// --- Очередь --------------------------------------------------------------------------------

let queue: Promise<unknown> = Promise.resolve();

/** Установка со страницы и фоновое обновление пишут в одну папку: строго по очереди. */
export function withStoreLock<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    return run;
}

// --- Доступ ---------------------------------------------------------------------------------

/** Разрешения, о которых Chrome не предупреждает: сами по себе доступа к данным не дают. */
const HARMLESS = new Set([
    "activeTab", "alarms", "contextMenus", "declarativeContent", "idle", "offscreen", "power", "scripting", "sidePanel", "storage", "unlimitedStorage",
]);

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const isHost = (value: string) => value === "<all_urls>" || value.includes("://");

function access(manifest: any): { api: string[]; hosts: string[] } {
    const permissions = strings(manifest.permissions);
    const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
    return {
        api: permissions.filter((item) => !isHost(item)),
        hosts: [
            ...permissions.filter(isHost),
            ...strings(manifest.host_permissions),
            ...scripts.flatMap((script: any) => strings(script && script.matches)),
        ],
    };
}

/** Шаблон сайта old разрешает всё, что разрешает wanted? Путь, как и Chrome, не учитываем. */
function coversHost(old: string, wanted: string): boolean {
    if (old === wanted || old === "<all_urls>") return true;
    const parse = (pattern: string) => /^([^:]+):\/\/([^/]*)/.exec(pattern);
    const [a, b] = [parse(old), parse(wanted)];
    if (!a || !b) return false;
    if (a[1] !== b[1] && !(a[1] === "*" && /^https?$/.test(b[1]))) return false;
    if (a[2] === "*" || a[2] === b[2]) return true;
    return a[2].startsWith("*.") && (b[2] === a[2].slice(2) || b[2].endsWith(a[2].slice(1)));
}

/** Доступ, которого у установленной версии не было. */
export function addedAccess(installed: any, next: any): string[] {
    const old = access(installed);
    const wanted = access(next);
    const added = [
        ...wanted.api.filter((item) => !HARMLESS.has(item) && !old.api.includes(item)),
        ...wanted.hosts.filter((item) => !old.hosts.some((host) => coversHost(host, item))),
    ];
    return Array.from(new Set(added));
}

// --- Проверка -------------------------------------------------------------------------------

export function updateCheckUrl(id: string, installed: string, chromeVersion: string): string {
    const query = encodeURIComponent(`id=${id}&v=${installed}&uc`);
    return `https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=${chromeVersion}&acceptformat=crx3&x=${query}`;
}

/** Версия из ответа сервера обновлений; null — новее ничего нет или ответ не об этом расширении. */
export function parseUpdateCheck(xml: string, id: string): string | null {
    const app = new RegExp(`<app\\b[^>]*\\bappid="${id}"[^>]*>([\\s\\S]*?)</app>`).exec(xml);
    const check = app && /<updatecheck\b[^>]*>/.exec(app[1]);
    if (!check || !/\sstatus="ok"/.test(check[0])) return null;
    const version = /\sversion="(\d+(?:\.\d+){0,3})"/.exec(check[0]);
    return version ? version[1] : null;
}

/**
 * Версия, которую сервер считает последней: при ответе «обновлять нечего» это установленная.
 * null — ответ не об этом расширении или не разобрать.
 */
export function latestOnServer(xml: string, id: string, installed: string): string | null {
    const app = new RegExp(`<app\\b[^>]*\\bappid="${id}"[^>]*>([\\s\\S]*?)</app>`).exec(xml);
    const check = app && /<updatecheck\b[^>]*>/.exec(app[1]);
    if (check && /\sstatus="noupdate"/.test(check[0])) return installed;
    return parseUpdateCheck(xml, id);
}

/** Итог последней проверки каждого расширения; живёт до перезапуска SDA. latest: null — не удалось. */
const lastChecks = new Map<string, { at: number; latest: string | null }>();

/** Для страницы Browser: последняя ли версия стоит, по последней проверке. null — ещё не проверяли. */
export function checkStatus(root: string, id: string): BrowserExtensionCheck | null {
    const record = lastChecks.get(id);
    if (!record) return null;
    const installed = versionOf(path.join(root, id));
    if (!record.latest || !installed) return { state: "failed", checkedAt: record.at };
    if (compareVersions(record.latest, installed) > 0) return { state: "outdated", latest: record.latest, checkedAt: record.at };
    return { state: "latest", checkedAt: record.at };
}

export function forgetChecks() {
    lastChecks.clear();
}

const holdFile = (root: string, id: string) => path.join(root, `.hold-${id}.json`);

function heldVersion(root: string, id: string): string | null {
    try {
        const { version } = JSON.parse(fs.readFileSync(holdFile(root, id), "utf8"));
        return typeof version === "string" ? version : null;
    } catch {
        return null;
    }
}

function versionOf(dir: string): string | null {
    const info = inspectExtensionDir(dir);
    return info.ok && info.version ? info.version : null;
}

/** Для страницы Browser: скачанная версия ждёт закрытия браузеров или согласия на новый доступ. */
export function pendingUpdate(root: string, id: string): BrowserExtensionUpdate | null {
    const installed = versionOf(path.join(root, id));
    const ready = versionOf(readyExtensionDir(root, id));
    if (ready && ready !== installed) return { version: ready, state: "ready" };
    const held = heldVersion(root, id);
    if (held && installed && compareVersions(held, installed) > 0) return { version: held, state: "access" };
    return null;
}

/** Автообновление выключили: скачанное и ещё не поставленное больше не нужно. */
export function discardPendingUpdates(root: string, ids: readonly string[]) {
    for (const id of ids) {
        for (const item of [readyExtensionDir(root, id), holdFile(root, id)]) {
            try {
                fs.rmSync(item, { recursive: true, force: true });
            } catch (err) {
                console.log(`Не удалось удалить ${item}: ${err}`);
            }
        }
    }
}

async function updateOne(id: string, deps: WebStoreInstallDeps, isEnabled: () => boolean): Promise<boolean> {
    if (!isEnabled()) return false;
    const dir = path.join(deps.root, id);
    const installed = versionOf(dir);
    if (!installed) return false;
    let xml: string;
    try {
        xml = (await deps.download(updateCheckUrl(id, installed, deps.chromeVersion))).toString("utf8");
    } catch (err) {
        lastChecks.set(id, { at: Date.now(), latest: null });
        throw err;
    }
    lastChecks.set(id, { at: Date.now(), latest: latestOnServer(xml, id, installed) });
    const latest = parseUpdateCheck(xml, id);
    if (!latest || compareVersions(latest, installed) <= 0) return false;
    if (latest === versionOf(readyExtensionDir(deps.root, id)) || latest === heldVersion(deps.root, id)) return false;

    return fetchUnpackedExtension(id, deps, async (unpacked) => {
        // Автообновление могли выключить, пока качалась новая версия.
        if (!isEnabled()) return false;
        const version = versionOf(unpacked);
        const before = readExtensionManifest(dir);
        const next = readExtensionManifest(unpacked);
        // Расширение могли убрать со страницы, пока качалась новая версия.
        if (!version || !before || !next || compareVersions(version, installed) <= 0) return false;
        const added = addedAccess(before, next);
        if (added.length) {
            console.log(`Обновление расширения ${id} до ${version} ждёт согласия, новый доступ: ${added.join(", ")}`);
            fs.writeFileSync(holdFile(deps.root, id), JSON.stringify({ version: latest }));
            return true;
        }
        moveToReady(deps.root, id, unpacked);
        applyIfIdle(deps.root);
        console.log(`Расширение ${id}: загружена версия ${version}`);
        return true;
    });
}

/** Проверить расширения по очереди. Ошибка одного остальным не мешает; true — на странице есть что обновить. */
export async function updateStoreExtensions(
    ids: readonly string[], deps: WebStoreInstallDeps, isEnabled: () => boolean = () => true
): Promise<boolean> {
    let changed = false;
    for (const id of ids) {
        try {
            if (await withStoreLock(() => updateOne(id, deps, isEnabled))) changed = true;
        } catch (err) {
            console.log(`Расширение ${id} не обновлено: ${err instanceof Error ? err.message : err}`);
        }
    }
    return changed;
}
