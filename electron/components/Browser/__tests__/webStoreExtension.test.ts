import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { app } from "electron";

import BrowserSettingsStorage from "../../newStorage/BrowserSettingsStorage";
import BrowserChannels from "../../../interfaces/IpcChannels/BrowserChannels";
import { browserInstallExtensionListener, browserSettingsGetListener, browserSettingsSaveListener } from "../Listeners/browserSettingsListeners";
import { DEFAULT_START_LINK, inspectExtensionDir } from "../browserSettings";
import {
    extensionIdFromPublicKey,
    extractZipBuffer,
    installWebStoreExtension,
    parseCrx,
    parseWebStoreLink,
    WEBSTORE_DIR_NAME,
    webStoreDownloadUrl,
    WebStoreInstallDeps,
} from "../webStoreExtension";
import { webStoreLinkError } from "../../../../src/pages/Main/tabs/BrowserTab/webStoreLink";
import { setMainLanguage } from "../../../i18n";

beforeAll(() => setMainLanguage("en"));

// --- Сборка CRX3 для тестов ----------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
function crc32(data: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/** ZIP без сжатия (stored): хватает, чтобы проверить настоящую распаковку extract-zip. */
function makeZip(files: Record<string, string>): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const nameBuf = Buffer.from(name, "utf8");
        const data = Buffer.from(content, "utf8");
        const crc = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBuf, data);
        centrals.push(central, nameBuf);
        offset += local.length + nameBuf.length + data.length;
    }
    const centralDir = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 8);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(centralDir.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, centralDir, end]);
}

function varint(value: number): Buffer {
    const bytes: number[] = [];
    while (value > 127) {
        bytes.push((value & 0x7f) | 0x80);
        value = Math.floor(value / 128);
    }
    bytes.push(value);
    return Buffer.from(bytes);
}
const protoBytes = (field: number, bytes: Buffer) => Buffer.concat([varint(field * 8 + 2), varint(bytes.length), bytes]);

const developerKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const developerSpki = developerKey.publicKey.export({ format: "der", type: "spki" }) as Buffer;
const EXT_ID = extensionIdFromPublicKey(developerSpki);
const publisherKey = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publisherSpki = publisherKey.publicKey.export({ format: "der", type: "spki" }) as Buffer;

function signedPayload(signedHeader: Buffer, archive: Buffer) {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(signedHeader.length, 0);
    return Buffer.concat([Buffer.from("CRX3 SignedData\x00", "binary"), length, signedHeader, archive]);
}

/** CRX3 как у магазина: подпись разработчика (RSA) и магазина (ECDSA). */
function makeCrx(archive: Buffer, options: { crxIdKey?: Buffer; tamper?: boolean } = {}): Buffer {
    const idHash = crypto.createHash("sha256").update(options.crxIdKey || developerSpki).digest().subarray(0, 16);
    const signedHeader = protoBytes(1, idHash);
    const payload = signedPayload(signedHeader, archive);
    const rsaSig = crypto.sign("sha256", payload, developerKey.privateKey);
    const ecSig = crypto.sign("sha256", payload, publisherKey.privateKey);
    const header = Buffer.concat([
        protoBytes(2, Buffer.concat([protoBytes(1, developerSpki), protoBytes(2, rsaSig)])),
        protoBytes(3, Buffer.concat([protoBytes(1, publisherSpki), protoBytes(2, ecSig)])),
        protoBytes(10000, signedHeader),
    ]);
    const prefix = Buffer.alloc(12);
    prefix.write("Cr24", 0, "binary");
    prefix.writeUInt32LE(3, 4);
    prefix.writeUInt32LE(header.length, 8);
    const body = Buffer.from(archive);
    if (options.tamper) body[body.length - 1] ^= 1;
    return Buffer.concat([prefix, header, body]);
}

const extensionZip = (version = "1.0") =>
    makeZip({
        "manifest.json": JSON.stringify({ manifest_version: 3, name: "Store Helper", version }),
        "background.js": "console.log(1);",
        "_metadata/verified_contents.json": "[]",
        "_locales/en/messages.json": "{}",
    });

// --- Ссылки ---------------------------------------------------------------------------------

