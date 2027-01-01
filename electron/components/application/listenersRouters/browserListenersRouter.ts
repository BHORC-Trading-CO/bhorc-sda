import { onTrusted } from '../trustedIpc';
import BrowserChannels from '../../../interfaces/IpcChannels/BrowserChannels';
import {
    browserCheckUpdatesListener,
    browserInstallExtensionListener,
    browserPickExtensionListener,
    browserSettingsGetListener,
    browserSettingsSaveListener,
} from '../../Browser/Listeners/browserSettingsListeners';

export default () => {
    onTrusted(BrowserChannels.BROWSER_SETTINGS_GET, browserSettingsGetListener);
    onTrusted(BrowserChannels.BROWSER_SETTINGS_SAVE, browserSettingsSaveListener);
    onTrusted(BrowserChannels.BROWSER_PICK_EXTENSION, browserPickExtensionListener);
    // Только ссылка: deps по умолчанию, третий аргумент из IPC не берём.
    onTrusted(BrowserChannels.BROWSER_INSTALL_EXTENSION, (event, link) => browserInstallExtensionListener(event, link));
    onTrusted(BrowserChannels.BROWSER_CHECK_UPDATES, (event) => browserCheckUpdatesListener(event));
}
