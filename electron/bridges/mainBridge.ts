import "../components/Functions/installConsoleRedaction";
import ProxySelection from "../interfaces/Proxy/ProxySelection";
import { contextBridge, IpcMainEvent, ipcRenderer, IpcRendererEvent, session } from 'electron';
import Field from '../interfaces/TableFields/Field';
import CompiledProxyInterface from '../interfaces/Proxy/CompiledProxyInterface';
import TableProxyInterface from '../interfaces/Proxy/TableProxyInterface';
import SteamAccountSetupInterface from '../interfaces/SteamAccount/SteamAccountSetupInterface';
import TableSteamAccountInterface from '../interfaces/SteamAccount/TableSteamAccountInterface';
import CompiledSteamAccountInterface from '../interfaces/SteamAccount/CompiledSteamAccountInterface';
import SmaFileInterface from '../interfaces/SteamAccount/SmaFileInterface';
import CreationStepType from '../interfaces/SteamAccount/CreationStepType';
import GuardSetupResultInterface from '../interfaces/SteamAccount/GuardSetupResultInterface';
import ProxySetupInterface from '../interfaces/Proxy/ProxySetupInterface';
import { ProxyBulkResult, ProxyEditReply, ProxyTestReply } from '../interfaces/Proxy/ProxyResults';
import ChangableSecondaryInterface from '../interfaces/SteamAccount/ChangableSecondaryInterface';
import SecondaryInterface from '../interfaces/SteamAccount/SecondaryInterface';
import SteamAccountChannels from '../interfaces/IpcChannels/SteamAccountChannels';
import ProxyChannels from '../interfaces/IpcChannels/ProxyChannels';
import GroupChannels from '../interfaces/IpcChannels/GroupChannels';
import CompiledGroupInterface from '../interfaces/Group/CompiledGroupInterface';
import TableOptions from '../interfaces/TableOptions/TableOptions';
import WindowsChannels from '../interfaces/IpcChannels/WindowsChannels';
import BrowserChannels from '../interfaces/IpcChannels/BrowserChannels';
import BrowserSettingsInterface, { BrowserCheckUpdatesResult, BrowserInstallResult, BrowserSettingsError, BrowserSettingsView } from '../interfaces/Browser/BrowserSettingsInterface';
import UpdateChannels from '../interfaces/IpcChannels/UpdateChannels';
import type { UpdateView } from '../interfaces/UpdateView';
import AppSettingsChannels from '../interfaces/IpcChannels/AppSettingsChannels';
import GiftOffersChannels from '../interfaces/IpcChannels/GiftOffersChannels';
import { GiftOffersError, GiftOffersPatch, GiftOffersView } from '../interfaces/GiftOffers/GiftOffersInterface';
import { AppSettingsError, AppSettingsPatch, AppSettingsView } from '../interfaces/AppSettings/AppSettingsInterface';
import { exposeLanguageApi } from './languageBridge';
import ImageChannels from '../interfaces/IpcChannels/ImageChannels';
import { requestImage } from './imageBridge';
import { ExportedFile } from '../interfaces/SteamAccount/ExportedFile';

const SteamTotp = require('steam-totp');

const setRequestHeaders = () => {
  if (!session) return;

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    console.log('*');
    callback({
      responseHeaders: Object.assign({
        ...details.responseHeaders,
        "Content-Security-Policy": ["default-src 'self' 'unsafe-inline' data:"]
      }, details.responseHeaders)
    });
  });
}

