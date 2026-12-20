import fs from "fs";
import os from "os";
import path from "path";

const mockData: Record<string, unknown> = {};
jest.mock("../../newStorage/createStore", () => ({
    __esModule: true,
    default: () => ({ get: (key: string, fallback?: unknown) => (key in mockData ? mockData[key] : fallback), set: (key: string, value: unknown) => { mockData[key] = value; } }),
}));
const mockInstall = jest.fn();
jest.mock("../webStoreExtension", () => ({
    ...jest.requireActual("../webStoreExtension"),
    installWebStoreExtension: (...args: unknown[]) => mockInstall(...args),
}));
import {
    applyFirstRunDefaults, forgetBundledExtension, installDefaultExtension, isBundledExtension, QUICKTRADE_EXTENSION_ID, QUICKTRADE_LINK,
} from "../browserDefaults";
import { DEFAULT_START_LINK } from "../browserSettings";
import BrowserSettingsStorage from "../../newStorage/BrowserSettingsStorage";

let dir: string;
beforeEach(() => {
    for (const key of Object.keys(mockData)) delete mockData[key];
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sda-defaults-")));
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "QuickTrade", version: "1.0" }));
    mockInstall.mockReset().mockResolvedValue({ id: QUICKTRADE_EXTENSION_ID, dir });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const deps = {} as any;

it("новый пользователь: сайт после страницы Steam и расширение", async () => {
    applyFirstRunDefaults();
    expect(BrowserSettingsStorage.Get().startLinks).toEqual([DEFAULT_START_LINK, QUICKTRADE_LINK]);
    expect(await installDefaultExtension(deps)).toBe(true);
    expect(mockInstall).toHaveBeenCalledWith(QUICKTRADE_EXTENSION_ID, deps);
    expect(BrowserSettingsStorage.Get().extensions).toEqual([{ path: dir, enabled: true }]);
});

it.each([
    ["есть аккаунты", { steamAccounts: { a: {} } }],
    ["есть прокси", { proxies: { a: {} } }],
    ["настройки браузера уже сохраняли", { browserSettings: { startLinks: ["https://a.test/"], extensions: [] } }],
])("уже пользуется SDA (%s) — ничего не меняется", async (_name, data) => {
    Object.assign(mockData, data);
    const before = BrowserSettingsStorage.Get();
    applyFirstRunDefaults();
    expect(await installDefaultExtension(deps)).toBe(false);
    expect(BrowserSettingsStorage.Get()).toEqual(before);
    expect(mockInstall).not.toHaveBeenCalled();
});

it("нет сети — ждёт следующей попытки; убранное потом не возвращается", async () => {
    applyFirstRunDefaults();
    mockInstall.mockRejectedValueOnce(new Error("offline"));
    await expect(installDefaultExtension(deps)).rejects.toThrow("offline");
    applyFirstRunDefaults();
    expect(await installDefaultExtension(deps)).toBe(true);
    BrowserSettingsStorage.Save({ ...BrowserSettingsStorage.Get(), startLinks: [], extensions: [] });
    applyFirstRunDefaults();
    expect(await installDefaultExtension(deps)).toBe(false);
    expect(BrowserSettingsStorage.Get()).toMatchObject({ startLinks: [], extensions: [] });
});

it("пометка «вместе с SDA»: только пока стоит то, что поставила SDA", async () => {
    applyFirstRunDefaults();
    expect(isBundledExtension(QUICKTRADE_EXTENSION_ID)).toBe(false);
    await installDefaultExtension(deps);
    expect(isBundledExtension(QUICKTRADE_EXTENSION_ID)).toBe(true);
    expect(isBundledExtension("b".repeat(32))).toBe(false);
    forgetBundledExtension(["b".repeat(32)]);
    expect(isBundledExtension(QUICKTRADE_EXTENSION_ID)).toBe(true);
    forgetBundledExtension([QUICKTRADE_EXTENSION_ID]);
    expect(isBundledExtension(QUICKTRADE_EXTENSION_ID)).toBe(false);
});

it("пользователь успел добавить расширение сам — без пометки", async () => {
    applyFirstRunDefaults();
    BrowserSettingsStorage.Save({ ...BrowserSettingsStorage.Get(), extensions: [{ path: dir, enabled: false }] });
    await installDefaultExtension(deps);
    expect(isBundledExtension(QUICKTRADE_EXTENSION_ID)).toBe(false);
    expect(BrowserSettingsStorage.Get().extensions).toEqual([{ path: dir, enabled: false }]);
});
