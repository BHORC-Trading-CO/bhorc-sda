import { app, BrowserWindow } from "electron";
import UpdateChannels from "../../../interfaces/IpcChannels/UpdateChannels";
import type { UpdateView } from "../../../interfaces/UpdateView";
import createStore from "../../newStorage/createStore";
import { UpdateController } from "../../Updates/controller";
import { installTarget, relaunch } from "../../Updates/install";
import { onTrusted } from "../trustedIpc";

declare const SDA_UPDATE_PUBLIC_KEY: string;
const store = createStore();
const SETTING = "automaticUpdateChecks";

export default function updateListeners(main: () => BrowserWindow | null, publish: (view: UpdateView) => void) {
    const automatic = store.get(SETTING);
    const updates = new UpdateController({
        version: app.getVersion(),
        automatic: typeof automatic === "boolean" ? automatic : null,
        save: enabled => store.set(SETTING, enabled),
        key: typeof SDA_UPDATE_PUBLIC_KEY === "string" ? SDA_UPDATE_PUBLIC_KEY : "",
        target: installTarget(app.isPackaged, process.platform, process.arch, process.execPath),
        exe: process.execPath,
        temp: app.getPath("temp"),
        publish,
        restart: target => relaunch(target, process.execPath, options => app.relaunch(options)),
        quit: () => app.quit(),
    });

    // No path, URL, command, key or release data ever comes from the renderer.
    const listen = (channel: UpdateChannels, action: (value: unknown) => void) => {
        onTrusted(channel, (event, value) => {
            const win = main();
            if (win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) {
                action(value);
            }
        });
    };
    listen(UpdateChannels.VIEW, () => publish(updates.view));
    listen(UpdateChannels.AUTOMATIC, value => updates.setAutomatic(value));
    listen(UpdateChannels.CHECK, () => void updates.check());
    listen(UpdateChannels.INSTALL, () => void updates.install());
    listen(UpdateChannels.DEFER, value => updates.defer(value));
    app.on("before-quit", event => updates.beforeQuit(event));
    updates.start();
}