const steamAccounts = {
  getAvatar(accountId: string) {
    return requestImage(ImageChannels.GET_AVATAR, { accountId });
  },
  getBrowserStatus(id: string) {
    ipcRenderer.send(SteamAccountChannels.GET_BROWSER_STARTUS, id);
  },
  onGetBrowserStatus(listener: (event: IpcRendererEvent, data: { id: string, status: 'load' | 'working' | 'notworking' }) => void) {
    ipcRenderer.on(SteamAccountChannels.GET_BROWSER_STARTUS, listener);
  },
  onBrowserRouteChanged(listener: (event: IpcRendererEvent, message: string) => void) {
    ipcRenderer.on(SteamAccountChannels.BROWSER_ROUTE_CHANGED, listener);
  },
  startBrowser(id: string) {
    ipcRenderer.send(SteamAccountChannels.START_BROWSER, id);
  },
  stopBrowser(id: string) {
    ipcRenderer.send(SteamAccountChannels.STOP_BROWSER, id);
  },
  focusBrowser(id: string) {
    console.log(id);
    ipcRenderer.send(SteamAccountChannels.FOCUS_BROWSER, id);
  },
  openConfirmations(params: { id: string, steamAccountName: string }) {
    ipcRenderer.send(WindowsChannels.OPEN_CONFIRMATIONS_WINDOW, params);
  },
  refreshSession(id: string) {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_REFRESH_SESSION, id);
  },
  onRefreshSession(listener: (event: IpcRendererEvent, id: string) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_REFRESH_SESSION, listener);
  },
  onRefreshSessionError(listener: (event: IpcRendererEvent, data: { id: string, err: string, stale?: boolean }) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_REFRESH_SESSION_ERROR, listener);
  },
  creationProcess: (steamAccount: SteamAccountSetupInterface, links: ProxySelection) => {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_CREATE_PROCESS, { steamAccount: steamAccount, links })
  },
  onCreationProcessStep(listener: (event: IpcRendererEvent, step: CreationStepType) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_CREATE_PROCESS_STEP, listener);
  },
  onCreationProcessError(listener: (event: IpcRendererEvent, err: string) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_CREATE_PROCESS_ERROR, listener);
  },
  edit: (id: string, steamAccountParams: { [K in keyof TableSteamAccountInterface]?: TableSteamAccountInterface[K] }, links?: { proxyId: null | string }) => {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_EDIT, { id, steamAccountParams, links });
  },
  import: (accounts: { smaFile: SmaFileInterface, links: { proxyId: null | string, noProxy?: boolean } }[]) => {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_IMPORT, accounts);
  },
  /** Файл экспорта собирает main из живого аккаунта; ответ приходит этим же вызовом */
  exportFile: (id: string, kind: 'maFile' | 'smaFile'): Promise<ExportedFile> => {
    return ipcRenderer.invoke(SteamAccountChannels.STEAM_ACCOUNT_EXPORT, { id, kind });
  },
  delete: (id: string) => {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_DELETE, id);
  },
  get: () => {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_GET);
  },
  onGet: (listener: (event: IpcRendererEvent, steamAccounts: CompiledSteamAccountInterface[]) => void) => {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_GET, listener);
  },
  // requestId возвращается отметкой прямо перед новым списком (SDA-61)
  refresh: (requestId?: number) => {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_REFRESH_STORAGE, requestId);
  },
  onRefreshStorage(listener: (event: IpcRendererEvent, data: { requestId: number, err?: string }) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_REFRESH_STORAGE, listener);
  },
  getTableFields: () => {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_GET_TABLE_FIELDS);
  },
  onGetTableFields: (listener: (event: IpcRendererEvent, fields: Field[]) => void) => {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_GET_TABLE_FIELDS, listener);
  },
  saveTableFields(fields: Field[]) {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_SET_TABLE_FIELDS, fields);
  },
  getChangableSecondary(id: string, requestId?: number) {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_GET_CHANGABLE_SECONDARY, id, requestId);
  },
  onGetChangableSecondary(listener: (event: IpcRendererEvent, data: { changableSecondary: ChangableSecondaryInterface, id: string, requestId?: number }) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_GET_CHANGABLE_SECONDARY, listener);
  },
  onGetChangableSecondaryError(listener: (event: IpcRendererEvent, data: { err: string, id: string, stale?: boolean, requestId?: number }) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_GET_CHANGABLE_SECONDARY_ERROR, listener);
  },
  getSecondary(id: string, requestId?: number) {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_GET_SECONDARY, id, requestId);
  },
  onGetSecondary(listener: (event: IpcRendererEvent, data: { id: string, secondary: SecondaryInterface, requestId?: number }) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_GET_SECONDARY, listener);
  },
  onGetSecondaryError(listener: (event: IpcRendererEvent, data: { id: string, err: string, stale?: boolean, requestId?: number }) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_GET_SECONDARY_ERROR, listener);
  },
  onSessionState(listener: (event: IpcRendererEvent, data: { id: string, sessionError: string | null }) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_SESSION_STATE, listener);
  },
  sendFamilyPin: (pin: string) => {
    ipcRenderer.send('ENTER_FAMILY_PIN', pin);
  },
  abortCreation() {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_CREATE_PROCESS_ABORT);
  },
  getTableOptions() {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_GET_TABLE_OPTIONS);
  },
  onGetTableOptions(listener: (event: IpcRendererEvent, options: TableOptions) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_GET_TABLE_OPTIONS, listener);
  },
  setTableOptions(options: TableOptions) {
    ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_SAVE_TABLE_OPTIONS, options);
  },
  onEditProxy(listener: (event: IpcRendererEvent, data: { id: string, proxy: TableProxyInterface | null, proxyState: "none" | "ok" | "missing", proxyId: string | null }) => void) {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_EDIT_PROXY, listener);
  }
}


