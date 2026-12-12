import https from "https";
import type { IncomingMessage } from "http";
import { createHash } from "crypto";
import { createReadStream, createWriteStream } from "fs";
import { pipeline, Readable, Transform, Writable } from "stream";
import { promisify } from "util";
import { InvalidUpdate, newerVersion, Release, signedRelease, Target } from "./release";

const pipe = promisify(pipeline);
const REPO = "BHORC-Trading-CO/bhorc-sda";
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const HOSTS = ["api.github.com", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"];

function asset(version: string, file: string) {
    return `https://github.com/${REPO}/releases/download/v${version}/${file}`;
}

export function allowedUrl(url: URL) {
    return url.protocol === "https:" && !url.port && !url.username && !url.password && HOSTS.includes(url.hostname);
}

// Node HTTPS only, independent of Electron and Steam sessions. The same deadline
// covers DNS, redirects and the complete body, even if a peer trickles bytes.
async function request<T>(start: string, signal: AbortSignal, timeout: number,
                          consume: (response: IncomingMessage) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal.aborted) throw new Error("Cancelled");
    signal.addEventListener("abort", abort);
    const timer = setTimeout(abort, timeout);
    try {
        let url = new URL(start);
        for (let hop = 0; hop <= 4; hop++) {
            if (!allowedUrl(url)) throw new InvalidUpdate();
            const response = await new Promise<IncomingMessage>((resolve, reject) => {
                const options = {
                    signal: controller.signal,
                    headers: { "User-Agent": "BHORC-SDA", "Accept-Encoding": "identity" },
                };
                const req = https.get(url, options, resolve);
                req.on("error", reject);
                req.setTimeout(30000, abort);
            });
            if (response.statusCode === 200) return await consume(response);
            response.destroy();
            if (![301, 302, 303, 307, 308].includes(response.statusCode || 0) || !response.headers.location) {
                throw new Error("Release unavailable");
            }
            url = new URL(response.headers.location, url);
        }
        throw new InvalidUpdate();
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
    }
}

async function json(url: string, signal: AbortSignal) {
    return request(url, signal, 30000, async response => {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
            size += chunk.length;
            if (size > 256 * 1024) throw new InvalidUpdate();
            chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    });
}

export async function findRelease(version: string, key: string, target: Target, signal: AbortSignal) {
    const next = newerVersion(version, await json(API, signal));
    if (!next) return null;
    return signedRelease(await json(asset(next, "sda-update.json"), signal), key, next, target);
}

// Stream large installers to disk. Repeat verification from disk on install, since
// "install on quit" can be hours or days after the download.
export async function verifyStream(source: Readable, release: Release, destination: Writable, progress?: (n: number) => void) {
    const sha256 = createHash("sha256");
    const sha1 = createHash("sha1"); // Squirrel RELEASES format only
    let size = 0;
    let last = -1;
    const meter = new Transform({
        transform(chunk, _, done) {
            size += chunk.length;
            if (size > release.size) return done(new InvalidUpdate());
            sha256.update(chunk);
            sha1.update(chunk);
            const percent = Math.floor(size * 100 / release.size);
            if (percent !== last) progress?.(last = percent);
            done(null, chunk);
        },
    });
    await pipe(source, meter, destination);
    if (size !== release.size || sha256.digest("hex") !== release.sha256) throw new InvalidUpdate();
    return sha1.digest("hex").toUpperCase();
}

export function verifyFile(file: string, release: Release) {
    return verifyStream(createReadStream(file), release, new Writable({ write(_chunk, _encoding, done) { done(); } }));
}

export async function download(release: Release, file: string, signal: AbortSignal, progress: (n: number) => void) {
    await request(asset(release.version, release.file), signal, 45 * 60 * 1000, response =>
        verifyStream(response, release, createWriteStream(file, { flags: "wx", mode: 0o600 }), progress));
}
