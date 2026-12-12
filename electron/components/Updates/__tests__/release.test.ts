import { generateKeyPairSync, createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { Readable, Writable } from "stream";
import { allowedUrl, verifyFile, verifyStream } from "../github";
import { InvalidUpdate, newerVersion, signedRelease } from "../release";
const { signUpdate, publicKey, verificationKey } = require("../../../../scripts/signUpdate");

const { privateKey } = generateKeyPairSync("ed25519");
const key = publicKey(privateKey);
const latest = { tag_name: "v1.10.0", draft: false, prerelease: false };
const version = "1.10.0";
const mac = "BHORC-SDA-v1.10.0-macos-arm64.zip";
const windows = "ElectronStarter-1.10.0-full.nupkg";
let dir: string;
let envelope: any;

beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "sda-sign-"));
    await fs.writeFile(path.join(dir, mac), "zip");
    await fs.writeFile(path.join(dir, windows), "nupkg");
    await fs.writeFile(path.join(dir, "BHORC-SDA-v1.10.0-windows-x64-Setup.exe"), "setup");
    await fs.writeFile(path.join(dir, "RELEASES"), "feed");
    await signUpdate(dir, version, "Notes", privateKey, key);
    envelope = JSON.parse(await fs.readFile(path.join(dir, "sda-update.json"), "utf8"));
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

it("checks the pinned public key and includes all four release assets in the manifest", () => {
    expect(verificationKey()).not.toBe(key);
    expect(Object.keys(JSON.parse(envelope.payload).files).sort()).toEqual(
        [mac, windows, "BHORC-SDA-v1.10.0-windows-x64-Setup.exe", "RELEASES"].sort());
});

it("compares numeric versions and ignores drafts, prereleases, downgrades and the current version", () => {
    expect(newerVersion("1.9.9", latest)).toBe(version);
    expect(newerVersion(version, latest)).toBeNull();
    expect(newerVersion("2.0.0", latest)).toBeNull();
    expect(newerVersion("1.0.0", { ...latest, draft: true })).toBeNull();
    expect(newerVersion("1.0.0", { ...latest, prerelease: true })).toBeNull();
    expect(() => newerVersion("1.0.0", { tag_name: "v2.0.0" })).toThrow(InvalidUpdate);
});
it.each(["1.10.0", "v2.0.0-beta", "v2.00.1", "v2.0.1/other", "v2.0", "v1.0.0\n"])("rejects malformed tag %p", tag_name => {
    expect(() => newerVersion("1.0.0", { ...latest, tag_name })).toThrow(InvalidUpdate);
});

it.each([["windows-x64", windows], ["macos-arm64", mac]] as const)("reads the actual signing tool output for %s", async (target, file) => {
    const release = signedRelease(envelope, key, version, target);
    expect(release).toMatchObject({ version, file, notes: "Notes" });
    const data = await fs.readFile(path.join(dir, file));
    expect(release.sha256).toBe(createHash("sha256").update(data).digest("hex"));
    await expect(verifyFile(path.join(dir, file), release)).resolves.toBe(createHash("sha1").update(data).digest("hex").toUpperCase());
});

it("rejects the wrong key, substitution, missing signature and replay under a different tag", async () => {
    const other = publicKey(generateKeyPairSync("ed25519").privateKey);
    await expect(signUpdate(dir, version, "test", privateKey, other)).rejects.toThrow("does not match");
    expect(() => signedRelease(envelope, other, version, "windows-x64")).toThrow(InvalidUpdate);
    expect(() => signedRelease(envelope, key, "2.1.0", "windows-x64")).toThrow(InvalidUpdate);
    expect(() => signedRelease({ payload: envelope.payload }, key, version, "windows-x64")).toThrow(InvalidUpdate);
    expect(() => signedRelease({ ...envelope, payload: envelope.payload.replace("Notes", "Fake") }, key, version, "windows-x64")).toThrow(InvalidUpdate);
});

it.each(["zi", "bad", "zipx"])("rejects incomplete, modified or oversized content %s", async content => {
    const release = signedRelease(envelope, key, version, "macos-arm64");
    const sink = new Writable({ write(_part, _encoding, done) { done(); } });
    await expect(verifyStream(Readable.from([Buffer.from(content)]), release, sink)).rejects.toThrow(InvalidUpdate);
});
it("checks again after a deferred install", async () => {
    const release = signedRelease(envelope, key, version, "macos-arm64");
    const file = path.join(dir, mac);
    await fs.writeFile(file, "bad");
    await expect(verifyFile(file, release)).rejects.toThrow(InvalidUpdate);
});
it("limits asset redirects to GitHub over HTTPS", () => {
    expect(allowedUrl(new URL("https://release-assets.githubusercontent.com/file"))).toBe(true);
    for (const url of ["https://github.com.evil.example", "https://github.com:4433", "http://github.com", "https://user@github.com", "file:///tmp/x", "https://127.0.0.1"]) {
        expect(allowedUrl(new URL(url))).toBe(false);
    }
});
