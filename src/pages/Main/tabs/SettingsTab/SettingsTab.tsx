import { FC, useState } from "react";
import { observer } from "mobx-react";
import { useTranslation } from "react-i18next";
import "../../../../css/Panel.css";
import "../BrowserTab/BrowserTab.css";
import "./SettingsTab.css";
import store from "../../../../store/store";
import Icon from "../../../../globalComponents/Icon/Icon";
import { UpdateCard } from "./Updates";
import { Switch } from "../BrowserTab/BrowserTab";
import type { GiftScope, GiftSenderMode } from "../../../../../electron/interfaces/GiftOffers/GiftOffersInterface";

// The same limits main enforces (giftSettings.ts); here they only give the hint earlier.
const STEAM_ID64 = /^7656119\d{10}$/;
const MAX_GIFT_SENDERS = 500;
const MIN_GIFT_INTERVAL = 1;
const MAX_GIFT_INTERVAL = 60;
const GIFT_LOG_SHOWN = 20;

// Settings page (SDA-35, SDA-36): the tray and launch at login, in the look of the Browser page
// (same card, rows and switch). Each switch is saved at once; main has the final word.

const SettingRow: FC<{
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  nested?: boolean;
}> = ({ id, label, hint, checked, onChange, disabled, nested }) => (
  <li className={`browser-row settings-row${nested ? " settings-row--nested" : ""}${disabled ? " settings-row--disabled" : ""}`}>
    <Switch checked={checked} label={label} onChange={onChange} disabled={disabled} describedBy={`${id}-hint`} testId={id} />
    <div className="settings-row__text">
      <span className="settings-row__label">{label}</span>
      <span className="settings-row__hint" id={`${id}-hint`}>{hint}</span>
    </div>
  </li>
);

const BackgroundCard = observer(() => {
  const { t } = useTranslation();
  const { settings, loginItem, trayUnavailable, error } = store.appSettings;
  // macOS has no tray: the icon lives in the menu bar, and the Dock icon opens the window too.
  const isMac = window.Main.platform === "darwin";
  const loginSupported = loginItem === "supported";

  return (
    <section className="browser-card" aria-labelledby="settings-background-title" data-testid="settings-background">
      <div className="browser-card__head">
        <span className="browser-card__icon" aria-hidden="true"><Icon name="settings" /></span>
        <h2 className="browser-card__title" id="settings-background-title">{t("settings.background.title")}</h2>
      </div>
      <ul className="browser-list">
        <SettingRow
          id="settings-close-to-tray"
          label={t(isMac ? "settings.background.closeToTray.labelMac" : "settings.background.closeToTray.label")}
          hint={t(isMac ? "settings.background.closeToTray.hintMac" : "settings.background.closeToTray.hint")}
          checked={settings.closeToTray}
          onChange={(checked) => store.appSettings.set("closeToTray", checked)}
        />
        <SettingRow
          id="settings-launch-at-login"
          label={t("settings.background.launchAtLogin.label")}
          hint={loginSupported ? t("settings.background.launchAtLogin.hint") : t(`settings.background.launchAtLogin.${loginItem}`)}
          checked={settings.launchAtLogin}
          disabled={!loginSupported}
          onChange={(checked) => store.appSettings.set("launchAtLogin", checked)}
        />
        <SettingRow
          id="settings-start-minimized"
          nested
          label={t(isMac ? "settings.background.startMinimized.labelMac" : "settings.background.startMinimized.label")}
          hint={t(isMac ? "settings.background.startMinimized.hintMac" : "settings.background.startMinimized.hint")}
          checked={settings.startMinimized}
          disabled={!loginSupported || !settings.launchAtLogin}
          onChange={(checked) => store.appSettings.set("startMinimized", checked)}
        />
      </ul>
      {trayUnavailable ? (
        <div className="browser-note" role="note" data-testid="settings-tray-unavailable">
          <Icon name="alert" size={16} className="browser-note__mark" />
          <p className="browser-note__text">{t("settings.background.trayUnavailable")}</p>
        </div>
      ) : null}
      {error ? <p className="browser-field-error" role="alert">{error}</p> : null}
    </section>
  );
});

