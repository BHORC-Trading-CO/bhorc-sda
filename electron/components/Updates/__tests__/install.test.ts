import fs from "fs";
import path from "path";
import os from "os";
import { createHash } from "crypto";
import { execFile, spawn } from "child_process";
import { applyRelease, installTarget, relaunch } from "../install";
import { InvalidUpdate } from "../release";

jest.mock("child_process", () => ({
    execFile: jest.fn((_command, _args, _options, callback) => callback(null, "")),
    spawn: jest.fn(() => {
        const { EventEmitter } = require("events");
        const child = Object.assign(new EventEmitter(), { unref: jest.fn() });
        process.nextTick(() => child.emit("spawn"));
        return child;
    }),
}));

const home = "C:\\User Space\\ElectronStarter";
const exe = home + "\\app-1.2.0\\trademanager.exe";
const macExe = "/Applications/BHORC SDA.app/Contents/MacOS/bhorc-sda";
const release = {
    version: "2.0.0", notes: "", file: "ElectronStarter-2.0.0-full.nupkg",
    size: 3, sha256: createHash("sha256").update("abc").digest("hex"),
};
let dir: string;
beforeEach(async () => {
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "sda update "));
    const exists = fs.existsSync;
    jest.spyOn(fs, "existsSync").mockImplementation(p => p === home + "\\Update.exe" || exists(p));
});
afterEach(async () => {
    jest.restoreAllMocks();
    await fs.promises.rm(dir, { recursive: true, force: true });
});

it("limits installs to packaged Windows Squirrel x64 and non-translocated macOS arm64", () => {
    expect(installTarget(true, "win32", "x64", exe)).toBe("windows-x64");
    expect(installTarget(true, "win32", "x64", "C:\\portable\\trademanager.exe")).toBeNull();
    expect(installTarget(true, "darwin", "arm64", macExe)).toBe("macos-arm64");
    expect(installTarget(true, "darwin", "arm64", "/private/AppTranslocation/XYZ" + macExe)).toBeNull();
    expect(installTarget(true, "darwin", "x64", macExe)).toBeNull();
    expect(installTarget(false, "darwin", "arm64", macExe)).toBeNull();
    expect(installTarget(true, "linux", "x64", "/home/user/sda")).toBeNull();
});

it("Windows uses only the verified local full package, then starts the latest executable after exit", async () => {
    await fs.promises.writeFile(path.join(dir, release.file), "abc");
    await applyRelease("windows-x64", dir, release, exe);
    expect(await fs.promises.readFile(path.join(dir, "RELEASES"), "utf8"))
        .toBe("A9993E364706816ABA3E25717850C26C9CD0D89D ElectronStarter-2.0.0-full.nupkg 3\n");
    expect(execFile).toHaveBeenCalledWith(home + "\\Update.exe", ["--update", dir], expect.any(Object), expect.any(Function));
    const restart = jest.fn();
    await relaunch("windows-x64", exe, restart);
    expect(restart).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledWith(home + "\\Update.exe", ["--processStartAndWait", "trademanager.exe"], expect.objectContaining({ detached: true }));
});

it("a changed file never reaches either OS installer", async () => {
    await fs.promises.writeFile(path.join(dir, release.file), "def");
    for (const target of ["windows-x64", "macos-arm64"] as const) {
        await expect(applyRelease(target, dir, release, exe)).rejects.toThrow(InvalidUpdate);
    }
    expect(execFile).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
});
