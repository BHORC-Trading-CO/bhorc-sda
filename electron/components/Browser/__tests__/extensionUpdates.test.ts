import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import {
    addedAccess, applyIfIdle, discardPendingUpdates, holdStoreExtensions, parseUpdateCheck, pendingUpdate, updateStoreExtensions,
} from "../extensionUpdates";
import { extensionIdFromPublicKey, installWebStoreExtension } from "../webStoreExtension";
import { setMainLanguage } from "../../../i18n";

beforeAll(() => setMainLanguage("en"));

// --- Подписанный CRX3 с минимальным содержимым: распаковку подменяют тесты ---
const key = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const spki = key.publicKey.export({ format: "der", type: "spki" }) as Buffer;
function crx() {
    const varint = (value: number) => { const out: number[] = []; while (value > 127) { out.push((value & 127) | 128); value >>>= 7; } return Buffer.from([...out, value]); };
    const field = (n: number, bytes: Buffer) => Buffer.concat([varint(n * 8 + 2), varint(bytes.length), bytes]);
    const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); return b; };
    const signed = field(1, crypto.createHash("sha256").update(spki).digest().subarray(0, 16));
    const archive = Buffer.from("PK");
    const signature = crypto.sign("sha256", Buffer.concat([Buffer.from("CRX3 SignedData\x00", "binary"), u32(signed.length), signed, archive]), key.privateKey);
    const header = Buffer.concat([field(2, Buffer.concat([field(1, spki), field(2, signature)])), field(10000, signed)]);
    return Buffer.concat([Buffer.from("Cr24"), u32(3), u32(header.length), header, archive]);
}
const ID = extensionIdFromPublicKey(spki);

const tempDirs: string[] = [];
afterAll(() => tempDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
beforeEach(() => { jest.spyOn(console, "log").mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

const reply = (version: string | null, id = ID) =>
    `<gupdate><app appid="${id}" status="ok"><updatecheck ${version ? `codebase="https://x/" status="ok" version="${version}"` : 'status="noupdate"'}/></app></gupdate>`;

function setup(installed: object) {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sda-ext-update-")));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, ID));
    fs.writeFileSync(path.join(root, ID, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "X", version: "1.9", ...installed }));
    const version = () => JSON.parse(fs.readFileSync(path.join(root, ID, "manifest.json"), "utf8")).version;
    return { root, version };
}
/** Сервер: ответ о версии и архив. */
function server(root: string, latest: string | null, manifest: object = {}) {
    const download = jest.fn(async (url: string) => (url.includes("updatecheck") ? Buffer.from(reply(latest)) : crx()));
    const extract = jest.fn(async (_archive: Buffer, dir: string) => {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "X", version: latest, ...manifest }));
    });
    return { root, chromeVersion: "160.0.0.0", download, extract, extractTimeoutMs: 5000 };
}

it("ответ сервера: новая версия; нет новой, чужой ID или мусор — null", () => {
    expect(parseUpdateCheck(reply("3.7.2"), ID)).toBe("3.7.2");
    expect(parseUpdateCheck(reply(null), ID)).toBeNull();
    expect(parseUpdateCheck(reply("3.7.2", "b".repeat(32)), ID)).toBeNull();
    expect(parseUpdateCheck("<html>", ID)).toBeNull();
});

describe("новый доступ", () => {
    it("безобидные разрешения и сайты, которые уже разрешены, не считаются", () => {
        expect(addedAccess(
            { permissions: ["storage"], host_permissions: ["*://*.steamcommunity.com/*"] },
            { permissions: ["storage", "alarms"], host_permissions: ["https://steamcommunity.com/market/*"], content_scripts: [{ matches: ["https://api.steamcommunity.com/*"] }] }
        )).toEqual([]);
        expect(addedAccess({ host_permissions: ["<all_urls>"] }, { host_permissions: ["https://any.test/*"] })).toEqual([]);
    });
    it("новое разрешение, сайт или сайт в content_scripts — считаются", () => {
        expect(addedAccess(
            { permissions: ["storage"], host_permissions: ["https://a.test/*"] },
            { permissions: ["cookies"], host_permissions: ["*://a.test/*", "https://nota.test/*"], content_scripts: [{ matches: ["<all_urls>"] }] }
        )).toEqual(["cookies", "*://a.test/*", "https://nota.test/*", "<all_urls>"]);
    });
});