const proxies = {
  new: (proxy: ProxySetupInterface, links: { steamAccountIds: string[] }) => {
    ipcRenderer.send('NEW_PROXY', { proxy, links });
  },
  /** Массовое добавление прокси (bulk): строки разбирает main, итог приходит в onBulkResult */
  bulkNew: (text: string, requestId: string) => {
    ipcRenderer.send('NEW_PROXIES', { requestId, text });
  },
  onBulkResult: (listener: (event: IpcRendererEvent, result: ProxyBulkResult & { requestId: string }) => void) => {
    ipcRenderer.on(ProxyChannels.PROXY_BULK_RESULT, listener);
  },
  edit: (id: string, proxy: { [K in keyof TableProxyInterface]?: TableProxyInterface[K] }, links: { steamAccountIds: string[], originalSteamAccountIds?: string[] }, requestId?: string) => {
    ipcRenderer.send('EDIT_PROXY', { id, proxy, links, requestId });
  },
  /** Итог правки, отправленной с requestId (окно правки) */
  onEditResult: (listener: (event: IpcRendererEvent, result: ProxyEditReply) => void) => {
    ipcRenderer.on(ProxyChannels.PROXY_EDIT_RESULT, listener);
  },
  delete: (id: string) => {
    ipcRenderer.send('DELETE_PROXY', id);
  },
  /** Получение информации о всех прокси (запрос)  */
  get: () => {
    ipcRenderer.send('GET_PROXIES');
  },
  /** Получение информации о всех прокси (слушатель)  */
  onGet: (listener: (event: IpcRendererEvent, proxies: CompiledProxyInterface[]) => void) => {
    ipcRenderer.on('GET_PROXIES', listener);
  },
  refresh: () => {
    ipcRenderer.send('REFRESH_PROXIES');
  },
  /** Получение сохраненных полей для таблицы прокси (запрос) */
  getTableFields: () => {
    ipcRenderer.send('GET_PROXIES_TABLE_FIELDS');
  },
  /** Получение сохраненных полей для таблицы прокси (слушатель) */
  onGetTableFields: (listener: (event: IpcRendererEvent, fields: Field[]) => void) => {
    ipcRenderer.on('GET_PROXIES_TABLE_FIELDS', listener);
  },
  saveTableFields(fields: Field[]) {
    ipcRenderer.send('SAVE_PROXIES_TABLE_FIELDS', fields);
  },
  test(id: string, requestId: string) {
    ipcRenderer.send('TEST_PROXY', { requestId, id });
  },
  testByParams(proxy: ProxySetupInterface, requestId: string) {
    ipcRenderer.send('TEST_PROXY_BY_PARAMS', { requestId, proxy });
  },
  /** Итог проверки: один на каждый test / testByParams, со своим requestId */
  onTest(listener: (event: IpcRendererEvent, reply: ProxyTestReply) => void) {
    ipcRenderer.on('TEST_PROXY', listener);
  },
  getTableOptions() {
    ipcRenderer.send(ProxyChannels.PROXY_GET_TABLE_OPTIONS);
  },
  onGetTableOptions(listener: (event: IpcRendererEvent, options: TableOptions) => void) {
    ipcRenderer.on(ProxyChannels.PROXY_GET_TABLE_OPTIONS, listener);
  },
  setTableOptions(options: TableOptions) {
    ipcRenderer.send(ProxyChannels.PROXY_SET_TABLE_OPTIONS, options);
  }
}

const groups = {
  /** Получить все группы (запрос) */
  get: () => {
    ipcRenderer.send(GroupChannels.GET_GROUPS);
  },
  /** Получить все группы (слушатель) */
  onGet: (listener: (event: IpcRendererEvent, groups: CompiledGroupInterface[]) => void) => {
    ipcRenderer.on(GroupChannels.GET_GROUPS, listener);
  },
  /** Создать группу и (опционально) привязать к ней выбранные аккаунты */
  create: (name: string, steamAccountIds: string[] = []) => {
    ipcRenderer.send(GroupChannels.NEW_GROUP, { setup: { name }, steamAccountIds });
  },
  /** Привязать аккаунты к существующей группе (groupId=null — убрать из группы) */
  assign: (groupId: string | null, steamAccountIds: string[]) => {
    ipcRenderer.send(GroupChannels.ASSIGN_GROUP, { groupId, steamAccountIds });
  },
  /** Переименовать группу */
  rename: (id: string, name: string) => {
    ipcRenderer.send(GroupChannels.EDIT_GROUP, { id, name });
  },
  delete: (id: string) => {
    ipcRenderer.send(GroupChannels.DELETE_GROUP, id);
  }
}