describe("ссылка на Chrome Web Store", () => {
    const id = "ddkjiahejlhfcafbddmgiahcphecmpfh";
    it.each([
        [`https://chromewebstore.google.com/detail/ublock-origin-lite/${id}`],
        [`https://chromewebstore.google.com/detail/ublock-origin-lite/${id}?hl=uk&utm_source=x`],
        [`https://chromewebstore.google.com/detail/${id}`],
        [`https://chrome.google.com/webstore/detail/ublock-origin-lite/${id}`],
        [`  ${id}  `],
    ])("принимается %s", (link) => {
        expect(parseWebStoreLink(link)).toBe(id);
        expect(webStoreLinkError(link.trim())).toBeNull();
    });
    it.each([
        [""],
        ["https://example.com/detail/x/" + id],
        [`https://chromewebstore.google.com.evil.test/detail/x/${id}`],
        [`https://chromewebstore.google.com/search/${id}`],
        [`https://chromewebstore.google.com/detail/x/${id.toUpperCase()}`],
        [`https://chromewebstore.google.com/detail/x/${id.slice(1)}`],
        [`file:///detail/x/${id}`],
        ["zzkjiahejlhfcafbddmgiahcphecmpfh"],
    ])("отклоняется %s", (link) => {
        expect(parseWebStoreLink(link)).toBeNull();
        expect(webStoreLinkError(link.trim())).not.toBeNull();
    });
    it("не строка — null", () => {
        expect(parseWebStoreLink(undefined)).toBeNull();
        expect(parseWebStoreLink({ id } as any)).toBeNull();
    });
    it("адрес скачивания: id и версия Chrome; мусор вместо версии не попадает в URL", () => {
        expect(webStoreDownloadUrl(id, "128.0.6613.36")).toBe(
            `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=128.0.6613.36&acceptformat=crx2,crx3&x=id%3D${id}%26uc`
        );
        expect(webStoreDownloadUrl(id, "1&x=evil")).toContain("prodversion=130.0.0.0&");
    });
});

// --- CRX3 -----------------------------------------------------------------------------------

describe("разбор CRX3", () => {
    it("подписанный архив — ok, отдаёт ZIP и ключ разработчика", () => {
        const zip = extensionZip();
        const result = parseCrx(makeCrx(zip), EXT_ID);
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.archive.equals(zip)).toBe(true);
            expect(result.publicKey.equals(developerSpki)).toBe(true);
        }
    });
    it("архив изменён после подписи — badSignature", () => {
        expect(parseCrx(makeCrx(extensionZip(), { tamper: true }), EXT_ID)).toEqual({ ok: false, problem: "badSignature" });
    });
    it("запрашивали другой ID — wrongId", () => {
        expect(parseCrx(makeCrx(extensionZip()), "a".repeat(32))).toEqual({ ok: false, problem: "wrongId" });
    });
    it("crx_id в подписанных данных не от ключа разработчика — wrongId", () => {
        const crx = makeCrx(extensionZip(), { crxIdKey: publisherSpki });
        expect(parseCrx(crx, EXT_ID)).toEqual({ ok: false, problem: "wrongId" });
    });
    it("не CRX, CRX2, обрезанный заголовок", () => {
        expect(parseCrx(Buffer.from("PK\x03\x04 not a crx"), EXT_ID)).toEqual({ ok: false, problem: "notCrx" });
        const crx2 = makeCrx(extensionZip());
        crx2.writeUInt32LE(2, 4);
        expect(parseCrx(crx2, EXT_ID)).toEqual({ ok: false, problem: "crxVersion" });
        const truncated = makeCrx(extensionZip());
        truncated.writeUInt32LE(0xffffff, 8);
        expect(parseCrx(truncated, EXT_ID)).toEqual({ ok: false, problem: "badHeader" });
    });
});

// --- Установка ------------------------------------------------------------------------------

