import { MIN_STORE_CHROME_VERSION, noteBrowserVersion, parseChromeVersion, resetBrowserVersion, storeChromeVersion } from "../browserVersion";

afterEach(() => resetBrowserVersion());

describe("SDA-29: версия Chrome для Chrome Web Store", () => {
    it("разбирает ответ browser.version()", () => {
        expect(parseChromeVersion("Chrome/143.0.7499.4")).toBe("143.0.7499.4");
        expect(parseChromeVersion("HeadlessChrome/143.0.7499.4")).toBe("143.0.7499.4");
        expect(parseChromeVersion("143.0.7499.4")).toBe("143.0.7499.4");
        expect(parseChromeVersion("Chrome/143")).toBeNull();
        expect(parseChromeVersion(undefined)).toBeNull();
    });
    it("пока браузер не запускался — нижняя граница, а не Chromium самого Electron", () => {
        expect(storeChromeVersion()).toBe(MIN_STORE_CHROME_VERSION);
    });
    it("после запуска — версия браузера аккаунта", () => {
        noteBrowserVersion("Chrome/150.0.7000.1");
        expect(storeChromeVersion()).toBe("150.0.7000.1");
    });
    it("версия ниже границы и мусор не опускают prodversion", () => {
        noteBrowserVersion("Chrome/98.0.4758.141");
        expect(storeChromeVersion()).toBe(MIN_STORE_CHROME_VERSION);
        noteBrowserVersion("garbage");
        expect(storeChromeVersion()).toBe(MIN_STORE_CHROME_VERSION);
    });
});