/** Настройки браузера аккаунтов (страница Browser, SDA-6): общие для всех аккаунтов */
const browser = {
  /** Получить стартовые ссылки и расширения (запрос) */
  get: () => {
    ipcRenderer.send(BrowserChannels.BROWSER_SETTINGS_GET);
  },
  /** Получить стартовые ссылки и расширения (слушатель); приходит и после save/pickExtension */
  onGet: (listener: (event: IpcRendererEvent, settings: BrowserSettingsView) => void) => {
    ipcRenderer.on(BrowserChannels.BROWSER_SETTINGS_GET, listener);
  },
  /** Сохранить настройки; main проверяет ссылки и новые папки расширений заново */
  save: (settings: BrowserSettingsInterface) => {
    ipcRenderer.send(BrowserChannels.BROWSER_SETTINGS_SAVE, settings);
  },
  /** Выбрать папку распакованного расширения в нативном диалоге */
  pickExtension: () => {
    ipcRenderer.send(BrowserChannels.BROWSER_PICK_EXTENSION);
  },
  /** SDA-29: установить расширение по ссылке на Chrome Web Store; качает и проверяет main */
  installExtension: (link: string) => {
    ipcRenderer.send(BrowserChannels.BROWSER_INSTALL_EXTENSION, link);
  },
  /** Установка из Chrome Web Store закончилась (успешно или с ошибкой в onError) */
  onInstallDone: (listener: (event: IpcRendererEvent, result: BrowserInstallResult) => void) => {
    ipcRenderer.on(BrowserChannels.BROWSER_INSTALL_EXTENSION, listener);
  },
  /** Проверить сейчас обновления расширений из Chrome Web Store */
  checkExtensionUpdates: () => {
    ipcRenderer.send(BrowserChannels.BROWSER_CHECK_UPDATES);
  },
  /** Проверка обновлений расширений закончилась; итог по каждому расширению приходит в onGet */
  onCheckUpdatesDone: (listener: (event: IpcRendererEvent, result: BrowserCheckUpdatesResult) => void) => {
    ipcRenderer.on(BrowserChannels.BROWSER_CHECK_UPDATES, listener);
  },
  /** Отказ сохранения или выбора папки: блок страницы и текст, уже переведённый */
  onError: (listener: (event: IpcRendererEvent, error: BrowserSettingsError) => void) => {
    ipcRenderer.on(BrowserChannels.BROWSER_SETTINGS_ERROR, listener);
  }
}

/** Настройки приложения (страница Settings, SDA-35/36): трей и автозапуск */
const appSettings = {
  /** Получить настройки и что доступно на этой системе (запрос) */
  get: () => {
    ipcRenderer.send(AppSettingsChannels.APP_SETTINGS_GET);
  },
  /** Получить настройки (слушатель); приходит и после save */
  onGet: (listener: (event: IpcRendererEvent, view: AppSettingsView) => void) => {
    ipcRenderer.on(AppSettingsChannels.APP_SETTINGS_GET, listener);
  },
  /** Сохранить один переключатель { key, value }; main сливает его с сохранёнными и меняет автозапуск сам */
  save: (patch: AppSettingsPatch) => {
    ipcRenderer.send(AppSettingsChannels.APP_SETTINGS_SAVE, patch);
  },
  /** Отказ сохранения: текст уже переведён */
  onError: (listener: (event: IpcRendererEvent, error: AppSettingsError) => void) => {
    ipcRenderer.on(AppSettingsChannels.APP_SETTINGS_ERROR, listener);
  }
}

const window = {
  /** Открыть папку данных: путь берёт и открывает main (shell.openPath, без командной строки); ошибка приходит в 'ERROR' */
  openAppdata: () => {
    ipcRenderer.send(WindowsChannels.OPEN_DATA_FOLDER);
  },
  /** Закрыть главное окно */
  close: () => {
    ipcRenderer.send(WindowsChannels.CLOSE_MAIN_WINDOW);
  },
  onGetSecretKey: (listener: (event: IpcRendererEvent) => void) => {
    ipcRenderer.on(WindowsChannels.GET_SECRET_KEY, listener);
  },
  getSecretKey: (key: string) => ipcRenderer.send(WindowsChannels.GET_SECRET_KEY, key),
  setSecretKey: (key: string) => {
    ipcRenderer.send(WindowsChannels.SET_SECRET_KEY, key)
  }
}

