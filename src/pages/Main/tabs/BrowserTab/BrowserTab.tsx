import React, { FC, FormEvent, KeyboardEvent, useState } from "react";
import { observer } from "mobx-react";
import { Trans, useTranslation } from "react-i18next";
import "../../../../css/Panel.css";
import "./BrowserTab.css";
import store from "../../../../store/store";
import Icon, { IconName } from "../../../../globalComponents/Icon/Icon";
import { DEFAULT_START_LINK, MAX_START_LINKS, StartLinkError, startLinkError } from "./startLinkValidation";
import { WebStoreLinkError, webStoreLinkError } from "./webStoreLink";

// Страница Browser (SDA-6): общие для всех аккаунтов стартовые ссылки и распакованные расширения.

/** Кнопка-иконка: подпись в тултипе и aria-label, иконка lucide, цвет задаёт CSS. */
const IconButton: FC<{
  label: string;
  icon: IconName;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  testId?: string;
}> = ({ label, icon, onClick, disabled, danger, testId }) => (
  <button
    type="button"
    className={`browser-icon-button${danger ? " browser-icon-button--danger" : ""}`}
    title={label}
    aria-label={label}
    disabled={disabled}
    onClick={onClick}
    data-testid={testId}
  >
    <Icon name={icon} motion="pop" className="browser-icon-button__icon" />
  </button>
);

const PlusIcon: FC = () => <Icon name="plus" size={14} motion="pop" />;

// Переключатель QBS; им же пользуется страница Settings (SDA-35/36).
export const Switch: FC<{
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  describedBy?: string;
  testId?: string;
}> = ({ checked, label, onChange, disabled, describedBy, testId }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    aria-describedby={describedBy}
    title={label}
    className={`browser-switch${checked ? " browser-switch--on" : ""}`}
    disabled={disabled}
    data-testid={testId}
    onClick={() => onChange(!checked)}
  >
    <span className="browser-switch__knob" aria-hidden="true"></span>
  </button>
);

const StartLinkRow: FC<{ link: string; index: number; total: number }> = observer(({ link, index, total }) => {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<StartLinkError | null>(null);
  const errorId = `browser-link-error-${index}`;

  const cancel = () => {
    setDraft(null);
    setError(null);
  };
  const commit = () => {
    if (draft === null) return;
    const value = draft.trim();
    const others = store.browserSettings.startLinks.filter((_, i) => i !== index);
    const problem = startLinkError(value, others, false);
    if (problem) {
      setError(problem);
      return;
    }
    if (value !== link) store.browserSettings.updateLink(index, value);
    cancel();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <li className="browser-row browser-link">
      <span className="browser-link__index" aria-hidden="true">{index + 1}</span>
      {draft === null ? (
        <>
          <span className="browser-link__url" title={link}>{link}</span>
          <div className="browser-row__actions">
            <IconButton
              label={t("browser.links.moveUp")}
              icon="chevronUp"
              disabled={index === 0}
              onClick={() => store.browserSettings.moveLink(index, -1)}
            />
            <IconButton
              label={t("browser.links.moveDown")}
              icon="chevronDown"
              disabled={index === total - 1}
              onClick={() => store.browserSettings.moveLink(index, 1)}
            />
            <IconButton label={t("browser.links.edit")} icon="pencil" onClick={() => setDraft(link)} />
            <IconButton
              label={t("browser.links.remove")}
              icon="trash"
              danger
              onClick={() => store.browserSettings.removeLink(index)}
            />
          </div>
        </>
      ) : (
        <div className="browser-link__edit">
          <div className="browser-link__edit-row">
            <input
              className="browser-input"
              value={draft}
              autoFocus
              spellCheck={false}
              aria-label={t("browser.links.editLabel")}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
              onKeyDown={onKeyDown}
            />
            <button type="button" className="browser-button browser-button--accent sda-sweep" onClick={commit}>
              {t("common.buttons.save")}
            </button>
            <button type="button" className="browser-button" onClick={cancel}>
              {t("common.buttons.cancel")}
            </button>
          </div>
          {error ? (
            <p className="browser-field-error" id={errorId} role="alert">
              {t(`browser.links.errors.${error}`, { max: MAX_START_LINKS })}
            </p>
          ) : null}
        </div>
      )}
    </li>
  );
});

