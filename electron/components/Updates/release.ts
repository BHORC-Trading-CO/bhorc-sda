import { createPublicKey, verify } from "crypto";

export type Target = "windows-x64" | "macos-arm64";
export interface Release {
    version: string;
    notes: string;
    file: string;
    size: number;
    sha256: string;
}

export class InvalidUpdate extends Error {}

function stable(value: unknown): value is string {
    return typeof value === "string" && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value);
}

/** Only an actual published, stable, newer release. Never follow URLs supplied in the API response. */
export function newerVersion(current: string, latest: any): string | null {
    if (latest?.draft === true || latest?.prerelease === true) return null;
    if (latest?.draft !== false || latest.prerelease !== false) throw new InvalidUpdate();
    const tag = latest.tag_name;
    if (typeof tag !== "string" || !tag.startsWith("v") || !stable(tag.slice(1)) || !stable(current)) {
        throw new InvalidUpdate();
    }
    const version = tag.slice(1);
    const from = current.split(".").map(Number);
    const to = version.split(".").map(Number);
    const i = to.findIndex((part, index) => part !== from[index]);
    return i !== -1 && to[i] > from[i] ? version : null;
}

export function readKey(base64: string) {
    const key = createPublicKey({ format: "der", type: "spki", key: Buffer.from(base64, "base64") });
    if (key.asymmetricKeyType !== "ed25519") throw new InvalidUpdate();
    return key;
}

// The public key is part of the installed binary. The channel, version, file names,
// SHA-256 digests, sizes and plain-text notes are all covered by the same signature.
export function signedRelease(envelope: any, key: string, version: string, target: Target): Release {
    try {
        const { payload, signature } = envelope;
        if (typeof payload !== "string" || typeof signature !== "string" ||
            !verify(null, Buffer.from(payload), readKey(key), Buffer.from(signature, "base64"))) throw new InvalidUpdate();
        const manifest = JSON.parse(payload);
        if (manifest.channel !== "bhorc-sda/stable/1" || !stable(version) || manifest.version !== version ||
            typeof manifest.notes !== "string" || manifest.notes.length > 32768) throw new InvalidUpdate();
        const file = target === "windows-x64" ? `ElectronStarter-${version}-full.nupkg` : `BHORC-SDA-v${version}-macos-arm64.zip`;
        const { size, sha256 } = manifest.files[file];
        if (!Number.isSafeInteger(size) || size <= 0 || size > 1024 ** 3 ||
            typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) throw new InvalidUpdate();
        return { version, notes: manifest.notes, file, size, sha256 };
    } catch {
        throw new InvalidUpdate();
    }
}
