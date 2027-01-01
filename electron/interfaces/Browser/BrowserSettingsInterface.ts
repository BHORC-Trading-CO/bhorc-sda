/** Распакованное расширение в настройках браузера (SDA-6). path — абсолютный путь к папке с manifest.json. */
export interface BrowserExtensionSetting {
    path: string;
    enabled: boolean;
}

/** Общие для всех аккаунтов настройки браузера: стартовые ссылки и расширения (config.json, ключ browserSettings). */
export default interface BrowserSettingsInterface {
    startLinks: string[];
    extensions: BrowserExtensionSetting[];
    /**
     * SDA-33: при запуске вернуть вкладки прошлого сеанса, стартовые страницы — только если ничего
     * не вернулось. Выключено (по умолчанию, и у старых установок без ключа) — только стартовые страницы.
     */
    restoreTabs: boolean;
    /** Обновлять расширения из Chrome Web Store самим SDA. По умолчанию включено. */
    autoUpdateExtensions: boolean;
}

/** Состояние папки расширения сейчас: ok, папки/manifest.json нет, manifest не проходит проверку. */
export type BrowserExtensionStatus = "ok" | "missing" | "invalid";

/**
 * Новая версия расширения из магазина: ready — скачана и встанет, когда закроются браузеры
 * аккаунтов; access — просит больше доступа и ждёт согласия на странице.
 */
export interface BrowserExtensionUpdate {
    version: string;
    state: "ready" | "access";
}

/**
 * Что сказал сервер обновлений при последней проверке (с запуска SDA): latest — новее установленной
 * версии нет; outdated — есть версия latest; failed — проверить не удалось.
 */
export interface BrowserExtensionCheck {
    state: "latest" | "outdated" | "failed";
    latest?: string;
    /** Когда проверяли, мс с 1970 года. */
    checkedAt: number;
}

/** Расширение для страницы Browser: к сохранённому добавлены имя и версия из manifest.json. */
export interface BrowserExtensionView extends BrowserExtensionSetting {
    name: string;
    version: string;
    status: BrowserExtensionStatus;
    /** SDA-29: иконка из manifest.json как data URL (PNG/JPEG/GIF/WebP); нет — значок-заглушка. */
    icon?: string;
    /** Страница в Chrome Web Store — у расширений, добавленных ссылкой; у папок с диска поля нет. */
    storeUrl?: string;
    update?: BrowserExtensionUpdate;
    /** У расширений из магазина, когда их версию уже проверяли. */
    check?: BrowserExtensionCheck;
    /** Расширение поставила сама SDA при первом запуске, а не пользователь. */
    bundled?: boolean;
}

/** Блок страницы, к которому относится отказ main: стартовые ссылки или расширения. */
export type BrowserSettingsSection = "links" | "extensions";

/** Отказ сохранения или выбора папки; message уже переведён в main. */
export interface BrowserSettingsError {
    section: BrowserSettingsSection;
    message: string;
}

/** SDA-29: установка из Chrome Web Store закончилась; ok — расширение в списке. */
export interface BrowserInstallResult {
    ok: boolean;
}

/** Проверка обновлений расширений по кнопке закончилась; состояние — BROWSER_SETTINGS_GET. */
export interface BrowserCheckUpdatesResult {
    ok: boolean;
}

export interface BrowserSettingsView {
    startLinks: string[];
    extensions: BrowserExtensionView[];
    restoreTabs: boolean;
    autoUpdateExtensions: boolean;
}
