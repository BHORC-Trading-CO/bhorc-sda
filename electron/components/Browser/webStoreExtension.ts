import crypto from "crypto";
import fs from "fs";
import path from "path";
import { pipeline } from "stream";
import { t } from "../../i18n";
import { httpsGet } from "../SteamAccount/Chrome/resolveBrowserPath";
import { canonicalExtensionDir, inspectExtensionDir, MAX_MANIFEST_BYTES } from "./browserSettings";

// SDA-29: расширение из Chrome Web Store по ссылке. Main сам скачивает CRX с сервера обновлений
// Google, проверяет подпись, распаковывает в userData/browser_extensions/<id> и добавляет эту
// папку в список. Так ссылка проверяется сразу, а страница Browser получает имя, версию и иконку.
// Браузеры аккаунтов грузят его из этой папки без вопросов о разрешениях (см. storeExtensionSync).

/** ID расширения: 32 буквы a–p (первые 16 байт SHA-256 открытого ключа, по 4 бита на букву). */
export const EXTENSION_ID = /^[a-p]{32}$/;
/** Больше не качаем: обычный CRX — единицы мегабайт, самые большие — десятки. */
export const MAX_CRX_BYTES = 256 * 1024 * 1024;
export const EXTRACT_TIMEOUT_MS = 2 * 60_000;
/** Защита от zip-бомбы: столько файлов и байт после распаковки не бывает у настоящих расширений. */
export const MAX_ZIP_ENTRIES = 20_000;
export const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;
/** Папка скачанных расширений внутри userData. */
export const WEBSTORE_DIR_NAME = "browser_extensions";

const STORE_HOSTS = new Set(["chromewebstore.google.com", "chrome.google.com"]);

/**
 * ID из ссылки на страницу расширения или сам ID. Принимаются:
 * https://chromewebstore.google.com/detail/<slug>/<id>, …/detail/<id>,
 * старый https://chrome.google.com/webstore/detail/<slug>/<id> и голый ID. Остальное — null.
 */
export function parseWebStoreLink(input: unknown): string | null {
    if (typeof input !== "string") return null;
    const value = input.trim();
    if (value.length === 0 || value.length > 2048) return null;
    if (EXTENSION_ID.test(value)) return value;
    if (!/^https?:\/\//i.test(value)) return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!STORE_HOSTS.has(url.hostname.toLowerCase())) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const detail = url.hostname.toLowerCase() === "chrome.google.com"
        ? (parts[0] === "webstore" && parts[1] === "detail" ? 2 : -1)
        : (parts[0] === "detail" ? 1 : -1);
    if (detail < 0) return null;
    const rest = parts.slice(detail);
    // <slug>/<id> или просто <id>; ID всегда последний сегмент страницы расширения.
    if (rest.length < 1 || rest.length > 2) return null;
    const id = rest[rest.length - 1];
    return EXTENSION_ID.test(id) ? id : null;
}

/** Страница расширения в магазине: по ID без названия в адресе магазин сам переходит на полный. */
export function webStorePageUrl(id: string): string {
    return `https://chromewebstore.google.com/detail/${id}`;
}

/** Адрес CRX на сервере обновлений; prodversion — версия Chrome, под которую подбирается сборка. */
export function webStoreDownloadUrl(id: string, chromeVersion: string): string {
    const version = /^\d+(\.\d+){0,3}$/.test(chromeVersion) ? chromeVersion : "130.0.0.0";
    return "https://clients2.google.com/service/update2/crx?response=redirect"
        + `&prodversion=${version}&acceptformat=crx2,crx3&x=id%3D${id}%26uc`;
}

/** ID расширения по открытому ключу (SubjectPublicKeyInfo DER), как его считает Chrome. */
export function extensionIdFromPublicKey(publicKey: Buffer): string {
    return idFromRawHash(crypto.createHash("sha256").update(publicKey).digest().subarray(0, 16));
}

/** 16 байт → 32 буквы a–p, по букве на 4 бита. */
function idFromRawHash(hash: Buffer): string {
    let id = "";
    for (const byte of hash) id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 0x0f));
    return id;
}

