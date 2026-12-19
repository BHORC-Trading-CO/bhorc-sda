// Расширения из Chrome Web Store в профиле аккаунта: что нужно сделать и как это делает вкладка магазина.
import fs from "fs";
import os from "os";
import path from "path";
import {
    hasStoreActions, planStoreExtensions, readProfileStoreExtensions, STORE_API_PAGE, syncStoreExtensions, wantedStoreExtensions,
} from "../storeExtensionSync";

const A = "a".repeat(32);
const B = "b".repeat(32);
const C = "c".repeat(32);

const tempDirs: string[] = [];
function tempDir(name: string) {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `sda-store-sync-${name}-`)));
    tempDirs.push(dir);
    return dir;
}
function managed(root: string, id: string, manifest: object | null = { manifest_version: 3, name: `Ext ${id[0]}`, version: "1.0" }) {
    const dir = path.join(root, id);
    fs.mkdirSync(dir);
    if (manifest) fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    return dir;
}
let log: jest.SpyInstance;
beforeEach(() => { log = jest.spyOn(console, "log").mockImplementation(() => {}); });
afterEach(() => log.mockRestore());
afterAll(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe("чего настройки хотят от профиля", () => {
    it("включённые — с manifest.json и именем, выключенные и убранные — по ID; выбранные папки не участвуют", () => {
        const root = tempDir("root");
        const local = tempDir("local");
        fs.writeFileSync(path.join(local, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Local", version: "1" }));
        const wanted = wantedStoreExtensions(
            [{ path: managed(root, A), enabled: true }, { path: local, enabled: true }, { path: managed(root, B), enabled: false }],
            [C, B, "not-an-id"],
            root
        );
        expect(wanted.on).toEqual([{ id: A, name: "Ext a", manifest: JSON.stringify({ manifest_version: 3, name: "Ext a", version: "1.0" }) }]);
        expect(wanted.off).toEqual([B]);
        // B снова в списке — удалять его нельзя.
        expect(wanted.remove).toEqual([C]);
    });

    it("включённое со сломанной папкой пропускается с записью в лог", () => {
        const root = tempDir("root");
        const wanted = wantedStoreExtensions([{ path: managed(root, A, null), enabled: true }], [], root);
        expect(wanted).toEqual({ on: [], off: [], remove: [] });
        expect(log).toHaveBeenCalledWith(expect.stringContaining(A));
    });
});

describe("расширения из магазина по файлам профиля", () => {
    it("берутся только установленные из магазина; причины выключения — списком, маской или state", async () => {
        const profile = tempDir("profile");
        fs.mkdirSync(path.join(profile, "Default"));
        fs.writeFileSync(path.join(profile, "Default", "Secure Preferences"), JSON.stringify({ extensions: { settings: {
            [A]: { location: 1, path: `${A}\\1.0_0`, disable_reasons: [] },
            [B]: { location: 1, path: `${B}\\1.0_0`, disable_reasons: [1] },
            // Удалённое (пустая запись), компонент браузера и распакованное — не из магазина.
            [C]: {},
            ["d".repeat(32)]: { location: 5, path: "C:\\chrome\\resources\\pdf" },
            ["e".repeat(32)]: { location: 4, path: "C:\\unpacked" },
        } } }));
        fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({ extensions: { settings: {
            ["f".repeat(32)]: { location: 1, path: "x", disable_reasons: 0 },
            ["g".repeat(32)]: { location: 1, path: "x", state: 0 },
        } } }));
        expect([...(await readProfileStoreExtensions(profile))]).toEqual([
            [A, { disabled: false }], [B, { disabled: true }], ["f".repeat(32), { disabled: false }], ["g".repeat(32), { disabled: true }],
        ]);
    });

    it("файлов нет или они битые — пусто, без ошибки", async () => {
        const profile = tempDir("profile");
        expect((await readProfileStoreExtensions(profile)).size).toBe(0);
        fs.mkdirSync(path.join(profile, "Default"));
        fs.writeFileSync(path.join(profile, "Default", "Secure Preferences"), "{");
        expect((await readProfileStoreExtensions(profile)).size).toBe(0);
    });
});

describe("план", () => {
    const wanted = { on: [{ id: A, manifest: "{}", name: "A" }, { id: B, manifest: "{}", name: "B" }], off: [C], remove: ["d".repeat(32)] };
    it("ставим отсутствующее, включаем выключенное, выключаем включённое, удаляем убранное", () => {
        const actions = planStoreExtensions(wanted, new Map([[B, { disabled: true }], [C, { disabled: false }], ["d".repeat(32), { disabled: false }]]));
        expect(actions).toEqual({ install: [wanted.on[0]], enable: [B], disable: [C], uninstall: ["d".repeat(32)] });
        expect(hasStoreActions(actions)).toBe(true);
    });
    it("профиль уже соответствует настройкам — делать нечего", () => {
        const actions = planStoreExtensions(wanted, new Map([[A, { disabled: false }], [B, { disabled: false }], [C, { disabled: true }]]));
        expect(hasStoreActions(actions)).toBe(false);
    });
});

describe("синхронизация во вкладке магазина", () => {
    /** Вкладка: первый evaluate — список расширений браузера, остальные — действия по порядку. */
    function fakePage(list: { id: string; enabled: boolean }[] | null, results: (string | null)[] = []) {
        const calls: any[][] = [];
        const session = { send: jest.fn(async () => ({ result: { value: null } })), detach: jest.fn(async () => undefined) };
        const page = {
            goto: jest.fn(async () => undefined),
            evaluate: jest.fn(async (_fn: any, ...args: any[]) => {
                if (page.evaluate.mock.calls.length === 1) return list;
                calls.push(args);
                return results.length ? results.shift() : null;
            }),
            target: () => ({ createCDPSession: async () => session }),
        };
        return { page, calls, session };
    }
    const wanted = { on: [{ id: A, manifest: "{\"name\":\"A\"}", name: "A" }], off: [B], remove: [C] };

    it("идёт на страницу магазина и делает только нужное по состоянию самого браузера", async () => {
        const { page, calls, session } = fakePage([{ id: B, enabled: true }, { id: C, enabled: true }]);
        expect(await syncStoreExtensions(page, wanted)).toEqual([]);
        expect(page.goto).toHaveBeenCalledWith(STORE_API_PAGE, expect.objectContaining({ waitUntil: "domcontentloaded" }));
        expect(calls).toEqual([[{ id: A, manifest: "{\"name\":\"A\"}", localizedName: "A" }], [B, false]]);
        expect(session.send).toHaveBeenCalledTimes(1);
        const uninstall = (session.send.mock.calls[0] as any[])[1];
        expect(uninstall.userGesture).toBe(true);
        expect(uninstall.expression).toContain(`chrome.management.uninstall("${C}"`);
        expect(session.detach).toHaveBeenCalled();
    });

    it("уже установлено и включено — ничего не делает", async () => {
        const { page, calls, session } = fakePage([{ id: A, enabled: true }, { id: B, enabled: false }]);
        expect(await syncStoreExtensions(page, wanted)).toEqual([]);
        expect(calls).toEqual([]);
        expect(session.send).not.toHaveBeenCalled();
    });

    it("ошибка одного расширения возвращается строкой и остальным не мешает", async () => {
        const { page, calls } = fakePage([{ id: B, enabled: true }], ["Manifest file is invalid"]);
        expect(await syncStoreExtensions(page, wanted)).toEqual([expect.stringContaining(`${A}: Manifest file is invalid`)]);
        expect(calls).toHaveLength(2);
    });

    it("на странице нет API магазина — ошибка", async () => {
        await expect(syncStoreExtensions(fakePage(null).page, wanted)).rejects.toThrow("Chrome Web Store");
    });
});
