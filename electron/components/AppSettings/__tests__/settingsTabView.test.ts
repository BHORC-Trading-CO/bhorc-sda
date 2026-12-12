// Settings page markup (SDA-35, SDA-36): wording per platform, what is disabled and why.
jest.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
    Trans: () => null,
}));
const mockAppSettings: Record<string, any> = {};
const mockGiftOffers: Record<string, any> = {};
const mockGroups: { list: any[] } = { list: [] };
jest.mock("../../../../src/store/store", () => ({
    __esModule: true,
    default: {
        get appSettings() { return mockAppSettings; },
        get giftOffers() { return mockGiftOffers; },
        groups: { getGroups: () => mockGroups.list },
    },
}));

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import SettingsTab from "../../../../src/pages/Main/tabs/SettingsTab/SettingsTab";

const g = globalThis as any;
const ALL_OFF = { closeToTray: false, launchAtLogin: false, startMinimized: false, autoAcceptGifts: false };
const GIFT_DEFAULTS = { senders: "anyone", allowedSenders: [], skipEscrow: false, intervalMinutes: 3, scope: "all", groupIds: [] };

function render(platform: NodeJS.Platform, state: Record<string, any>, gifts: Record<string, any> = {}, groups: any[] = []) {
    g.window = { Main: { platform } };
    mockGroups.list = groups;
    Object.assign(mockGiftOffers, { isLoaded: true, settings: GIFT_DEFAULTS, log: [], error: null, save: jest.fn() }, gifts);
    Object.assign(mockAppSettings, { isLoaded: true, settings: ALL_OFF, loginItem: "supported", trayUnavailable: false, error: null, set: jest.fn() }, state);
    return renderToStaticMarkup(React.createElement(SettingsTab));
}

