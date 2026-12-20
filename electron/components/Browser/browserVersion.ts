// SDA-29: версия Chromium браузеров аккаунтов — под неё сервер Chrome Web Store подбирает CRX.
// Версия Chromium самого Electron (17 → 98) не годится: браузеры аккаунтов — свежие сборки
// Chromium, а расширение с minimum_chrome_version выше 98 сервер для prodversion=98 не отдаёт (204).

/**
 * Нижняя граница, пока ни один браузер аккаунта не запускался в этом сеансе. Браузеры аккаунтов
 * не старше её: это свежие snapshot-сборки Chromium. Поднимать вместе с ними.
 */
export const MIN_STORE_CHROME_VERSION = "140.0.0.0";

let launchedVersion: string | null = null;

/** "Chrome/143.0.7499.4", "HeadlessChrome/…" или просто "143.0.7499.4" → "143.0.7499.4". */
export function parseChromeVersion(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const match = /(?:^|\/)(\d+\.\d+\.\d+\.\d+)$/.exec(value.trim());
    return match ? match[1] : null;
}

export function compareVersions(a: string, b: string): number {
    const left = a.split(".").map(Number);
    const right = b.split(".").map(Number);
    for (let i = 0; i < 4; i++) {
        const diff = (left[i] || 0) - (right[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

/** Запомнить версию запущенного браузера аккаунта (browser.version() из puppeteer). */
export function noteBrowserVersion(value: unknown) {
    const version = parseChromeVersion(value);
    if (version) launchedVersion = version;
}

/** Версия для prodversion: запущенного браузера аккаунта, иначе нижняя граница. */
export function storeChromeVersion(): string {
    if (launchedVersion && compareVersions(launchedVersion, MIN_STORE_CHROME_VERSION) >= 0) return launchedVersion;
    return MIN_STORE_CHROME_VERSION;
}

/** Для тестов. */
export function resetBrowserVersion() {
    launchedVersion = null;
}