// --- CRX3 -----------------------------------------------------------------------------------
// Формат (components/crx_file/crx3.proto в Chromium):
//   "Cr24" | uint32 LE версия = 3 | uint32 LE длина заголовка | CrxFileHeader | ZIP
//   CrxFileHeader { repeated AsymmetricKeyProof sha256_with_rsa = 2;
//                   repeated AsymmetricKeyProof sha256_with_ecdsa = 3;
//                   bytes signed_header_data = 10000; }
//   AsymmetricKeyProof { bytes public_key = 1; bytes signature = 2; }
//   SignedData { bytes crx_id = 1; }
// Подписывается "CRX3 SignedData\0" | uint32 LE длина signed_header_data | signed_header_data | ZIP.

export type CrxProblem = "notCrx" | "crxVersion" | "badHeader" | "wrongId" | "badSignature";
export type CrxParse =
    | { ok: true; archive: Buffer; publicKey: Buffer }
    | { ok: false; problem: CrxProblem };

type ProtoField = { field: number; bytes: Buffer };

function readVarint(data: Buffer, offset: number): { value: number; next: number } | null {
    let value = 0;
    let multiplier = 1;
    for (let i = 0; i < 8 && offset + i < data.length; i++) {
        const byte = data[offset + i];
        value += (byte & 0x7f) * multiplier;
        if ((byte & 0x80) === 0) return { value, next: offset + i + 1 };
        multiplier *= 128;
    }
    return null;
}

/** Поля protobuf верхнего уровня с типом length-delimited; остальные типы пропускаются. null — разметка битая. */
function readProtoFields(data: Buffer): ProtoField[] | null {
    const fields: ProtoField[] = [];
    let offset = 0;
    while (offset < data.length) {
        const tag = readVarint(data, offset);
        if (!tag) return null;
        offset = tag.next;
        const field = Math.floor(tag.value / 8);
        const wireType = tag.value % 8;
        if (wireType === 0) {
            const skip = readVarint(data, offset);
            if (!skip) return null;
            offset = skip.next;
        } else if (wireType === 1) {
            offset += 8;
        } else if (wireType === 5) {
            offset += 4;
        } else if (wireType === 2) {
            const length = readVarint(data, offset);
            if (!length || length.next + length.value > data.length) return null;
            fields.push({ field, bytes: data.subarray(length.next, length.next + length.value) });
            offset = length.next + length.value;
        } else {
            return null;
        }
        if (offset > data.length) return null;
    }
    return fields;
}

const SIGNATURE_CONTEXT = Buffer.from("CRX3 SignedData\x00", "binary");

/**
 * Разбор CRX3 с проверкой подписей. Как и Chrome, требуем: crx_id в подписанных данных совпадает
 * с ID, который запрашивали, среди ключей есть ключ этого ID, и все подписи сходятся. Так в папку
 * не попадёт ни подменённый по дороге архив, ни чужое расширение.
 */
export function parseCrx(data: Buffer, expectedId: string): CrxParse {
    if (data.length < 12 || data.toString("binary", 0, 4) !== "Cr24") return { ok: false, problem: "notCrx" };
    if (data.readUInt32LE(4) !== 3) return { ok: false, problem: "crxVersion" };
    const headerSize = data.readUInt32LE(8);
    if (12 + headerSize > data.length) return { ok: false, problem: "badHeader" };
    const header = data.subarray(12, 12 + headerSize);
    const archive = data.subarray(12 + headerSize);
    const fields = readProtoFields(header);
    if (!fields) return { ok: false, problem: "badHeader" };

    const signedHeader = fields.find((field) => field.field === 10000);
    if (!signedHeader) return { ok: false, problem: "badHeader" };
    const signedFields = readProtoFields(signedHeader.bytes);
    const crxId = signedFields && signedFields.find((field) => field.field === 1);
    if (!crxId || crxId.bytes.length !== 16) return { ok: false, problem: "badHeader" };
    const signedId = idFromRawHash(crxId.bytes);
    if (signedId !== expectedId) return { ok: false, problem: "wrongId" };

    // Поле 2 — RSA, поле 3 — ECDSA: ключ в DER сам говорит Node, какой это алгоритм.
    const proofs: { publicKey: Buffer; signature: Buffer }[] = [];
    for (const field of fields) {
        if (field.field !== 2 && field.field !== 3) continue;
        const proof = readProtoFields(field.bytes);
        const publicKey = proof && proof.find((item) => item.field === 1);
        const signature = proof && proof.find((item) => item.field === 2);
        if (!publicKey || !signature) return { ok: false, problem: "badHeader" };
        proofs.push({ publicKey: publicKey.bytes, signature: signature.bytes });
    }
    const developer = proofs.find((proof) => extensionIdFromPublicKey(proof.publicKey) === expectedId);
    if (!developer) return { ok: false, problem: "wrongId" };

    const length = Buffer.alloc(4);
    length.writeUInt32LE(signedHeader.bytes.length, 0);
    for (const proof of proofs) {
        let valid = false;
        try {
            const key = crypto.createPublicKey({ key: proof.publicKey, format: "der", type: "spki" });
            const verify = crypto.createVerify("sha256");
            verify.update(SIGNATURE_CONTEXT);
            verify.update(length);
            verify.update(signedHeader.bytes);
            verify.update(archive);
            valid = verify.verify(key, proof.signature);
        } catch {
            valid = false;
        }
        if (!valid) return { ok: false, problem: "badSignature" };
    }
    return { ok: true, archive, publicKey: developer.publicKey };
}