/** Allowed senders (SDA-48): one SteamID64 per line, saved as a whole with its button. */
const AllowedSenders = observer(() => {
  const { t } = useTranslation();
  const saved = store.giftOffers.settings.allowedSenders;
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const text = draft === null ? saved.join("\n") : draft;

  const save = () => {
    const ids = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
    const bad = ids.find((id) => !STEAM_ID64.test(id));
    if (bad) return setProblem(t("settings.tradeOffers.allowed.invalid", { value: bad.slice(0, 40) }));
    if (ids.length > MAX_GIFT_SENDERS) return setProblem(t("settings.tradeOffers.allowed.tooMany", { max: MAX_GIFT_SENDERS }));
    store.giftOffers.save({ allowedSenders: ids });
    setDraft(null);
    setProblem(null);
  };

  return (
    <div className="gift-field gift-field--block">
      <label className="gift-field__label" htmlFor="settings-gift-allowed">{t("settings.tradeOffers.allowed.label")}</label>
      <textarea
        id="settings-gift-allowed"
        className="browser-input gift-textarea"
        data-testid="settings-gift-allowed"
        rows={4}
        spellCheck={false}
        value={text}
        placeholder={t("settings.tradeOffers.allowed.placeholder")}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? "settings-gift-allowed-error" : undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          setProblem(null);
        }}
      />
      <div className="gift-field__actions">
        <button type="button" className="browser-button browser-button--accent sda-sweep" disabled={draft === null} onClick={save}>
          {t("settings.tradeOffers.allowed.save")}
        </button>
        {problem ? <p className="browser-field-error" id="settings-gift-allowed-error" role="alert">{problem}</p> : null}
      </div>
    </div>
  );
});

/** Pause between rounds, minutes: saved on Enter or when the field is left. */
const GiftInterval = observer(() => {
  const { t } = useTranslation();
  const saved = store.giftOffers.settings.intervalMinutes;
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);

  const commit = () => {
    if (draft === null) return;
    const value = Number(draft);
    if (!/^\d{1,2}$/.test(draft.trim()) || value < MIN_GIFT_INTERVAL || value > MAX_GIFT_INTERVAL) return setInvalid(true);
    if (value !== saved) store.giftOffers.save({ intervalMinutes: value });
    setDraft(null);
  };

  return (
    <div className="gift-field">
      <label className="gift-field__label" htmlFor="settings-gift-interval">{t("settings.tradeOffers.interval.label")}</label>
      <div className="gift-field__control">
        <input
          id="settings-gift-interval"
          className="browser-input gift-number"
          data-testid="settings-gift-interval"
          inputMode="numeric"
          value={draft === null ? String(saved) : draft}
          aria-invalid={invalid ? true : undefined}
          aria-describedby="settings-gift-interval-hint"
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
        />
        <span className={invalid ? "browser-field-error" : "gift-field__hint"} id="settings-gift-interval-hint" role={invalid ? "alert" : undefined}>
          {invalid
            ? t("settings.tradeOffers.interval.invalid", { min: MIN_GIFT_INTERVAL, max: MAX_GIFT_INTERVAL })
            : t("settings.tradeOffers.interval.hint")}
        </span>
      </div>
    </div>
  );
});

/** Which groups are checked, for scope = "groups". */
const GiftGroups = observer(() => {
  const { t } = useTranslation();
  const { groupIds } = store.giftOffers.settings;
  const groups = store.groups.getGroups();
  if (groups.length === 0) return <p className="gift-field__hint" data-testid="settings-gift-no-groups">{t("settings.tradeOffers.scope.noGroups")}</p>;

  const toggle = (id: string, checked: boolean) => {
    // Groups deleted since the last save drop out of the stored list here
    const kept = groupIds.filter((groupId) => groupId !== id && groups.some((group) => group.id === groupId));
    store.giftOffers.save({ groupIds: checked ? [...kept, id] : kept });
  };

  return (
    <div className="gift-field gift-field--block">
      <ul className="gift-groups" data-testid="settings-gift-groups">
        {groups.map((group) => (
          <li key={group.id}>
            <label className="gift-group">
              <input type="checkbox" checked={groupIds.includes(group.id)} onChange={(event) => toggle(group.id, event.target.checked)} />
              <span>{group.name}</span>
            </label>
          </li>
        ))}
      </ul>
      {groups.some((group) => groupIds.includes(group.id)) ? null : (
        <p className="gift-field__hint" role="note">{t("settings.tradeOffers.scope.none")}</p>
      )}
    </div>
  );
});

