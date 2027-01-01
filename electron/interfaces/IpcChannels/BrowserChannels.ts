enum BrowserChannels {
    /** Запрос настроек браузера; ответ на тот же канал — BrowserSettingsView. */
    'BROWSER_SETTINGS_GET' = 'BROWSER_SETTINGS_GET',
    /** Сохранить стартовые ссылки и список расширений. Ответ — BROWSER_SETTINGS_GET (и BROWSER_SETTINGS_ERROR, если отклонено). */
    'BROWSER_SETTINGS_SAVE' = 'BROWSER_SETTINGS_SAVE',
    /** Выбрать папку расширения в нативном диалоге main и добавить её в список. */
    'BROWSER_PICK_EXTENSION' = 'BROWSER_PICK_EXTENSION',
    /**
     * SDA-29: установить расширение из Chrome Web Store по ссылке. Ответ на тот же канал —
     * BrowserInstallResult, когда установка закончилась; состояние — BROWSER_SETTINGS_GET,
     * отказ — BROWSER_SETTINGS_ERROR.
     */
    'BROWSER_INSTALL_EXTENSION' = 'BROWSER_INSTALL_EXTENSION',
    /**
     * Проверить сейчас обновления расширений из Chrome Web Store. Ответ на тот же канал —
     * BrowserCheckUpdatesResult, когда проверка закончилась; состояние — BROWSER_SETTINGS_GET.
     */
    'BROWSER_CHECK_UPDATES' = 'BROWSER_CHECK_UPDATES',
    /** Отказ сохранения или выбора папки; текст уже переведён в main. */
    'BROWSER_SETTINGS_ERROR' = 'BROWSER_SETTINGS_ERROR'
}

export default BrowserChannels;