const tempDirs: string[] = [];
function tempDir() {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sda-webstore-")));
    tempDirs.push(dir);
    return dir;
}
afterAll(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function deps(root: string, download: WebStoreInstallDeps["download"]): WebStoreInstallDeps {
    return { root, chromeVersion: "130.0.0.0", download, extract: extractZipBuffer, extractTimeoutMs: 30_000 };
}
const link = `https://chromewebstore.google.com/detail/store-helper/${EXT_ID}`;

describe("установка из магазина", () => {
    it("распаковывает в root/<id>: без _metadata, с key в manifest.json, папка проходит проверку", async () => {
        const root = path.join(tempDir(), WEBSTORE_DIR_NAME);
        const download = jest.fn(async () => makeCrx(extensionZip()));
        const installed = await installWebStoreExtension(link, deps(root, download));
        expect(download).toHaveBeenCalledWith(webStoreDownloadUrl(EXT_ID, "130.0.0.0"));
        expect(installed).toEqual({ id: EXT_ID, dir: path.join(fs.realpathSync.native(root), EXT_ID) });
        expect(fs.existsSync(path.join(installed.dir, "_metadata"))).toBe(false);
        expect(fs.existsSync(path.join(installed.dir, "_locales", "en", "messages.json"))).toBe(true);
        const manifest = JSON.parse(fs.readFileSync(path.join(installed.dir, "manifest.json"), "utf8"));
        expect(manifest.key).toBe(developerSpki.toString("base64"));
        expect(inspectExtensionDir(installed.dir)).toEqual({ ok: true, name: "Store Helper", version: "1.0" });
        // Временных папок не осталось.
        expect(fs.readdirSync(root)).toEqual([EXT_ID]);
    });

    it("повторная установка заменяет версию в той же папке", async () => {
        const root = path.join(tempDir(), WEBSTORE_DIR_NAME);
        await installWebStoreExtension(link, deps(root, async () => makeCrx(extensionZip("1.0"))));
        const second = await installWebStoreExtension(link, deps(root, async () => makeCrx(extensionZip("2.0"))));
        expect(inspectExtensionDir(second.dir)).toMatchObject({ ok: true, version: "2.0" });
        expect(fs.readdirSync(root)).toEqual([EXT_ID]);
    });

    it("подменённый архив не распаковывается", async () => {
        const root = path.join(tempDir(), WEBSTORE_DIR_NAME);
        await expect(installWebStoreExtension(link, deps(root, async () => makeCrx(extensionZip(), { tamper: true }))))
            .rejects.toThrow("The extension signature does not match");
        expect(fs.existsSync(path.join(root, EXT_ID))).toBe(false);
    });

    it("плохая ссылка — без скачивания; 404 — понятный текст", async () => {
        const root = path.join(tempDir(), WEBSTORE_DIR_NAME);
        const download = jest.fn();
        await expect(installWebStoreExtension("https://example.com/", deps(root, download)))
            .rejects.toThrow("This is not a Chrome Web Store extension link.");
        expect(download).not.toHaveBeenCalled();
        const notFound = async () => {
            throw Object.assign(new Error("responded with 404"), { status: 404 });
        };
        await expect(installWebStoreExtension(link, deps(root, notFound))).rejects.toThrow(`Chrome Web Store has no extension ${EXT_ID}`);
        const noBuild = async () => {
            throw Object.assign(new Error("responded with 204"), { status: 204 });
        };
        await expect(installWebStoreExtension(link, deps(root, noBuild)))
            .rejects.toThrow(`Chrome Web Store did not give extension ${EXT_ID} for Chrome 130.0.0.0`);
        const offline = async () => {
            throw new Error("getaddrinfo ENOTFOUND");
        };
        await expect(installWebStoreExtension(link, deps(root, offline)))
            .rejects.toThrow("Could not download the extension from Chrome Web Store: getaddrinfo ENOTFOUND");
    });

    it("архив без manifest.json — ошибка, папки нет", async () => {
        const root = path.join(tempDir(), WEBSTORE_DIR_NAME);
        const crx = makeCrx(makeZip({ "readme.txt": "hi" }));
        await expect(installWebStoreExtension(link, deps(root, async () => crx))).rejects.toThrow("could not be unpacked");
        expect(fs.readdirSync(root)).toEqual([]);
    });
});

// --- IPC ------------------------------------------------------------------------------------

function makeEvent() {
    return { reply: jest.fn(), sender: {} } as any;
}
const replies = (event: any, channel: string) => event.reply.mock.calls.filter((call: any[]) => call[0] === channel).map((call: any[]) => call[1]);

describe("IPC установки из магазина", () => {
    let userData: string;
    let root: string;
    beforeEach(() => {
        userData = tempDir();
        root = path.join(userData, WEBSTORE_DIR_NAME);
        (app.getPath as jest.Mock).mockReturnValue(userData);
        BrowserSettingsStorage.Save({ startLinks: [DEFAULT_START_LINK], extensions: [], restoreTabs: false });
    });

    it("добавляет установленную папку в список и отвечает: состояние и конец установки", async () => {
        const event = makeEvent();
        await browserInstallExtensionListener(event, link, deps(root, async () => makeCrx(extensionZip())));
        const dir = path.join(root, EXT_ID);
        expect(BrowserSettingsStorage.Get().extensions).toEqual([{ path: dir, enabled: true }]);
        expect(replies(event, BrowserChannels.BROWSER_SETTINGS_ERROR)).toEqual([]);
        expect(replies(event, BrowserChannels.BROWSER_SETTINGS_GET)[0].extensions[0]).toMatchObject({ name: "Store Helper", status: "ok" });
        expect(replies(event, BrowserChannels.BROWSER_INSTALL_EXTENSION)).toEqual([{ ok: true }]);
    });

    it("вид страницы: у расширения из магазина — ссылка на него, у папки с диска её нет", async () => {
        await browserInstallExtensionListener(makeEvent(), link, deps(root, async () => makeCrx(extensionZip())));
        const storeDir = path.join(root, EXT_ID);
        // Папка, названная как ID, но лежащая не в browser_extensions, — не из магазина.
        const ownDir = path.join(tempDir(), EXT_ID);
        fs.mkdirSync(ownDir);
        fs.writeFileSync(path.join(ownDir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Own", version: "1" }));
        const extensions = [{ path: storeDir, enabled: true }, { path: ownDir, enabled: true }];
        BrowserSettingsStorage.Save({ startLinks: [DEFAULT_START_LINK], extensions, restoreTabs: false });
        const event = makeEvent();
        browserSettingsGetListener(event);
        const [store, own] = replies(event, BrowserChannels.BROWSER_SETTINGS_GET)[0].extensions;
        expect(store).toMatchObject({ path: storeDir, storeUrl: `https://chromewebstore.google.com/detail/${EXT_ID}` });
        expect(own.path).toBe(ownDir);
        expect(own).not.toHaveProperty("storeUrl");
        expect(BrowserSettingsStorage.Get().extensions).toEqual(extensions);
    });

    it("выключение автообновления убирает скачанную версию, которая ждала закрытия браузеров", async () => {
        await browserInstallExtensionListener(makeEvent(), link, deps(root, async () => makeCrx(extensionZip("1.0"))));
        await browserInstallExtensionListener(makeEvent(), link, { ...deps(root, async () => makeCrx(extensionZip("2.0"))), inUse: () => true });
        expect(fs.readdirSync(root).sort()).toEqual([`.ready-${EXT_ID}`, EXT_ID]);
        const event = makeEvent();
        browserSettingsSaveListener(event, { ...BrowserSettingsStorage.Get(), autoUpdateExtensions: false });
        expect(fs.readdirSync(root)).toEqual([EXT_ID]);
        const view = replies(event, BrowserChannels.BROWSER_SETTINGS_GET)[0];
        expect(view.autoUpdateExtensions).toBe(false);
        expect(view.extensions[0]).toMatchObject({ version: "1.0" });
        expect(view.extensions[0]).not.toHaveProperty("update");
    });

    it("обновление: запись остаётся на месте и с прежним вкл/выкл", async () => {
        await browserInstallExtensionListener(makeEvent(), link, deps(root, async () => makeCrx(extensionZip("1.0"))));
        const dir = path.join(root, EXT_ID);
        BrowserSettingsStorage.Save({ startLinks: [DEFAULT_START_LINK], extensions: [{ path: dir, enabled: false }], restoreTabs: false });
        const event = makeEvent();
        await browserInstallExtensionListener(event, link, deps(root, async () => makeCrx(extensionZip("2.0"))));
        expect(BrowserSettingsStorage.Get().extensions).toEqual([{ path: dir, enabled: false }]);
        expect(replies(event, BrowserChannels.BROWSER_SETTINGS_GET)[0].extensions[0]).toMatchObject({ version: "2.0" });
    });

    it("ошибка — в блок расширений, список не меняется, конец установки приходит", async () => {
        const event = makeEvent();
        await browserInstallExtensionListener(event, "not a link", deps(root, jest.fn()));
        expect(replies(event, BrowserChannels.BROWSER_SETTINGS_ERROR)).toEqual([
            { section: "extensions", message: "This is not a Chrome Web Store extension link." },
        ]);
        expect(BrowserSettingsStorage.Get().extensions).toEqual([]);
        expect(replies(event, BrowserChannels.BROWSER_INSTALL_EXTENSION)).toEqual([{ ok: false }]);
    });

    it("вторая установка во время первой — отказ busy", async () => {
        let release: (value: Buffer) => void = () => undefined;
        const slow = () => new Promise<Buffer>((resolve) => (release = resolve));
        const first = browserInstallExtensionListener(makeEvent(), link, deps(root, slow));
        const event = makeEvent();
        await browserInstallExtensionListener(event, link, deps(root, jest.fn()));
        expect(replies(event, BrowserChannels.BROWSER_SETTINGS_ERROR)[0].message).toContain("Another extension is being installed");
        release(makeCrx(extensionZip()));
        await first;
    });

    it("убранное из списка расширение из магазина удаляется с диска, выбранная в диалоге папка — нет", async () => {
        await browserInstallExtensionListener(makeEvent(), link, deps(root, async () => makeCrx(extensionZip())));
        const storeDir = path.join(root, EXT_ID);
        const ownDir = tempDir();
        fs.writeFileSync(path.join(ownDir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Own", version: "1" }));
        BrowserSettingsStorage.Save({
            startLinks: [DEFAULT_START_LINK],
            extensions: [{ path: storeDir, enabled: true }, { path: ownDir, enabled: true }],
            restoreTabs: false,
        });
        browserSettingsSaveListener(makeEvent(), { startLinks: [DEFAULT_START_LINK], extensions: [], restoreTabs: false });
        expect(BrowserSettingsStorage.Get().extensions).toEqual([]);
        expect(fs.existsSync(storeDir)).toBe(false);
        expect(fs.existsSync(path.join(ownDir, "manifest.json"))).toBe(true);
    });
});