/** SDA-33: вернуть вкладки прошлого сеанса или каждый раз открывать только стартовые страницы. */
const RestoreTabsOption = observer(() => {
  const { t } = useTranslation();
  const { restoreTabs } = store.browserSettings;
  return (
    <div className="browser-option" data-testid="browser-restore-tabs">
      <Switch
        checked={restoreTabs}
        label={t("browser.links.restoreTabs.label")}
        onChange={(checked) => store.browserSettings.setRestoreTabs(checked)}
      />
      <div className="browser-option__text">
        <span className="browser-option__label">{t("browser.links.restoreTabs.label")}</span>
        <p className="browser-option__hint">{t("browser.links.restoreTabs.hint")}</p>
      </div>
    </div>
  );
});

const StartLinksCard = observer(() => {
  const { t } = useTranslation();
  const links = store.browserSettings.startLinks;
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<StartLinkError | null>(null);
  const isFull = links.length >= MAX_START_LINKS;
  const mainError = store.browserSettings.errorFor("links");

  const add = (event: FormEvent) => {
    event.preventDefault();
    const value = draft.trim();
    const problem = startLinkError(value, links, true);
    if (problem) {
      setError(problem);
      return;
    }
    store.browserSettings.addLink(value);
    setDraft("");
    setError(null);
  };

  return (
    <section className="browser-card" aria-labelledby="browser-links-title" data-testid="browser-links">
      <div className="browser-card__head">
        <span className="browser-card__icon" aria-hidden="true"><Icon name="link" /></span>
        <h2 className="browser-card__title" id="browser-links-title">{t("browser.links.title")}</h2>
        <span className="browser-card__badge browser-card__badge--mono">{t("browser.links.count", { used: links.length, max: MAX_START_LINKS })}</span>
      </div>
      <p className="browser-card__hint">{t("browser.links.hint")}</p>
      {links.length ? (
        <ol className="browser-list">
          {links.map((link, index) => (
            <StartLinkRow
              key={`${link}#${links.slice(0, index).filter((other) => other === link).length}`}
              link={link}
              index={index}
              total={links.length}
            />
          ))}
        </ol>
      ) : (
        <p className="browser-empty">{t("browser.links.empty", { link: DEFAULT_START_LINK })}</p>
      )}
      <form className="browser-add" onSubmit={add} noValidate>
        <input
          className="browser-input"
          value={draft}
          placeholder="https://steamcommunity.com/market/"
          spellCheck={false}
          aria-label={t("browser.links.newLabel")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "browser-add-error" : undefined}
          disabled={isFull}
          data-testid="browser-link-input"
          onChange={(event) => {
            setDraft(event.target.value);
            setError(null);
          }}
        />
        <button type="submit" className="browser-button browser-button--accent sda-sweep" disabled={isFull} data-testid="browser-link-add">
          <PlusIcon />
          {t("browser.links.add")}
        </button>
      </form>
      {error || isFull ? (
        <p className={error ? "browser-field-error" : "browser-card__hint"} id="browser-add-error" role={error ? "alert" : undefined}>
          {t(`browser.links.errors.${error || "tooMany"}`, { max: MAX_START_LINKS })}
        </p>
      ) : null}
      <RestoreTabsOption />
      {mainError ? <p className="browser-field-error" role="alert">{mainError}</p> : null}
    </section>
  );
});

/** SDA-29: установка из Chrome Web Store по ссылке. Качает и проверяет main, страница только ждёт ответа. */
const WebStoreInstallForm = observer(() => {
  const { t } = useTranslation();
  const { isInstalling } = store.browserSettings;
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<WebStoreLinkError | null>(null);

  const install = (event: FormEvent) => {
    event.preventDefault();
    if (isInstalling) return;
    const value = draft.trim();
    const problem = webStoreLinkError(value);
    if (problem) {
      setError(problem);
      return;
    }
    store.browserSettings.installExtension(value);
    setDraft("");
    setError(null);
  };

  return (
    <>
      <form className="browser-add" onSubmit={install} noValidate>
        <input
          className="browser-input"
          value={draft}
          placeholder="https://chromewebstore.google.com/detail/…"
          spellCheck={false}
          aria-label={t("browser.extensions.store.label")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "browser-store-error" : undefined}
          disabled={isInstalling}
          data-testid="browser-store-input"
          onChange={(event) => {
            setDraft(event.target.value);
            setError(null);
          }}
        />
        <button type="submit" className="browser-button browser-button--accent sda-sweep" disabled={isInstalling} data-testid="browser-store-install">
          <Icon name="download" size={14} motion="pop" />
          {isInstalling ? t("browser.extensions.store.installing") : t("browser.extensions.store.install")}
        </button>
      </form>
      {error ? (
        <p className="browser-field-error" id="browser-store-error" role="alert">
          {t(`browser.extensions.store.errors.${error}`)}
        </p>
      ) : null}
    </>
  );
});

