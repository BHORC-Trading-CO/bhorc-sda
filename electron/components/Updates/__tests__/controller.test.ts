import { generateKeyPairSync } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { UpdateController } from "../controller";
import { download, findRelease } from "../github";
import { applyRelease } from "../install";
import { InvalidUpdate } from "../release";

jest.mock("../github", () => ({ download: jest.fn(), findRelease: jest.fn() }));
jest.mock("../install", () => ({ applyRelease: jest.fn() }));

const find = findRelease as jest.Mock;
const fetchFile = download as jest.Mock;
const apply = applyRelease as jest.Mock;
const key = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
const release = { version: "2.0.0", notes: "changes", file: "test.zip" };
let temp: string;
beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "sda-updates-"));
    find.mockReset().mockResolvedValue(release);
    fetchFile.mockReset().mockResolvedValue(undefined);
    apply.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
    jest.useRealTimers();
    await fs.rm(temp, { recursive: true, force: true });
});

function setup(overrides: Record<string, unknown> = {}) {
    const options = {
        key, temp, target: "macos-arm64" as const, version: "1.0.0", automatic: null, exe: "app",
        save: jest.fn(), publish: jest.fn(), quit: jest.fn(), restart: jest.fn(), ...overrides,
    };
    return { updates: new UpdateController(options), ...options };
}

it.each([null, false])("automatic = %p makes no startup or scheduled request, manual checking works", async automatic => {
    jest.useFakeTimers();
    const { updates } = setup({ automatic });
    updates.start();
    jest.advanceTimersByTime(36 * 3600000);
    expect(find).not.toHaveBeenCalled();
    find.mockResolvedValue(null);
    await updates.check();
    expect(updates.view.state).toBe("current");
    expect(find).toHaveBeenCalledTimes(1);
});

it.each([{ target: null }, { key: "" }, { key: "bogus" }])("unavailable installation %p cannot check or install", async overrides => {
    const { updates, save } = setup({ ...overrides, automatic: true });
    updates.start();
    updates.setAutomatic(false);
    await updates.check();
    await updates.install();
    expect(save).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
});

it("checks once on enable and every six hours, stopping on opt-out", async () => {
    jest.useFakeTimers();
    find.mockResolvedValue(null);
    const { updates, save } = setup();
    updates.setAutomatic("true");
    updates.setAutomatic(true);
    updates.start();
    await Promise.resolve();
    jest.advanceTimersByTime(6 * 3600000);
    await Promise.resolve();
    expect(find).toHaveBeenCalledTimes(2);
    updates.setAutomatic(false);
    jest.advanceTimersByTime(12 * 3600000);
    expect(find).toHaveBeenCalledTimes(2);
    expect(save.mock.calls).toEqual([[true], [false]]);
});

it("a failed preference write cannot opt in", () => {
    const { updates } = setup({ save: () => { throw Error("disk"); } });
    updates.setAutomatic(true);
    expect(updates.view).toMatchObject({ automatic: null, state: "saveFailed" });
    expect(find).not.toHaveBeenCalled();
});

it("an opt-out cancels requests even if the preference cannot be written", () => {
    jest.useFakeTimers();
    const { updates } = setup({ automatic: true, save: () => { throw Error("disk"); } });
    updates.start();
    updates.setAutomatic(false);
    expect(find.mock.calls[0][3].aborted).toBe(true);
    jest.advanceTimersByTime(36 * 3600000);
    expect(find).toHaveBeenCalledTimes(1);
    expect(updates.view.state).toBe("saveFailed");
});

it("disabling while checking aborts work and ignores a late result", async () => {
    const { updates } = setup({ automatic: true });
    const check = updates.check();
    const signal = find.mock.calls[0][3];
    updates.setAutomatic(false);
    await check;
    expect(signal.aborted).toBe(true);
    expect(fetchFile).not.toHaveBeenCalled();
    expect(updates.view.state).toBe("idle");
});

it("coalesces repeated clicks, publishes progress, installs only after a click and restarts once", async () => {
    const { updates, publish, quit, restart } = setup();
    fetchFile.mockImplementation(async (_release, _file, _signal, progress) => progress(47));
    await Promise.all([updates.check(), updates.check()]);
    await updates.check();
    expect(find).toHaveBeenCalledTimes(1);
    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ state: "downloading", percent: 47 }));
    expect(updates.view).toMatchObject({ state: "ready", next: "2.0.0", notes: "changes" });
    expect(apply).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    await Promise.all([updates.install(), updates.install()]);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(temp)).toEqual([]);
});

it("without explicit deferral even a verified download cannot install on quit", async () => {
    const { updates } = setup();
    await updates.check();
    updates.defer(true);
    updates.defer(false);
    const event = { preventDefault: jest.fn() };
    updates.beforeQuit(event);
    await updates.install();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
});

it("deferred install holds quit until finished and does not reopen", async () => {
    const { updates, quit, restart } = setup();
    await updates.check();
    updates.defer(true);
    expect(apply).not.toHaveBeenCalled();
    const event = { preventDefault: jest.fn() };
    const done = new Promise(resolve => quit.mockImplementation(() => resolve(true)));
    updates.beforeQuit(event);
    updates.beforeQuit(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    await done;
    updates.beforeQuit(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(restart).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
});

it.each([new InvalidUpdate(), new Error("offline")])("a failed download leaves no partial file or installable state", async error => {
    const { updates, quit } = setup();
    fetchFile.mockImplementation(async (_, file) => { await fs.writeFile(file, "bad"); throw error; });
    await updates.check();
    expect(updates.view.state).toBe(error instanceof InvalidUpdate ? "invalid" : "failed");
    expect(await fs.readdir(temp)).toEqual([]);
    await updates.install();
    expect(apply).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
});

it("a last-minute verification failure keeps the app running and permits a retry", async () => {
    const { updates, quit, restart } = setup();
    await updates.check();
    apply.mockRejectedValueOnce(new InvalidUpdate());
    await updates.install();
    expect(updates.view.state).toBe("invalid");
    expect(restart).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    await updates.check();
    expect(updates.view.state).toBe("ready");
});
