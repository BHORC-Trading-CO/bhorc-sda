import { promises as fs } from "fs";
import path from "path";
import type { UpdateView } from "../../interfaces/UpdateView";
import { download, findRelease } from "./github";
import { applyRelease } from "./install";
import { InvalidUpdate, readKey, Release, Target } from "./release";

const INTERVAL = 6 * 60 * 60 * 1000;

interface Options {
    version: string;
    automatic: boolean | null;
    save: (enabled: boolean) => void;
    target: Target | null;
    key: string;
    exe: string;
    temp: string;
    publish: (view: UpdateView) => void;
    restart: (target: Target) => Promise<void>;
    quit: () => void;
}

function remove(dir: string) {
    return fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

export class UpdateController {
    view: UpdateView;
    private timer?: ReturnType<typeof setInterval>;
    private active?: AbortController;
    private staged?: { dir: string; release: Release };
    private exiting = false;

    constructor(private options: Options) {
        const { version, automatic, target, key } = options;
        this.view = { version, automatic, state: target ? "idle" : "unsupported" };
        if (target) {
            try { readKey(key); } catch { this.view.state = "unconfigured"; }
        }
    }

    private get enabled() {
        return !this.exiting && !["unconfigured", "unsupported", "installing"].includes(this.view.state);
    }

    private emit(state: UpdateView["state"], data: Partial<UpdateView> = {}) {
        const { version, automatic } = this.view;
        this.view = { version, automatic, state, ...data };
        this.options.publish(this.view);
    }

    start() {
        if (!this.enabled || !this.view.automatic || this.timer) return;
        this.timer = setInterval(() => void this.check(), INTERVAL);
        void this.check();
    }

    setAutomatic(value: unknown) {
        if (!this.enabled || typeof value !== "boolean" || value === this.view.automatic) return;
        try {
            this.options.save(value);
        } catch {
            // An opt-out stops the network immediately even if its preference
            // could not be persisted. Keep the saved switch value so it can be retried.
            this.cancel();
            this.emit("saveFailed");
            return;
        }
        this.view = { ...this.view, automatic: value };
        if (!value) {
            this.cancel();
            this.emit("idle");
        } else {
            this.options.publish(this.view);
            this.start();
        }
    }

    private cancel() {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        this.active?.abort();
        this.active = undefined;
        if (this.staged) void remove(this.staged.dir);
        this.staged = undefined;
    }

    // Manual checks are explicit, one-off requests even with the schedule off.
    async check() {
        const { key, target, temp, version } = this.options;
        if (!this.enabled || this.active || this.staged || !target) return;
        const job = new AbortController();
        this.active = job;
        let dir: string | undefined;
        this.emit("checking");
        try {
            const release = await findRelease(version, key, target, job.signal);
            if (job.signal.aborted) return;
            if (!release) return this.emit("current");
            dir = await fs.mkdtemp(path.join(temp, "bhorc-sda-update-"));
            if (job.signal.aborted) return;
            const next = release.version;
            this.emit("downloading", { next, percent: 0 });
            await download(release, path.join(dir, release.file), job.signal, percent => {
                if (!job.signal.aborted) this.emit("downloading", { next, percent });
            });
            if (job.signal.aborted) return;
            this.staged = { dir, release };
            dir = undefined;
            this.emit("ready", { next, notes: release.notes });
        } catch (error) {
            if (!job.signal.aborted) this.emit(error instanceof InvalidUpdate ? "invalid" : "failed");
        } finally {
            if (this.active === job) this.active = undefined;
            if (dir) await remove(dir);
        }
    }

    defer(value: unknown) {
        if (!this.staged || typeof value !== "boolean" || !this.enabled) return;
        this.emit(value ? "deferred" : "ready", { next: this.view.next, notes: this.view.notes });
    }

    // Closing to the tray never reaches before-quit. An ordinary quit without an
    // explicit "install on quit" choice must leave the installation alone.
    beforeQuit(event: { preventDefault(): void }) {
        if (this.exiting) return;
        if (this.view.state === "installing" || this.view.state === "deferred") {
            event.preventDefault();
            if (this.view.state === "deferred") void this.install(false);
            return;
        }
        this.exiting = true;
        this.cancel();
    }

    async install(restart = true) {
        const { target, exe } = this.options;
        if (!this.staged || !target || !this.enabled) return;
        const { dir, release } = this.staged;
        this.staged = undefined;
        this.emit("installing", { next: release.version });
        try {
            await applyRelease(target, dir, release, exe);
            if (restart) await this.options.restart(target);
        } catch (error) {
            this.emit(error instanceof InvalidUpdate ? "invalid" : "installFailed");
            if (restart) return;
        } finally {
            await remove(dir);
        }
        this.exiting = true;
        this.cancel();
        this.options.quit();
    }
}
