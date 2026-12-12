import { ipcMain, app } from "electron";
import updateListeners from "../../application/listenersRouters/updateListenersRouter";
import UpdateChannels from "../../../interfaces/IpcChannels/UpdateChannels";
import { UpdateController } from "../controller";

const entry = "http://localhost:3000/main_window";
afterEach(() => {
    ipcMain.removeAllListeners();
    app.removeAllListeners();
    delete (global as any).MAIN_WINDOW_WEBPACK_ENTRY;
    jest.restoreAllMocks();
});

it("only the top frame of the real main window can request an install, with no arguments", () => {
    (global as any).MAIN_WINDOW_WEBPACK_ENTRY = entry;
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const install = jest.spyOn(UpdateController.prototype, "install").mockResolvedValue(undefined);
    const frame = { url: entry };
    const sender = { mainFrame: frame };
    const main = { webContents: sender, isDestroyed: () => false };
    updateListeners(() => main as any, jest.fn());
    ipcMain.emit(UpdateChannels.INSTALL, { sender: {}, senderFrame: frame });
    ipcMain.emit(UpdateChannels.INSTALL, { sender, senderFrame: { url: entry } });
    frame.url = "https://example.org";
    ipcMain.emit(UpdateChannels.INSTALL, { sender, senderFrame: frame });
    expect(install).not.toHaveBeenCalled();
    frame.url = entry;
    ipcMain.emit(UpdateChannels.INSTALL, { sender, senderFrame: frame }, "untrusted file");
    expect(install.mock.calls).toEqual([[]]);
});
