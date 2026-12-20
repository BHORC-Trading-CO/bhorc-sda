import { isExtensionOpenedTab } from "../extensionTabs";

describe("вкладка, которую открыло расширение", () => {
    const base = { hasOpener: false, startLinks: ["https://steamcommunity.com/my/", "https://www.csfloat.com/sell"], tabsMayReturn: false };
    const page = "chrome-extension://bphfhlfhnohppnleaehnlfigkkccpglk/onboarding.html";

    it("страница расширения и сайт не из стартовых — да", () => {
        expect(isExtensionOpenedTab(page, base)).toBe(true);
        expect(isExtensionOpenedTab("https://sih.app/welcome", base)).toBe(true);
    });
    it.each(["", "about:blank", "chrome://newtab/", "chrome://extensions/", "https://steamcommunity.com/market/", "https://csfloat.com/item/1"])(
        "вкладка приложения или пользователя — нет: %s", (url) => expect(isExtensionOpenedTab(url, base)).toBe(false)
    );
    it("открытая другой страницей — нет", () => {
        expect(isExtensionOpenedTab("https://sih.app/welcome", { ...base, hasOpener: true })).toBe(false);
    });
    it("возвращаются вкладки прошлого сеанса — только страницы расширений", () => {
        expect(isExtensionOpenedTab("https://sih.app/welcome", { ...base, tabsMayReturn: true })).toBe(false);
        expect(isExtensionOpenedTab(page, { ...base, tabsMayReturn: true })).toBe(true);
    });
});
