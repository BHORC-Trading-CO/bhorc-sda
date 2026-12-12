import { execFile, spawn } from "child_process";
import { constants, promises as fs } from "fs";
import path from "path";
import { promisify } from "util";
import { squirrelUpdateExe } from "../AppSettings/loginItem";
import { verifyFile } from "./github";
import { InvalidUpdate, Release, Target } from "./release";

const run = promisify(execFile);

export function installTarget(packaged: boolean, platform: NodeJS.Platform, arch: string, exe: string): Target | null {
    if (!packaged) return null;
    if (platform === "win32" && arch === "x64" && squirrelUpdateExe(exe) &&
        path.win32.basename(exe).toLowerCase() === "trademanager.exe") return "windows-x64";
    if (platform === "darwin" && arch === "arm64" && !exe.includes("/AppTranslocation/") &&
        exe.endsWith(".app/Contents/MacOS/bhorc-sda")) return "macos-arm64";
    return null;
}

async function applyMac(file: string, release: Release, exe: string) {
    const current = path.resolve(exe, "../../..");
    const dir = await fs.mkdtemp(path.join(path.dirname(current), ".bhorc-sda-"));
    const next = path.join(dir, "BHORC SDA.app");
    try {
        await run("/usr/bin/ditto", ["-x", "-k", file, dir], { timeout: 180000 });
        const info = path.join(next, "Contents/Info.plist");
        const read = async (field: string) =>
            (await run("/usr/libexec/PlistBuddy", ["-c", "Print :" + field, info])).stdout.trim();
        if (!(await fs.lstat(next)).isDirectory() || await read("CFBundleIdentifier") !== "co.bhorc.sda" ||
            await read("CFBundleShortVersionString") !== release.version || await read("CFBundleExecutable") !== "bhorc-sda") {
            throw new InvalidUpdate();
        }
        await fs.access(path.join(next, "Contents/MacOS/bhorc-sda"), constants.X_OK);
        const helper = "Contents/Resources/app/swap-app";
        await fs.access(path.join(next, helper), constants.X_OK);
        // Only invoke the helper from the currently installed app. No elevated
        // permissions or changes to quarantine settings. A failed swap leaves it intact.
        await run(path.join(current, helper), [current, next]);
    } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
}

export async function applyRelease(target: Target, dir: string, release: Release, exe: string) {
    const file = path.join(dir, release.file);
    const sha1 = await verifyFile(file, release);
    if (target === "macos-arm64") return applyMac(file, release, exe);
    const updater = squirrelUpdateExe(exe);
    if (!updater) throw new InvalidUpdate();
    // Squirrel accepts a local directory. Never let it fetch another package
    // or parse a feed from the network after our signature and digest checks.
    await fs.writeFile(path.join(dir, "RELEASES"), `${sha1} ${release.file} ${release.size}\n`, { flag: "wx" });
    await run(updater, ["--update", dir], { windowsHide: true, timeout: 300000 });
}

export async function relaunch(target: Target, exe: string, restart: (options: { execPath: string; args: string[] }) => void) {
    if (target === "macos-arm64") return restart({ execPath: exe, args: [] });
    const updater = squirrelUpdateExe(exe);
    if (!updater) throw new Error("Missing Squirrel");
    // Match Electron's Squirrel.Windows relaunch. Update.exe starts the latest
    // installed version after our process and single-instance lock are gone.
    await new Promise<void>((resolve, reject) => {
        const child = spawn(updater, ["--processStartAndWait", path.win32.basename(exe)], {
            detached: true, stdio: "ignore", windowsHide: true,
        });
        child.once("error", reject);
        child.once("spawn", () => { child.unref(); resolve(); });
    });
}