// --- Скачивание ------------------------------------------------------------------------------

/** Ошибка установки с уже переведённым текстом для страницы. */
export class WebStoreInstallError extends Error {}

/** Тело ответа в память, не больше MAX_CRX_BYTES. Редиректы и таймауты — общие со скачиванием Chromium. */
export function downloadToBuffer(url: string, maxBytes: number = MAX_CRX_BYTES): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        httpsGet(
            url,
            (res) => {
                const declared = Number(res.headers && res.headers["content-length"]);
                if (Number.isFinite(declared) && declared > maxBytes) {
                    res.destroy();
                    return reject(new WebStoreInstallError(t("errors.browser.webStore.tooLarge", { mb: Math.round(maxBytes / 1048576) })));
                }
                const chunks: Buffer[] = [];
                let size = 0;
                res.on("data", (chunk: Buffer) => {
                    size += chunk.length;
                    if (size > maxBytes) {
                        res.destroy();
                        return reject(new WebStoreInstallError(t("errors.browser.webStore.tooLarge", { mb: Math.round(maxBytes / 1048576) })));
                    }
                    chunks.push(chunk);
                });
                res.on("end", () => {
                    if (Number.isFinite(declared) && declared > 0 && size !== declared) {
                        return reject(new Error(t("errors.chromium.sizeMismatch", { got: size, expected: declared })));
                    }
                    resolve(Buffer.concat(chunks));
                });
                res.on("error", reject);
                res.on("aborted", () => reject(new Error("aborted")));
            },
            reject
        );
    });
}

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/**
 * Распаковка ZIP из памяти. Не extract-zip: его 1.x на больших архивах зависает (yauzl.open через
 * fd-slicer на новых Node не дочитывает запись), а архив и так уже в памяти. yauzl сам отклоняет
 * абсолютные пути, «..» и обратные слэши; дополнительно: путь не выходит из destDir, ссылок нет,
 * число записей и общий размер ограничены.
 */
export function extractZipBuffer(archive: Buffer, destDir: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const yauzl = require("yauzl");
        yauzl.fromBuffer(archive, { lazyEntries: true, validateEntrySizes: true }, (openErr: Error | null, zip: any) => {
            if (openErr) return reject(openErr);
            let finished = false;
            const fail = (err: Error) => {
                if (finished) return;
                finished = true;
                try {
                    zip.close();
                } catch {}
                reject(err);
            };
            if (zip.entryCount > MAX_ZIP_ENTRIES) return fail(new Error(`too many entries: ${zip.entryCount}`));
            const root = path.resolve(destDir);
            let total = 0;
            fs.mkdirSync(root, { recursive: true });
            zip.on("error", fail);
            zip.on("end", () => {
                if (finished) return;
                finished = true;
                resolve();
            });
            zip.on("entry", (entry: any) => {
                if (finished) return;
                const target = path.resolve(root, entry.fileName);
                if (target !== root && !target.startsWith(root + path.sep)) return fail(new Error(`entry outside: ${entry.fileName}`));
                const mode = (entry.externalFileAttributes >>> 16) & S_IFMT;
                if (mode === S_IFLNK) return fail(new Error(`symlink entry: ${entry.fileName}`));
                if (entry.fileName.endsWith("/")) {
                    fs.mkdirSync(target, { recursive: true });
                    return zip.readEntry();
                }
                total += entry.uncompressedSize;
                if (total > MAX_UNPACKED_BYTES) return fail(new Error("unpacked size limit"));
                fs.mkdirSync(path.dirname(target), { recursive: true });
                zip.openReadStream(entry, (streamErr: Error | null, stream: any) => {
                    if (streamErr) return fail(streamErr);
                    const out = fs.createWriteStream(target, { flags: "wx" });
                    pipeline(stream, out, (err) => (err ? fail(err) : zip.readEntry()));
                });
            });
            zip.readEntry();
        });
    });
}