const GiftLog = observer(() => {
  const { t, i18n } = useTranslation();
  const entries = store.giftOffers.log.slice(0, GIFT_LOG_SHOWN);
  return (
    <div className="gift-log" data-testid="settings-gift-log">
      <h3 className="gift-log__title">{t("settings.tradeOffers.log.title")}</h3>
      {entries.length === 0 ? (
        <p className="gift-field__hint">{t("settings.tradeOffers.log.empty")}</p>
      ) : (
        <ul className="gift-log__list">
          {entries.map((entry) => (
            <li className="gift-log__row" key={`${entry.accountId}-${entry.offerId}`}>
              <span className="gift-log__time">{new Date(entry.time).toLocaleString(i18n.language)}</span>
              <span className="gift-log__account" title={entry.accountName}>{entry.accountName}</span>
              <span className="gift-log__from">{t("settings.tradeOffers.log.from", { partner: entry.partner })}</span>
              <span className="gift-log__items">{t("settings.tradeOffers.log.items", { count: entry.items })}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

// SDA-48: incoming trade offers in which the account gives nothing are accepted in the background;
// whose gifts, for which accounts and how often is set here, and accepted gifts are listed below.
const TradeOffersCard = observer(() => {
  const { t } = useTranslation();
  const { settings: app } = store.appSettings;
  const { settings, error } = store.giftOffers;

  return (
    <section className="browser-card" aria-labelledby="settings-trade-offers-title" data-testid="settings-trade-offers">
      <div className="browser-card__head">
        <span className="browser-card__icon" aria-hidden="true"><Icon name="settings" /></span>
        <h2 className="browser-card__title" id="settings-trade-offers-title">{t("settings.tradeOffers.title")}</h2>
      </div>
      <ul className="browser-list">
        <SettingRow
          id="settings-auto-accept-gifts"
          label={t("settings.tradeOffers.autoAcceptGifts.label")}
          hint={t("settings.tradeOffers.autoAcceptGifts.hint")}
          checked={app.autoAcceptGifts}
          onChange={(checked) => store.appSettings.set("autoAcceptGifts", checked)}
        />
        <SettingRow
          id="settings-gift-skip-escrow"
          nested
          label={t("settings.tradeOffers.skipEscrow.label")}
          hint={t("settings.tradeOffers.skipEscrow.hint")}
          checked={settings.skipEscrow}
          onChange={(checked) => store.giftOffers.save({ skipEscrow: checked })}
        />
      </ul>
      {store.giftOffers.isLoaded ? (
        <div className="gift-fields">
          <div className="gift-field">
            <label className="gift-field__label" htmlFor="settings-gift-senders">{t("settings.tradeOffers.senders.label")}</label>
            <select
              id="settings-gift-senders"
              className="browser-input gift-select"
              data-testid="settings-gift-senders"
              value={settings.senders}
              onChange={(event) => store.giftOffers.save({ senders: event.target.value as GiftSenderMode })}
            >
              <option value="anyone">{t("settings.tradeOffers.senders.anyone")}</option>
              <option value="own">{t("settings.tradeOffers.senders.own")}</option>
              <option value="list">{t("settings.tradeOffers.senders.list")}</option>
            </select>
          </div>
          {settings.senders === "list" ? <AllowedSenders /> : null}
          <div className="gift-field">
            <label className="gift-field__label" htmlFor="settings-gift-scope">{t("settings.tradeOffers.scope.label")}</label>
            <select
              id="settings-gift-scope"
              className="browser-input gift-select"
              data-testid="settings-gift-scope"
              value={settings.scope}
              onChange={(event) => store.giftOffers.save({ scope: event.target.value as GiftScope })}
            >
              <option value="all">{t("settings.tradeOffers.scope.all")}</option>
              <option value="groups">{t("settings.tradeOffers.scope.groups")}</option>
            </select>
          </div>
          {settings.scope === "groups" ? <GiftGroups /> : null}
          <GiftInterval />
          {error ? <p className="browser-field-error" role="alert">{error}</p> : null}
          <GiftLog />
        </div>
      ) : null}
    </section>
  );
});

const SettingsTab: FC = observer(() => {
  const { t } = useTranslation();
  return (
    <div className="main browser-tab settings-tab" data-testid="settings-tab">
      <div className="panel browser-panel">
        <div className="browser-panel__titles">
          <h1 className="panel-text_main">{t("settings.title")}</h1>
          <p className="browser-panel__subtitle">{t("settings.subtitle")}</p>
        </div>
      </div>
      <div className="browser-tab__body">
        {store.appSettings.isLoaded ? (
          <div className="browser-tab__grid">
            <UpdateCard />
            <BackgroundCard />
            <TradeOffersCard />
          </div>
        ) : null}
      </div>
    </div>
  );
});

export default SettingsTab;