/** Автообновление расширений из Chrome Web Store; без них переключатель всё равно виден — он для всех. */
const AutoUpdateOption = observer(() => {
  const { t, i18n } = useTranslation();
  const { extensions, isCheckingUpdates } = store.browserSettings;
  const hasStoreExtensions = extensions.some((extension) => extension.storeUrl);
  // Проверяются все разом; после установки одного расширения время у него своё — берём самое раннее.
  const checkedAt = extensions.reduce<number | null>(
    (earliest, { check }) => (check && (earliest === null || check.checkedAt < earliest) ? check.checkedAt : earliest), null
  );
  return (
    <div className="browser-option browser-option--top" data-testid="browser-auto-update-extensions">
      <Switch
        checked={store.browserSettings.autoUpdateExtensions}
        label={t("browser.extensions.autoUpdate.label")}
        onChange={(checked) => store.browserSettings.setAutoUpdateExtensions(checked)}
      />
      <div className="browser-option__text">
        <span className="browser-option__label">{t("browser.extensions.autoUpdate.label")}</span>
        <p className="browser-option__hint">{t("browser.extensions.autoUpdate.hint")}</p>
        {hasStoreExtensions && checkedAt !== null ? (
          <p className="browser-option__hint" data-testid="browser-extensions-checked-at">
            {t("browser.extensions.check.checkedAt", {
              time: new Date(checkedAt).toLocaleString(i18n.language, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
            })}
          </p>
        ) : null}
      </div>
      {hasStoreExtensions ? (
        <button
          type="button"
          className="browser-button browser-option__action"
          disabled={isCheckingUpdates}
          data-testid="browser-check-extension-updates"
          onClick={() => store.browserSettings.checkExtensionUpdates()}
        >
          <Icon name="refresh" size={14} motion="pop" />
          {isCheckingUpdates ? t("browser.extensions.check.checking") : t("browser.extensions.check.button")}
        </button>
      ) : null}
    </div>
  );
});

const ExtensionsCard = observer(() => {
  const { t } = useTranslation();
  const { extensions, isPicking } = store.browserSettings;
  const enabledCount = extensions.filter((extension) => extension.enabled).length;
  const mainError = store.browserSettings.errorFor("extensions");

  return (
    <section className="browser-card" aria-labelledby="browser-extensions-title" data-testid="browser-extensions">
      <div className="browser-card__head">
        <span className="browser-card__icon" aria-hidden="true"><Icon name="puzzle" /></span>
        <h2 className="browser-card__title" id="browser-extensions-title">{t("browser.extensions.title")}</h2>
        {extensions.length ? (
          // Цифры счётчика — Geist Mono, слова перевода — Geist: числа обёрнуты тегом <n> в переводе.
          <span className="browser-card__badge">
            <Trans
              i18nKey="browser.extensions.countRich"
              values={{ on: enabledCount, total: extensions.length }}
              components={{ n: <span className="browser-card__num" /> }}
            />
          </span>
        ) : null}
        <button
          type="button"
          className="browser-button browser-button--accent browser-card__action sda-sweep"
          disabled={isPicking}
          data-testid="browser-add-extension"
          onClick={() => store.browserSettings.pickExtension()}
        >
          <PlusIcon />
          {isPicking ? t("browser.extensions.picking") : t("browser.extensions.add")}
        </button>
      </div>
      <AutoUpdateOption />
      {/* Предупреждение о доверии — жёлтый бейдж: фон yellow-900/50, текст и значок #facc15. */}
      <div className="browser-note" role="note">
        <Icon name="alert" size={16} className="browser-note__mark" />
        <p className="browser-note__text">{t("browser.extensions.warning")}</p>
      </div>
      <p className="browser-card__hint">{t("browser.extensions.hint")}</p>
      <WebStoreInstallForm />
      {extensions.length ? (
        <ul className="browser-list">
          {extensions.map((extension) => (
            <li
              key={extension.path}
              className={`browser-row browser-extension${extension.enabled ? "" : " browser-extension--off"}`}
            >
              <Switch
                checked={extension.enabled}
                label={t("browser.extensions.toggle", { name: extension.name })}
                onChange={(enabled) => store.browserSettings.setExtensionEnabled(extension.path, enabled)}
              />
              <span className="browser-extension__state" aria-hidden="true">
                {extension.enabled ? t("browser.extensions.on") : t("browser.extensions.off")}
              </span>
              <span className="browser-extension__icon" aria-hidden="true">
                {extension.icon ? (
                  <img className="browser-extension__logo" src={extension.icon} alt="" draggable={false} />
                ) : (
                  <Icon name="puzzle" />
                )}
              </span>
              <div className="browser-extension__info">
                <div className="browser-extension__title">
                  <span className="browser-extension__name" title={extension.name}>{extension.name}</span>
                  {extension.version ? <span className="browser-extension__version">{extension.version}</span> : null}
                  {extension.check?.state === "latest" && !extension.update ? (
                    <span className="browser-extension__latest" data-testid="browser-extension-latest">
                      <Icon name="check" size={11} />
                      {t("browser.extensions.check.latest")}
                    </span>
                  ) : null}
                  {extension.bundled ? (
                    <span className="browser-extension__bundled" data-testid="browser-extension-bundled">{t("browser.extensions.bundled")}</span>
                  ) : null}
                </div>
                {extension.storeUrl ? (
                  // Откроется в системном браузере: новые окна перехватывает navigationGuard.
                  <a
                    className="browser-extension__link"
                    href={extension.storeUrl}
                    target="_blank"
                    rel="noreferrer"
                    title={extension.storeUrl}
                    data-testid="browser-extension-store-link"
                  >
                    {extension.storeUrl}
                  </a>
                ) : (
                  // Длинный путь режется слева: важнее конец — папка расширения. direction: rtl
                  // в CSS, а LRM по краям держат слэши пути на своих местах.
                  <div className="browser-extension__path" title={extension.path}>{`\u200E${extension.path}\u200E`}</div>
                )}
                {extension.status !== "ok" ? (
                  <div className="browser-extension__status">{t(`browser.extensions.status.${extension.status}`)}</div>
                ) : null}
                {extension.update ? (
                  <div className="browser-extension__status">
                    {t(`browser.extensions.update.${extension.update.state}`, { version: extension.update.version })}
                  </div>
                ) : extension.check && extension.check.state !== "latest" ? (
                  <div className="browser-extension__status" data-testid="browser-extension-check">
                    {t(`browser.extensions.check.${extension.check.state}`, { version: extension.check.latest })}
                  </div>
                ) : null}
              </div>
              <div className="browser-row__actions">
                {extension.update?.state === "access" && extension.storeUrl ? (
                  <button
                    type="button"
                    className="browser-button"
                    disabled={store.browserSettings.isInstalling}
                    data-testid="browser-extension-update"
                    onClick={() => store.browserSettings.installExtension(extension.storeUrl!)}
                  >
                    {t("browser.extensions.update.allow")}
                  </button>
                ) : null}
                <IconButton
                  label={t("browser.extensions.remove", { name: extension.name })}
                  icon="trash"
                  danger
                  onClick={() => store.browserSettings.removeExtension(extension.path)}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="browser-empty">{t("browser.extensions.empty")}</p>
      )}
      {mainError ? <p className="browser-field-error" role="alert">{mainError}</p> : null}
    </section>
  );
});

const BrowserTab: FC = observer(() => {
  const { t } = useTranslation();
  return (
    <div className="main browser-tab" data-testid="browser-tab">
      <div className="panel browser-panel">
        <div className="browser-panel__titles">
          <h1 className="panel-text_main">{t("browser.title")}</h1>
          <p className="browser-panel__subtitle">{t("browser.subtitle")}</p>
        </div>
      </div>
      <div className="browser-tab__body">
        {store.browserSettings.isLoaded ? (
          <div className="browser-tab__grid">
            <StartLinksCard />
            <ExtensionsCard />
          </div>
        ) : null}
      </div>
    </div>
  );
});

export default BrowserTab;
