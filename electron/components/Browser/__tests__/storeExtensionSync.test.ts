// Копии расширений, которые поставил в профиль Chrome Web Store: что включить или выключить.
import fs from "fs";
import os from "os";
import path from "path";
import {
    hasStoreActions, planStoreExtensions, readProfileExtensions, STORE_API_PAGE, syncStoreExtensions, wantedStoreExtensions,
} from "../storeExtensionSync";

const [A, B, C, D, E, F] = ["a", "b", "c", "d", "e", "f"].map((letter) => letter.repeat(32));

const tempDirs: string[] = [];
function tempDir(name: string) {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `sda-store-sync-${name}-`)));
    tempDirs.push(dir);
    return dir;
}
afterAll(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

it("настройки: включённые, выключенные и убранные; выбранные папки не участвуют, снова добавленное не выключаем", () => {
    const root = tempDir("root");
    expect(wantedStoreExtensions(
        [{ path: path.join(root, A), enabled: true }, { path: tempDir("local"), enabled: true }, { path: path.join(root, B), enabled: false }],
        [C, A, "not-an-id"],
        root
    )).toEqual({ on: [A], off: [B, C] });
});

describe("расширения по файлам профиля", () => {
    it("из магазина и из --load-extension; причины выключения — списком, маской или state", async () => {
        const profile = tempDir("profile");
        fs.mkdirSync(path.join(profile, "Default"));
        fs.writeFileSync(path.join(profile, "Default", "Secure Preferences"), JSON.stringify({ extensions: { settings: {
            [A]: { location: 1, path: `${A}\\1.0_0`, disable_reasons: [] },
            [B]: { location: 8, path: "C:\\data\\b", disable_reasons: [1] },
            // Удалённое (пустая запись) и компонент браузера.
            [C]: {},
            [D]: { location: 5, path: "C:\\chrome\\resources\\pdf" },
        } } }));
        fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({ extensions: { settings: {
            [E]: { location: 1, path: "x", disable_reasons: 0 },
            [F]: { location: 1, path: "x", state: 0 },
        } } }));
        expect([...(await readProfileExtensions(profile))]).toEqual([
            [A, { disabled: false, fromStore: true }], [B, { disabled: true, fromStore: false }],
            [E, { disabled: false, fromStore: true }], [F, { disabled: true, fromStore: true }],
        ]);
    });
    it("файлов нет или они битые — пусто, без ошибки", async () => {
        const profile = tempDir("profile");
        expect((await readProfileExtensions(profile)).size).toBe(0);
        fs.mkdirSync(path.join(profile, "Default"));
        fs.writeFileSync(path.join(profile, "Default", "Secure Preferences"), "{");
        expect((await readProfileExtensions(profile)).size).toBe(0);
    });
});

it("план: включить выключенное, выключить только копию из магазина", () => {
    const wanted = { on: [A, B], off: [C, D, E] };
    const actions = planStoreExtensions(wanted, new Map([
        [B, { disabled: true, fromStore: true }],
        [C, { disabled: false, fromStore: true }],
        [D, { disabled: false, fromStore: false }],
        [E, { disabled: true, fromStore: true }],
    ]));
    expect(actions).toEqual({ enable: [B], disable: [C] });
    expect(hasStoreActions(actions)).toBe(true);
    expect(hasStoreActions(planStoreExtensions(wanted, new Map()))).toBe(false);
});

describe("синхронизация во вкладке магазина", () => {
    /** Первый evaluate — есть ли API, остальные — действия по порядку. */
    function fakePage(hasApi: boolean, results: (string | null)[] = []) {
        const calls: any[][] = [];
        const page = {
            goto: jest.fn(async () => undefined),
            evaluate: jest.fn(async (_fn: any, ...args: any[]) => {
                if (page.evaluate.mock.calls.length === 1) return hasApi;
                calls.push(args);
                return results.length ? results.shift() : null;
            }),
        };
        return { page, calls };
    }
    it("включает и выключает; ошибка одного возвращается строкой и остальным не мешает", async () => {
        const { page, calls } = fakePage(true, ["not allowed"]);
        expect(await syncStoreExtensions(page, { enable: [A], disable: [B] })).toEqual([`enable ${A}: not allowed`]);
        expect(page.goto).toHaveBeenCalledWith(STORE_API_PAGE, expect.objectContaining({ waitUntil: "domcontentloaded" }));
        expect(calls).toEqual([[A, true], [B, false]]);
    });
    it("на странице нет API — ошибка", async () => {
        await expect(syncStoreExtensions(fakePage(false).page, { enable: [A], disable: [] })).rejects.toThrow("Chrome Web Store");
    });
});

