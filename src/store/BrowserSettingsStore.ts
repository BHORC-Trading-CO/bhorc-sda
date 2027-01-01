import { makeAutoObservable } from "mobx";
import { Store } from "./store";
import {
    BrowserExtensionView,
    BrowserSettingsError,
    BrowserSettingsSection,
    BrowserSettingsView,
} from "../../electron/interfaces/Browser/BrowserSettingsInterface";

// Стор страницы Browser (SDA-6): общие для всех аккаунтов стартовые ссылки и расширения.
// Каждое действие сразу сохраняется; main проверяет и отвечает сохранённым состоянием,
// при отказе — текстом ошибки и прежним состоянием.
class BrowserSettingsStore {
    root: Store;
    isLoaded: boolean;
    startLinks: string[];
    extensions: BrowserExtensionView[];
    /** SDA-33: возвращать вкладки прошлого сеанса при запуске браузера. */
    restoreTabs: boolean;
    /** SDA сама обновляет расширения из Chrome Web Store. */
    autoUpdateExtensions: boolean;
    /** Последний отказ main; блок страницы, где его показать, тоже говорит main. */
    error: BrowserSettingsError | null;
    isPicking: boolean;
    /** SDA-29: идёт установка из Chrome Web Store. */
    isInstalling: boolean;
    /** Идёт проверка обновлений расширений по кнопке. */
    isCheckingUpdates: boolean;

    constructor(root: Store) {
        this.root = root;
        this.isLoaded = false;
        this.startLinks = [];
        this.extensions = [];
        this.restoreTabs = false;
        this.autoUpdateExtensions = true;
        this.error = null;
        this.isPicking = false;
        this.isInstalling = false;
        this.isCheckingUpdates = false;

        makeAutoObservable(this, { root: false });

        window.Main.browser.onGet((event, settings) => this.apply(settings));
        window.Main.browser.onError((event, error) => this.setError(error));
        window.Main.browser.onInstallDone(() => this.setInstalling(false));
        window.Main.browser.onCheckUpdatesDone(() => this.setCheckingUpdates(false));
        this.load();
    }

    /** При открытии страницы: свежее состояние папок, старая ошибка больше не к месту. */
    load() {
        this.error = null;
        window.Main.browser.get();
    }

    apply(settings: BrowserSettingsView) {
        this.startLinks = settings.startLinks;
        this.extensions = settings.extensions;
        this.restoreTabs = settings.restoreTabs === true;
        this.autoUpdateExtensions = settings.autoUpdateExtensions !== false;
        this.isLoaded = true;
        this.isPicking = false;
    }

    setError(error: BrowserSettingsError | null) {
        this.error = error;
    }

    private save(startLinks: string[], extensions: BrowserExtensionView[], restoreTabs: boolean = this.restoreTabs) {
        this.error = null;
        // Сразу показываем изменение; ответ main его подтвердит или вернёт прежнее.
        this.startLinks = startLinks;
        this.extensions = extensions;
        this.restoreTabs = restoreTabs;
        window.Main.browser.save({
            startLinks: [...startLinks],
            extensions: extensions.map(({ path, enabled }) => ({ path, enabled })),
            restoreTabs,
            autoUpdateExtensions: this.autoUpdateExtensions,
        });
    }

    setRestoreTabs(restoreTabs: boolean) {
        this.save(this.startLinks, this.extensions, restoreTabs);
    }

    setAutoUpdateExtensions(enabled: boolean) {
        this.autoUpdateExtensions = enabled;
        this.save(this.startLinks, this.extensions);
    }

    addLink(link: string) {
        this.save([...this.startLinks, link], this.extensions);
    }

    updateLink(index: number, link: string) {
        this.save(this.startLinks.map((current, i) => (i === index ? link : current)), this.extensions);
    }

    removeLink(index: number) {
        this.save(this.startLinks.filter((_, i) => i !== index), this.extensions);
    }

    moveLink(index: number, delta: -1 | 1) {
        const target = index + delta;
        if (target < 0 || target >= this.startLinks.length) return;
        const links = [...this.startLinks];
        [links[index], links[target]] = [links[target], links[index]];
        this.save(links, this.extensions);
    }

    setExtensionEnabled(path: string, enabled: boolean) {
        this.save(
            this.startLinks,
            this.extensions.map((extension) => (extension.path === path ? { ...extension, enabled } : extension))
        );
    }

    removeExtension(path: string) {
        this.save(this.startLinks, this.extensions.filter((extension) => extension.path !== path));
    }

    pickExtension() {
        this.error = null;
        this.isPicking = true;
        window.Main.browser.pickExtension();
    }

    /** Ссылку проверяет и расширение качает main; ответ — список и, при отказе, текст ошибки. */
    installExtension(link: string) {
        this.error = null;
        this.isInstalling = true;
        window.Main.browser.installExtension(link);
    }

    setInstalling(isInstalling: boolean) {
        this.isInstalling = isInstalling;
    }

    /** Версии проверяет и новые качает main; итог по каждому расширению приходит в списке. */
    checkExtensionUpdates() {
        if (this.isCheckingUpdates) return;
        this.error = null;
        this.isCheckingUpdates = true;
        window.Main.browser.checkExtensionUpdates();
    }

    setCheckingUpdates(isCheckingUpdates: boolean) {
        this.isCheckingUpdates = isCheckingUpdates;
    }

    errorFor(section: BrowserSettingsSection) {
        return this.error && this.error.section === section ? this.error.message : null;
    }
}

export default BrowserSettingsStore;