const guardConnection = {
  setup(params: { accountName: string, password: string, profileName?: string, mail?: string, mailPassword?: string, useSteamCookies?: boolean }, links: ProxySelection) {
    ipcRenderer.send(SteamAccountChannels.GUARD_SETUP_PROCESS, { ...params, links });
  },
  onSetupError: (listener: (event: IpcRendererEvent, error: string) => void) => {
    ipcRenderer.on(SteamAccountChannels.GUARD_SETUP_PROCESS_ERROR, listener);
  },
  onGetAuthCode: (listener: (event: IpcRendererEvent, data: { code: string, id: string }) => void) => {
    ipcRenderer.on(SteamAccountChannels.STEAM_ACCOUNT_AUTH_CODE, listener);
  },
  onSetupStep: (listener: (event: IpcRendererEvent, step: CreationStepType) => void) => {
    ipcRenderer.on(SteamAccountChannels.GUARD_SETUP_PROCESS_STEP, listener);
  },
  onSetupResult: (listener: (event: IpcRendererEvent, result: GuardSetupResultInterface) => void) => {
    ipcRenderer.on(SteamAccountChannels.GUARD_SETUP_PROCESS_RESULT, listener);
  },
  abortSetup: () => {
    ipcRenderer.send(SteamAccountChannels.GUARD_SETUP_PROCESS_ABORT);
  },
  getAuthCode: (shared_secret: string) => {
    return SteamTotp.getAuthCode(shared_secret);
    //ipcRenderer.send(SteamAccountChannels.STEAM_ACCOUNT_AUTH_CODE, { id, shared_secret });
  }
}

/** Подарочные обмены (SDA-48): фильтры, охват, интервал и журнал принятых подарков */
const giftOffers = {
  /** Получить настройки и журнал (запрос) */
  get: () => {
    ipcRenderer.send(GiftOffersChannels.GIFT_OFFERS_GET);
  },
  /** Получить настройки и журнал (слушатель); приходит после save и после каждого принятого подарка */
  onGet: (listener: (event: IpcRendererEvent, view: GiftOffersView) => void) => {
    ipcRenderer.on(GiftOffersChannels.GIFT_OFFERS_GET, listener);
  },
  /** Сохранить изменённые поля; main проверяет их и сливает с сохранёнными */
  save: (patch: GiftOffersPatch) => {
    ipcRenderer.send(GiftOffersChannels.GIFT_OFFERS_SAVE, patch);
  },
  /** Отказ сохранения: текст уже переведён */
  onError: (listener: (event: IpcRendererEvent, error: GiftOffersError) => void) => {
    ipcRenderer.on(GiftOffersChannels.GIFT_OFFERS_ERROR, listener);
  }
}

/** Методы для работы с беком приложения */
const mainApi = {
  /** Методы для главного окна */
  window,
  /** Методы для steam аккаунтов */
  steamAccounts,
  /** Методы для прокси */
  proxies,
  /** Методы для групп аккаунтов */
  groups,
  /** Методы для настроек браузера аккаунтов */
  browser,
  /** Методы для настроек приложения: трей и автозапуск */
  appSettings,
  updates: {
    get: () => ipcRenderer.send(UpdateChannels.VIEW),
    setAutomatic: (value: boolean) => ipcRenderer.send(UpdateChannels.AUTOMATIC, value),
    check: () => ipcRenderer.send(UpdateChannels.CHECK),
    install: () => ipcRenderer.send(UpdateChannels.INSTALL),
    defer: (value: boolean) => ipcRenderer.send(UpdateChannels.DEFER, value),
    onChange: (listener: (view: UpdateView) => void) => {
      ipcRenderer.on(UpdateChannels.VIEW, (_event, view: UpdateView) => listener(view));
    },
  },
  /** Методы для подарочных обменов */
  giftOffers,
  /**Методы для подключения гуарда */
  guardConnection,
  /** Платформа для рамки окна: отступ полосы TitleBar под системные кнопки */
  platform: process.platform,

  setRequestHeaders,

  onError: (listener: (event: IpcRendererEvent, error: string) => void) => {
    ipcRenderer.on('ERROR', listener);
  }
}

export default mainApi;

contextBridge.exposeInMainWorld('Main', mainApi);
exposeLanguageApi();
contextBridge.exposeInMainWorld('getWindowName', () => 'main');
