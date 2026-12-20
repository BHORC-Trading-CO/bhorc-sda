// Расширения при установке открывают свои страницы: приветствие, настройку, сайт автора. Для
// загруженных через --load-extension «установка» — каждый запуск браузера, и эти вкладки мешали бы
// стартовым страницам. Кто открыл вкладку, Chromium не сообщает, поэтому закрываем только то, что
// появилось сразу после запуска и не похоже на вкладку приложения или пользователя.

/** Сколько после запуска вкладки расширений закрываются. Дальше их мог открыть уже пользователь. */
export const EXTENSION_TABS_WINDOW_MS = 10_000;
/**
 * Пауза перед закрытием: плагины puppeteer-extra в это время настраивают новую вкладку, и на
 * закрытой их вызовы падают необработанными ошибками.
 */
export const EXTENSION_TAB_CLOSE_DELAY_MS = 500;

function hostOf(url: string): string | null {
    try {
        return new URL(url).hostname.replace(/^www\./, "");
    } catch {
        return null;
    }
}

/**
 * Вкладку только что открыло расширение? url — адрес при создании вкладки.
 * Не трогаем: пустые и «Новая вкладка» (их открывают приложение и пользователь); открытые другой
 * страницей (hasOpener); сайты стартовых страниц — Ctrl+клик по ссылке на них opener не оставляет.
 * tabsMayReturn — возвращаются вкладки прошлого сеанса (SDA-33): сайт от них не отличить, закрываем
 * только страницы самих расширений.
 */
export function isExtensionOpenedTab(
    url: string,
    { hasOpener, startLinks, tabsMayReturn }: { hasOpener: boolean; startLinks: readonly string[]; tabsMayReturn: boolean }
): boolean {
    if (hasOpener) return false;
    if (url.startsWith("chrome-extension://")) return true;
    if (tabsMayReturn || !/^https?:\/\//i.test(url)) return false;
    const host = hostOf(url);
    return host !== null && !startLinks.some((link) => hostOf(link) === host);
}