export interface WebStoreInstallDeps {
    /** userData/browser_extensions: здесь живут скачанные расширения, по папке на ID. */
    root: string;
    chromeVersion: string;
    download: (url: string) => Promise<Buffer>;
    extract: (archive: Buffer, destDir: string) => Promise<void>;
    extractTimeoutMs: number;
    /** Работает ли браузер аккаунта: тогда новая версия ждёт его закрытия. */
    inUse?: () => boolean;
}

const PARTIAL_PREFIX = ".partial-";
const OLD_PREFIX = ".old-";
/** Скачанная версия, которая ждёт, пока закроются браузеры. */
const READY_PREFIX = ".ready-";

function removeQuietly(target: string) {
    try {
        fs.rmSync(target, { recursive: true, force: true });
    } catch (err) {
        console.log(`Не удалось удалить ${target}: ${err}`);
    }
}

/** Остатки прерванных установок и старые версии, которые не удалось убрать сразу (папку держал браузер). */
function cleanupLeftovers(root: string) {
    let entries: string[];
    try {
        entries = fs.readdirSync(root);
    } catch {
        return;
    }
    for (const entry of entries) {
        if (entry.startsWith(PARTIAL_PREFIX) || entry.startsWith(OLD_PREFIX)) removeQuietly(path.join(root, entry));
    }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: () => string): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new WebStoreInstallError(message())), ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (err) => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

/**
 * В распакованной папке: убрать _metadata (Chrome не грузит распакованное расширение с папкой,
 * имя которой начинается с «_», кроме _locales) и вписать в manifest.json ключ из CRX — тогда
 * у распакованного расширения тот же ID, что в магазине, и его данные в профиле не теряются
 * при обновлении.
 */
function prepareUnpacked(dir: string, publicKey: Buffer) {
    removeQuietly(path.join(dir, "_metadata"));
    const manifestPath = path.join(dir, "manifest.json");
    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(manifestPath);
    } catch {
        throw new WebStoreInstallError(t("errors.browser.webStore.badArchive"));
    }
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) throw new WebStoreInstallError(t("errors.browser.webStore.badArchive"));
    let manifest: any;
    try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8").replace(/^﻿/, ""));
    } catch {
        throw new WebStoreInstallError(t("errors.browser.webStore.badArchive"));
    }
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new WebStoreInstallError(t("errors.browser.webStore.badArchive"));
    manifest.key = publicKey.toString("base64");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

export function readyExtensionDir(root: string, id: string): string {
    return path.join(canonicalExtensionDir(root) || root, READY_PREFIX + id);
}

/** manifest.json папки, которую распаковал main; null — не читается. */
export function readExtensionManifest(dir: string): any | null {
    if (!inspectExtensionDir(dir).ok) return null;
    try {
        return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8").replace(/^\uFEFF/, ""));
    } catch {
        return null;
    }
}

export function moveToReady(root: string, id: string, unpacked: string) {
    const ready = readyExtensionDir(root, id);
    fs.rmSync(ready, { recursive: true, force: true });
    fs.renameSync(unpacked, ready);
    removeQuietly(path.join(root, `.hold-${id}.json`));
}

/**
 * Поставить скачанные версии на место установленных. Вызывать, только когда браузеры аккаунтов не
 * работают. Папку ещё держит чужой процесс (Windows) — версия остаётся ждать следующего раза.
 */
export function applyReadyExtensions(root: string) {
    let entries: string[];
    try {
        entries = fs.readdirSync(root);
    } catch {
        return;
    }
    for (const entry of entries) {
        const id = entry.slice(READY_PREFIX.length);
        if (!entry.startsWith(READY_PREFIX) || !EXTENSION_ID.test(id)) continue;
        const ready = path.join(root, entry);
        const target = path.join(root, id);
        // Расширение убрали со страницы, пока версия ждала.
        if (!fs.existsSync(target)) {
            removeQuietly(ready);
            continue;
        }
        const old = path.join(root, `${OLD_PREFIX}${id}-${Date.now()}`);
        try {
            fs.renameSync(target, old);
        } catch (err) {
            console.log(`Новая версия расширения ${id} ждёт: папка занята (${err})`);
            continue;
        }
        try {
            fs.renameSync(ready, target);
        } catch (err) {
            console.log(`Новая версия расширения ${id} не встала на место: ${err}`);
            fs.renameSync(old, target);
            continue;
        }
        removeQuietly(old);
    }
}