/** The switch button of a row: its attributes up to the closing ">". */
function switchOf(html: string, id: string): string {
    const match = html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`));
    if (!match) throw new Error(`no switch ${id}`);
    return match[0];
}

afterEach(() => { delete g.window; });

it("Windows: tray wording, every switch reflects the stored value", () => {
    const html = render("win32", { settings: { closeToTray: true, launchAtLogin: true, startMinimized: false, autoAcceptGifts: false } });
    expect(html).toContain("settings.background.closeToTray.label<");
    expect(html).toContain("settings.background.startMinimized.label<");
    expect(html).not.toContain("labelMac");
    expect(switchOf(html, "settings-close-to-tray")).toContain('aria-checked="true"');
    expect(switchOf(html, "settings-launch-at-login")).toContain('aria-checked="true"');
    expect(switchOf(html, "settings-start-minimized")).toContain('aria-checked="false"');
    expect(switchOf(html, "settings-start-minimized")).not.toContain("disabled");
    expect(switchOf(html, "settings-close-to-tray")).toContain('aria-describedby="settings-close-to-tray-hint"');
});

it("macOS: menu bar wording", () => {
    const html = render("darwin", {});
    expect(html).toContain("settings.background.closeToTray.labelMac");
    expect(html).toContain("settings.background.closeToTray.hintMac");
    expect(html).toContain("settings.background.startMinimized.labelMac");
});

it("start minimized depends on launch at login", () => {
    const html = render("win32", { settings: { ...ALL_OFF, startMinimized: true, autoAcceptGifts: false } });
    expect(switchOf(html, "settings-start-minimized")).toContain('disabled=""');
});

it.each(["unsupportedPlatform", "notPackaged", "translocated"])("login item %s: both startup switches disabled, with the reason", (support) => {
    const html = render("linux", { loginItem: support });
    expect(switchOf(html, "settings-launch-at-login")).toContain('disabled=""');
    expect(switchOf(html, "settings-start-minimized")).toContain('disabled=""');
    expect(switchOf(html, "settings-close-to-tray")).not.toContain("disabled");
    expect(html).toContain(`settings.background.launchAtLogin.${support}`);
    expect(html).not.toContain("settings.background.launchAtLogin.hint");
});

it("tray icon missing: a note says closing still quits; an error from main is shown", () => {
    const html = render("win32", { settings: { ...ALL_OFF, closeToTray: true }, trayUnavailable: true, error: "Could not change system startup: denied" });
    expect(html).toContain('data-testid="settings-tray-unavailable"');
    expect(html).toContain("settings.background.trayUnavailable");
    expect(html).toContain('role="alert">Could not change system startup: denied</p>');
});

it("nothing but the header until main has answered", () => {
    const html = render("win32", { isLoaded: false });
    expect(html).toContain("settings.title");
    expect(html).not.toContain("settings-close-to-tray");
});

it("gift trade offers: its own card, the switch reflects the stored value", () => {
    expect(switchOf(render("win32", {}), "settings-auto-accept-gifts")).toContain('aria-checked="false"');
    const html = render("win32", { settings: { ...ALL_OFF, autoAcceptGifts: true } });
    expect(html).toContain("settings.tradeOffers.title");
    expect(switchOf(html, "settings-auto-accept-gifts")).toContain('aria-checked="true"');
    expect(switchOf(html, "settings-auto-accept-gifts")).toContain('aria-describedby="settings-auto-accept-gifts-hint"');
});

describe("gift trade offers card (SDA-48)", () => {
    const ID = "76561198000000001";

    it("defaults: anyone, all accounts, 3 minutes, an empty log; no sender list and no groups shown", () => {
        const html = render("win32", {});
        expect(switchOf(html, "settings-gift-skip-escrow")).toContain('aria-checked="false"');
        expect(html).toMatch(/<option selected="" value="anyone">/);
        expect(html).toMatch(/<option selected="" value="all">/);
        expect(html).toMatch(/data-testid="settings-gift-interval"[^>]*value="3"/);
        expect(html).toContain("settings.tradeOffers.log.empty");
        expect(html).not.toContain("settings-gift-allowed");
        expect(html).not.toContain("settings-gift-groups");
    });

    it("sender list mode: the list is shown, one id per line", () => {
        const html = render("win32", {}, { settings: { ...GIFT_DEFAULTS, senders: "list", allowedSenders: [ID, "76561198000000002"] } });
        expect(html).toMatch(/<textarea[^>]*data-testid="settings-gift-allowed"[^>]*>76561198000000001\n76561198000000002<\/textarea>/);
    });

    it("groups mode: active groups as checkboxes, the selected one checked; none selected -> a note", () => {
        const groups = [{ id: "g1", name: "Farm" }, { id: "g2", name: "Main" }];
        const html = render("win32", {}, { settings: { ...GIFT_DEFAULTS, scope: "groups", groupIds: ["g2"] } }, groups);
        expect(html).toMatch(/<input type="checkbox"\/><span>Farm<\/span>/);
        expect(html).toMatch(/<input type="checkbox" checked=""\/><span>Main<\/span>/);
        expect(html).not.toContain("settings.tradeOffers.scope.none");
        expect(render("win32", {}, { settings: { ...GIFT_DEFAULTS, scope: "groups" } }, groups)).toContain("settings.tradeOffers.scope.none");
        expect(render("win32", {}, { settings: { ...GIFT_DEFAULTS, scope: "groups" } })).toContain('data-testid="settings-gift-no-groups"');
    });

    it("accepted gifts are listed with the account; a refusal from main is shown", () => {
        const log = [{ time: 1, accountId: "a", accountName: "login-a", offerId: "5", partner: ID, items: 2 }];
        const html = render("win32", {}, { log, error: "The interval was not saved" });
        expect(html).toContain(">login-a</span>");
        expect(html).not.toContain("settings.tradeOffers.log.empty");
        expect(html).toContain('role="alert">The interval was not saved</p>');
    });

    it("nothing but the switches until main has answered", () => {
        const html = render("win32", {}, { isLoaded: false });
        expect(html).toContain("settings-auto-accept-gifts");
        expect(html).not.toContain("settings-gift-senders");
    });
});

describe("SDA updates", () => {
    const mockStore = require("../../../../src/store/store").default;
    afterEach(() => { delete mockStore.update; });

    it("shows a manual check and version even when automatic checks are off", () => {
        mockStore.update = { version: "2.0.0", state: "idle", automatic: false };
        const html = render("win32", {});
        expect(html).toContain("v2.0.0");
        expect(html).toContain("updates.check");
        expect(switchOf(html, "update-automatic")).toContain('aria-checked="false"');
        expect(html).not.toContain("updates.install");
    });
    it("shows the actions only for a verified package and renders notes as text", () => {
        mockStore.update = { version: "2.0.0", state: "ready", automatic: true, notes: "<b>Feature</b>" };
        const html = render("darwin", {});
        expect(html).toContain("updates.install");
        expect(html).toContain("updates.defer");
        expect(html).toContain("&lt;b&gt;Feature&lt;/b&gt;");
        mockStore.update = { version: "2.0.0", state: "invalid", automatic: true };
        expect(render("darwin", {})).not.toContain("updates.install");
    });
});
