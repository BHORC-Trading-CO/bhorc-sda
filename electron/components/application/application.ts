import updateListeners from "./listenersRouters/updateListenersRouter";
import UpdateChannels from "../../interfaces/IpcChannels/UpdateChannels";
import Manager from "../Manager/Manager";
import WindowsManager from "./WindowsManager/WindowsManager";
import listeners from "./listenersRouters/listenersRouters";
import { app, App, dialog } from "electron";
import createStore, { getCreatedStorePaths, restrictSecretFiles } from "../newStorage/createStore";
import ensureSingleInstance from "./singleInstance";
import { areDataPathsPinned, LEGACY_DATA_DIR_NAME } from "../../dataDir";
import WindowsChannels from "../../interfaces/IpcChannels/WindowsChannels";
import { testCrypto } from "../newStorage/cryptoUserData";
import { getAppEntries } from "./appEntries";
import { installNavigationGuard, isAppUrl } from "./navigationGuard";
import { onceTrusted } from "./trustedIpc";
import { initLanguage, localeToLanguage } from "../language/languageManager";
import { setMainLanguage, t } from "../../i18n";
import languageListeners from "./listenersRouters/languageListenersRouter";
import type AccountImages from "../Images/accountImages";
import backgroundMode from "../AppSettings/backgroundMode";
import giftAutoAccept from "../SteamAccount/giftAutoAccept";
import { startBrowserExtensions } from "../Browser/Listeners/browserSettingsListeners";
import { squirrelMaintenanceEvent } from "../AppSettings/squirrelEvents";

class Application {
  object: App;
  windowsManager: WindowsManager;
  secretKey: string | null;
  images: AccountImages | null = null;

  constructor() {
    this.object = app;
    installNavigationGuard(getAppEntries());
    this.windowsManager = new WindowsManager();

    this.object.on('window-all-closed', () => {
      if (process.platform !== 'darwin') {
        // before-quit may be waiting for an explicitly deferred update.
        app.quit();
      }
    })
  }

  firstStage(cb: () => void) {
    // Служебные запуски Squirrel сразу завершаются, без окон и фоновых задач.
    // При удалении убираем автозапуск до проверки второго экземпляра.
    const maintenance = squirrelMaintenanceEvent(process.platform, process.argv);
    if (maintenance) {
      if (maintenance === "uninstall") backgroundMode.removeLoginItemForUninstall();
      app.quit();
      return;
    }
    // Второй запуск поднимает и окно, спрятанное в трей (SDA-35); запуск с --hidden — нет.
    const isPrimary = ensureSingleInstance(app, (_event, argv) => backgroundMode.onSecondLaunch(argv));
    if (!isPrimary) return;
    backgroundMode.install(process.argv, () => this.openMainWindow());
    app.on("ready", async () => {
      if (!areDataPathsPinned(app.getPath("userData"), getCreatedStorePaths())) {
        // Хранилище открыто не там, поэтому язык из него не читаем и не сохраняем — только язык системы.
        setMainLanguage(localeToLanguage(app.getLocale()));
        dialog.showErrorBox("BHORC SDA", t("startup.dataDirNotPinned", { dir: LEGACY_DATA_DIR_NAME, paths: getCreatedStorePaths().join(", ") || app.getPath("userData") }));
        app.quit();
        return;
      }
      restrictSecretFiles(createStore());
      // До создания окон: первая отрисовка запрашивает язык синхронно.
      initLanguage(app.getLocale(), (channel, payload) => this.windowsManager.broadcast(channel, payload));
      // Обработчики языка — до окна и до Manager.Load(): preload ждёт ответа sendSync,
      // и если загрузка данных упадёт, окно не должно зависнуть без ответа.
      languageListeners();
      // После языка: подписи меню трея. Без значка в трее окно показывается всегда.
      const { startHidden } = backgroundMode.prepareStartup(process.argv);
      this.openMainWindow(!startHidden);
      //this.decrypt(cb);
      this.secondStage(cb);
    });
  }

  /** Главное окно: при старте и заново, если его закрыли, а приложение осталось в Dock (SDA-64). */
  openMainWindow(show = true) {
    this.windowsManager.createMain(show);
    backgroundMode.attachMainWindow(this.windowsManager.mainWindow!);
  }

  decrypt(cb: () => void) {
    const store = createStore();
    const secretKey = store.get("secretKey", null);

    if (secretKey) {
      this.windowsManager.mainWindow?.webContents.send(WindowsChannels.GET_SECRET_KEY);
      onceTrusted(WindowsChannels.GET_SECRET_KEY, (event, key) => {
        if (testCrypto(key)) {
          this.secretKey = key;
          this.secondStage(cb);
        } else {
          this.decrypt(cb);
        }
      });
    } else {
      this.secondStage(cb);
    }
  }

  secondStage(cb: () => void) {
    Manager.Load();
    listeners();
    updateListeners(() => this.windowsManager.mainWindow, view => this.sendToMain(UpdateChannels.VIEW, view));
    // SDA-48: если настройка включена, фоновый обход подарочных обменов начинается с запуском
    giftAutoAccept.sync();
    startBrowserExtensions();
    cb();
  }

  sendToMain(channel: string, content: any) {
    const win = this.windowsManager.mainWindow;
    // Сюда уходят аккаунты с maFile и прокси с паролями — только странице приложения.
    if (!win || win.isDestroyed() || !isAppUrl(win.webContents.getURL(), getAppEntries())) return;
    win.webContents.send(channel, content);
  }
}

export default new Application();