/**
 * Скачать расширение, проверить подпись и распаковать во временную папку внутри root. use получает
 * её канонический путь; всё, что он оттуда не забрал, удаляется. Ошибки — WebStoreInstallError с
 * переведённым текстом.
 */
export async function fetchUnpackedExtension<T>(id: string, deps: WebStoreInstallDeps, use: (unpacked: string) => Promise<T>): Promise<T> {
    let data: Buffer;
    try {
        data = await deps.download(webStoreDownloadUrl(id, deps.chromeVersion));
    } catch (err: any) {
        if (err instanceof WebStoreInstallError) throw err;
        if (err && err.status === 404) throw new WebStoreInstallError(t("errors.browser.webStore.notFound", { id }));
        // 204: расширение есть, но для этой версии Chrome сборки нет (minimum_chrome_version выше).
        if (err && err.status === 204) {
            throw new WebStoreInstallError(t("errors.browser.webStore.notAvailable", { id, version: deps.chromeVersion }));
        }
        throw new WebStoreInstallError(t("errors.browser.webStore.download", { reason: err instanceof Error ? err.message : String(err) }));
    }
    const crx = parseCrx(data, id);
    if (!crx.ok) throw new WebStoreInstallError(t(`errors.browser.webStore.crx.${crx.problem}`));

    fs.mkdirSync(deps.root, { recursive: true });
    cleanupLeftovers(deps.root);
    const work = fs.mkdtempSync(path.join(deps.root, `${PARTIAL_PREFIX}${id}-`));
    try {
        const unpacked = path.join(work, "unpacked");
        try {
            await withTimeout(deps.extract(crx.archive, unpacked), deps.extractTimeoutMs, () =>
                t("errors.browser.webStore.extractTimeout", { minutes: Math.round(deps.extractTimeoutMs / 60000) })
            );
        } catch (err) {
            if (err instanceof WebStoreInstallError) throw err;
            throw new WebStoreInstallError(t("errors.browser.webStore.badArchive"));
        }
        prepareUnpacked(unpacked, crx.publicKey);

        const canonical = canonicalExtensionDir(unpacked);
        if (canonical === null) throw new WebStoreInstallError(t("errors.browser.webStore.badArchive"));
        const info = inspectExtensionDir(canonical);
        if (!info.ok) throw new WebStoreInstallError(t(`errors.browser.extension.${info.problem}`, { folder: canonical }));
        return await use(canonical);
    } finally {
        removeQuietly(work);
    }
}

/**
 * Установить расширение по ссылке. Возвращает канонический путь папки root/<id>. Уже установленная
 * версия заменяется сразу, а если работает браузер аккаунта — когда браузеры закроются.
 */
export async function installWebStoreExtension(link: unknown, deps: WebStoreInstallDeps): Promise<{ id: string; dir: string }> {
    const id = parseWebStoreLink(link);
    if (!id) throw new WebStoreInstallError(t("errors.browser.webStore.invalidLink"));
    return fetchUnpackedExtension(id, deps, async (unpacked) => {
        const target = path.join(deps.root, id);
        if (fs.existsSync(target)) {
            moveToReady(deps.root, id, unpacked);
            if (!deps.inUse?.()) applyReadyExtensions(deps.root);
        } else fs.renameSync(unpacked, target);
        const canonical = canonicalExtensionDir(target);
        if (canonical === null) throw new WebStoreInstallError(t("errors.browser.webStore.badArchive"));
        return { id, dir: canonical };
    });
}

/** Папка, которую создала установка из магазина: прямо в root и названа ID. */
export function isManagedExtensionDir(dir: string, root: string): boolean {
    const canonicalRoot = canonicalExtensionDir(root);
    if (!canonicalRoot) return false;
    return path.dirname(dir) === canonicalRoot && EXTENSION_ID.test(path.basename(dir));
}

/** Убранные из списка расширения из магазина удаляем с диска; выбранные в диалоге папки не трогаем. */
export function removeManagedExtensionDirs(removed: readonly string[], root: string) {
    for (const dir of removed) {
        if (!isManagedExtensionDir(dir, root)) continue;
        const id = path.basename(dir);
        for (const item of [dir, readyExtensionDir(root, id), path.join(root, `.hold-${id}.json`)]) removeQuietly(item);
    }
}