describe("устаревшие записи расширений в профиле", () => {
    const { dropStaleExtensionRecords, withoutStaleExtensionRecords } = require("../storeExtensionSync");
    // Текст — как пишет Chromium, с числами, которые JSON.stringify записал бы иначе (1.0, 1e3).
    const entry = (location: number, version?: string) =>
        `{"location":${location},"path":"C:\\\\ext\\\\\\"x\\"","ratio":1.0${version ? `,"manifest":{"version":"${version}","name":"{[,"}` : ""}}`;
    const prefsText = (records: [string, string][]) =>
        `{"big":1e3,"extensions":{"other":[1,{"settings":0}],"settings":{${records.map(([id, text]) => `"${id}":${text}`).join(",")}}},"tail":1.0}`;

    it("убирает только записи с манифестом; остальной текст не меняется ни на символ", () => {
        const text = prefsText([[A, entry(8)], [B, entry(8, "1.16.0")], [C, entry(1, "1.15.0")], [D, entry(8, "2.0")]]);
        const update = withoutStaleExtensionRecords(text, [A, B, C, "not-an-id"]);
        expect(update.removed).toEqual([B, C]);
        expect(update.text).toBe(prefsText([[A, entry(8)], [D, entry(8, "2.0")]]));
    });
    it("первая, последняя и единственная запись", () => {
        const stale = entry(8, "1.0");
        expect(withoutStaleExtensionRecords(prefsText([[A, stale], [B, entry(8)]]), [A]).text).toBe(prefsText([[B, entry(8)]]));
        expect(withoutStaleExtensionRecords(prefsText([[B, entry(8)], [A, stale]]), [A]).text).toBe(prefsText([[B, entry(8)]]));
        expect(withoutStaleExtensionRecords(prefsText([[A, stale]]), [A]).text).toBe(prefsText([]));
    });
    it("нечего убирать, чужое расположение или битый файл — null", () => {
        expect(withoutStaleExtensionRecords(prefsText([[A, entry(8)]]), [A])).toBeNull();
        expect(withoutStaleExtensionRecords(prefsText([[A, entry(4, "1.0")]]), [A])).toBeNull();
        expect(withoutStaleExtensionRecords(prefsText([[A, entry(8, "1.0")]]), [B])).toBeNull();
        expect(withoutStaleExtensionRecords("{broken", [A])).toBeNull();
        expect(withoutStaleExtensionRecords("{}", [A])).toBeNull();
    });
    it("файлы профиля: запись убрана, временных файлов нет; запуск отменили — файл не тронут", async () => {
        const profile = tempDir("stale");
        const dir = path.join(profile, "Default");
        fs.mkdirSync(dir);
        const text = prefsText([[A, entry(8, "1.16.0")], [B, entry(8)]]);
        fs.writeFileSync(path.join(dir, "Secure Preferences"), text);

        expect(await dropStaleExtensionRecords(profile, [A], () => false)).toEqual([]);
        expect(fs.readFileSync(path.join(dir, "Secure Preferences"), "utf8")).toBe(text);

        expect(await dropStaleExtensionRecords(profile, [A], () => true)).toEqual([A]);
        expect(fs.readFileSync(path.join(dir, "Secure Preferences"), "utf8")).toBe(prefsText([[B, entry(8)]]));
        expect(fs.readdirSync(dir)).toEqual(["Secure Preferences"]);
        expect(await dropStaleExtensionRecords(profile, [A], () => true)).toEqual([]);
    });
});
