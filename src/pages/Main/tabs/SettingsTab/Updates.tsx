import { observer } from "mobx-react";
import { useTranslation } from "react-i18next";
import type { UpdateView } from "../../../../../electron/interfaces/UpdateView";
import Icon from "../../../../globalComponents/Icon/Icon";
import store from "../../../../store/store";
import { Switch } from "../BrowserTab/BrowserTab";
import "./Updates.css";

const ReleaseActions = ({ view }: { view: UpdateView }) => {
  const { t } = useTranslation();
  const deferred = view.state === "deferred";
  return (
    <div className="update-row">
      <div className="update-copy">
        <strong>{t(deferred ? "updates.deferred" : "updates.ready", { version: view.next })}</strong>
        {view.notes && (
          <details>
            <summary>{t("updates.notes")}</summary>
            <div className="update-notes">{view.notes}</div>
          </details>
        )}
      </div>
      <button type="button" className="browser-button" onClick={() => window.Main.updates.defer(!deferred)}>
        {t(deferred ? "updates.cancel" : "updates.defer")}
      </button>
      <button type="button" className="browser-button browser-button--accent" data-testid="update-install"
        onClick={() => window.Main.updates.install()}>
        <Icon name="refresh" size={16} />{t("updates.install")}
      </button>
    </div>
  );
};

export const UpdateBanner = observer(() => {
  const { t } = useTranslation();
  const view = store.update;
  if (!view) return null;
  const ask = view.automatic === null && ["idle", "current", "saveFailed", "failed"].includes(view.state);
  if (!ask && !["ready", "installing", "installFailed", "downloading", "invalid"].includes(view.state)) return null;
  return (
    <section className="update-banner" aria-label={t("updates.title")} data-testid="update-banner">
      <Icon name="download" size={18} />
      {ask ? (
        <div className="update-row">
          <div className="update-copy">
            <strong>{t("updates.ask")}</strong>
            <span>{t(view.state === "saveFailed" ? "updates.saveFailed" : "updates.privacy")}</span>
          </div>
          <button type="button" className="browser-button" data-testid="update-decline"
            onClick={() => window.Main.updates.setAutomatic(false)}>{t("updates.decline")}</button>
          <button type="button" className="browser-button browser-button--accent" data-testid="update-allow"
            onClick={() => window.Main.updates.setAutomatic(true)}>{t("updates.allow")}</button>
        </div>
      ) : view.state === "ready" ? <ReleaseActions view={view} /> : (
        <div className="update-row">
          <span role="status">{t(`updates.${view.state}`, { version: view.next, percent: view.percent })}</span>
          {["invalid", "installFailed"].includes(view.state) && (
            <button type="button" className="browser-button" onClick={() => window.Main.updates.check()}>{t("updates.check")}</button>
          )}
        </div>
      )}
    </section>
  );
});

export const UpdateCard = observer(() => {
  const { t } = useTranslation();
  const view = store.update;
  if (!view) return null;
  const { state, version, next, percent, automatic } = view;
  const disabled = state === "unsupported" || state === "unconfigured";
  const available = state === "ready" || state === "deferred";
  const busy = ["checking", "downloading", "installing"].includes(state);
  return (
    <section className="browser-card update-card" aria-labelledby="updates-title" data-testid="update-card">
      <div className="browser-card__head">
        <span className="browser-card__icon"><Icon name="download" /></span>
        <h2 className="browser-card__title" id="updates-title">{t("updates.title")}</h2>
        <span className="update-version">v{version}</span>
        {!disabled && !available && (
          <button type="button" className="browser-button" disabled={busy} data-testid="update-check"
            onClick={() => window.Main.updates.check()}>
            <Icon name="refresh" size={16} />{t("updates.check")}
          </button>
        )}
      </div>
      {!disabled && (
        <div className="settings-row update-switch">
          <Switch checked={automatic === true} label={t("updates.automatic")} disabled={state === "installing"}
            describedBy="update-privacy" testId="update-automatic" onChange={value => window.Main.updates.setAutomatic(value)} />
          <div className="settings-row__text">
            <span className="settings-row__label">{t("updates.automatic")}</span>
            <span className="settings-row__hint" id="update-privacy">{t("updates.privacy")}</span>
          </div>
        </div>
      )}
      {available ? <ReleaseActions view={view} /> : state !== "idle" && (
        <div className="update-status" role="status">
          {t(`updates.${state}`, { version: next, percent })}
          {state === "downloading" && <progress max={100} value={percent} />}
        </div>
      )}
    </section>
  );
});