describe("обновление", () => {
    it("браузеры не работают — новая версия встаёт сразу, лишних папок нет", async () => {
        const { root, version } = setup({});
        expect(await updateStoreExtensions([ID], server(root, "1.10"))).toBe(true);
        expect(version()).toBe("1.10");
        expect(fs.readdirSync(root)).toEqual([ID]);
    });
    it("новой версии нет — архив не качаем", async () => {
        for (const latest of [null, "1.9", "1.8"]) {
            const { root } = setup({});
            const deps = server(root, latest);
            expect(await updateStoreExtensions([ID], deps)).toBe(false);
            expect(deps.download).toHaveBeenCalledTimes(1);
        }
    });
    it("браузер работает — версия ждёт и встаёт, когда закрылся последний; второй раз не качается", async () => {
        const { root, version } = setup({});
        const first = holdStoreExtensions(root);
        const second = holdStoreExtensions(root);
        await updateStoreExtensions([ID], server(root, "2.0"));
        expect(version()).toBe("1.9");
        expect(pendingUpdate(root, ID)).toEqual({ version: "2.0", state: "ready" });
        const again = server(root, "2.0");
        await updateStoreExtensions([ID], again);
        expect(again.download).toHaveBeenCalledTimes(1);
        first();
        first();
        applyIfIdle(root);
        expect(version()).toBe("1.9");
        second();
        // Следующий запуск браузера: сначала обновление.
        holdStoreExtensions(root)();
        expect(version()).toBe("2.0");
        expect(pendingUpdate(root, ID)).toBeNull();
    });
    it("больше доступа — сама не ставится и не качается снова; установка со страницы ставит", async () => {
        const { root, version } = setup({});
        const more = { permissions: ["cookies"] };
        expect(await updateStoreExtensions([ID], server(root, "2.0", more))).toBe(true);
        expect(version()).toBe("1.9");
        expect(pendingUpdate(root, ID)).toEqual({ version: "2.0", state: "access" });
        const again = server(root, "2.0", more);
        expect(await updateStoreExtensions([ID], again)).toBe(false);
        expect(again.download).toHaveBeenCalledTimes(1);
        await installWebStoreExtension(ID, server(root, "2.0", more));
        expect(version()).toBe("2.0");
        expect(fs.readdirSync(root)).toEqual([ID]);
    });
    it("сервер недоступен — старая версия на месте, остальные проверяются", async () => {
        const { root, version } = setup({});
        const deps = server(root, "2.0");
        deps.download.mockRejectedValueOnce(new Error("offline"));
        expect(await updateStoreExtensions([ID, ID], deps)).toBe(true);
        expect(version()).toBe("2.0");
    });
    it("расширение убрали, пока версия ждала, — она удаляется", async () => {
        const { root } = setup({});
        const release = holdStoreExtensions(root);
        await updateStoreExtensions([ID], server(root, "2.0"));
        fs.rmSync(path.join(root, ID), { recursive: true });
        release();
        applyIfIdle(root);
        expect(fs.readdirSync(root)).toEqual([]);
    });
});

describe("автообновление выключено", () => {
    it("сервер не спрашиваем; выключили во время скачивания — версия не ставится", async () => {
        const { root, version } = setup({});
        const deps = server(root, "2.0");
        expect(await updateStoreExtensions([ID], deps, () => false)).toBe(false);
        expect(deps.download).not.toHaveBeenCalled();
        let enabled = true;
        deps.extract.mockImplementationOnce(async (_archive: Buffer, dir: string) => {
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "X", version: "2.0" }));
            enabled = false;
        });
        expect(await updateStoreExtensions([ID], deps, () => enabled)).toBe(false);
        expect(version()).toBe("1.9");
        expect(fs.readdirSync(root)).toEqual([ID]);
    });
    it("скачанная и ещё не поставленная версия убирается", async () => {
        const { root, version } = setup({});
        const release = holdStoreExtensions(root);
        await updateStoreExtensions([ID], server(root, "2.0"));
        discardPendingUpdates(root, [ID]);
        release();
        applyIfIdle(root);
        expect(version()).toBe("1.9");
        expect(pendingUpdate(root, ID)).toBeNull();
    });
});

describe("последняя ли версия стоит — для страницы Browser", () => {
    const { checkStatus, forgetChecks, latestOnServer } = require("../extensionUpdates");
    beforeEach(() => forgetChecks());

    it("ответ сервера: «обновлять нечего» — последняя та, что стоит; мусор — null", () => {
        expect(latestOnServer(reply(null), ID, "1.9")).toBe("1.9");
        expect(latestOnServer(reply("2.0"), ID, "1.9")).toBe("2.0");
        expect(latestOnServer(reply(null, "b".repeat(32)), ID, "1.9")).toBeNull();
        expect(latestOnServer("<html>", ID, "1.9")).toBeNull();
    });
    it("не проверяли — ничего; новой версии нет или она встала — latest", async () => {
        const { root } = setup({});
        expect(checkStatus(root, ID)).toBeNull();
        await updateStoreExtensions([ID], server(root, null));
        expect(checkStatus(root, ID)).toEqual({ state: "latest", checkedAt: expect.any(Number) });
        await updateStoreExtensions([ID], server(root, "2.0"));
        expect(checkStatus(root, ID)).toEqual({ state: "latest", checkedAt: expect.any(Number) });
    });
    it("новая версия ждёт закрытия браузеров или согласия — outdated с её номером", async () => {
        const { root } = setup({});
        const release = holdStoreExtensions(root);
        await updateStoreExtensions([ID], server(root, "2.0"));
        expect(checkStatus(root, ID)).toMatchObject({ state: "outdated", latest: "2.0" });
        release();
        applyIfIdle(root);
        expect(checkStatus(root, ID)).toMatchObject({ state: "latest" });
    });
    it("сервер недоступен или ответил не о том — failed", async () => {
        const { root } = setup({});
        const deps = server(root, "2.0");
        deps.download.mockRejectedValueOnce(new Error("offline"));
        await updateStoreExtensions([ID], deps);
        expect(checkStatus(root, ID)).toMatchObject({ state: "failed" });
        deps.download.mockResolvedValueOnce(Buffer.from("<html>"));
        await updateStoreExtensions([ID], deps);
        expect(checkStatus(root, ID)).toMatchObject({ state: "failed" });
    });
});
