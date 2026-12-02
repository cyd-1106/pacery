import { useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import {
  getLanguagePreference, setLanguagePreference, subscribeLanguage, t,
} from "../../shared/i18n/locale";
import type { LanguagePreference } from "../../shared/i18n/locale";
import { AppearanceControl } from "../../shared/styles/appearance";
import "./SettingsDialog.css";

const categories = [
  { id: "general", label: "General", icon: "M3 5h12M3 9h12M3 13h12M6 3.5v3M11 7.5v3M7 11.5v3" },
  { id: "appearance", label: "Appearance", icon: "M9 2.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm0 0v13" },
  { id: "shortcuts", label: "Shortcuts", icon: "M6.5 6.5H5a1.5 1.5 0 1 1 1.5-1.5v8A1.5 1.5 0 1 1 5 11.5h8a1.5 1.5 0 1 1-1.5 1.5V5A1.5 1.5 0 1 1 13 6.5Z" },
  { id: "tags", label: "Tags", icon: "M3 3h6l6 6a1.5 1.5 0 0 1 0 2l-4 4a1.5 1.5 0 0 1-2 0L3 9V3Zm3 3h.01" },
  { id: "data", label: "Local data", icon: "M3 8h12m-9 3h.01M3 8l2-4h8l2 4v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z" },
] as const;

type Category = (typeof categories)[number]["id"];

type Props = {
  dialog: RefObject<HTMLDialogElement | null>;
  onClose: () => void;
  shortcuts?: ReactNode;
  tags: ReactNode;
  data: ReactNode;
};

function LanguageControl() {
  const choice = useSyncExternalStore(subscribeLanguage, getLanguagePreference);
  return <label className="settings-field">
    <span>{t("Interface language")}</span>
    <select value={choice} onChange={(event) => setLanguagePreference(event.target.value as LanguagePreference)}>
      <option value="system">{t("Follow System")}</option>
      <option value="en" lang="en">English</option>
      <option value="zh-Hans" lang="zh-Hans">简体中文</option>
    </select>
  </label>;
}

export function SettingsDialog({ dialog, onClose, shortcuts, tags, data }: Props) {
  const [active, setActive] = useState<Category>("general");
  const available = categories.filter(({ id }) => id !== "shortcuts" || shortcuts);
  const panels = { general: <LanguageControl />, appearance: <AppearanceControl />, shortcuts, tags, data };

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + available.length - 1) % available.length; break;
      case "ArrowRight": next = (index + 1) % available.length; break;
      case "Home": next = 0; break;
      case "End": next = available.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const { id } = available[next];
    setActive(id);
    document.getElementById(`settings-tab-${id}`)?.focus();
  }

  return <dialog className="workspace-settings" ref={dialog} aria-labelledby="workspace-settings-heading"
    onCancel={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      onClose();
    }}>
    <header className="settings-header">
      <h2 id="workspace-settings-heading">{t("Settings")}</h2>
      <button type="button" className="secondary" onClick={onClose}>{t("Close")}</button>
    </header>
    <div className="settings-toolbar" role="tablist" aria-label={t("Settings categories")}>
      {available.map(({ id, label, icon }, index) => <button key={id} type="button" role="tab"
        id={`settings-tab-${id}`} aria-controls={`settings-panel-${id}`} aria-selected={active === id}
        tabIndex={active === id ? 0 : -1} onClick={() => setActive(id)} onKeyDown={(event) => navigateTabs(event, index)}>
        <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
        {t(label)}
      </button>)}
    </div>
    <div className="settings-content">
      {available.map(({ id }) => <section key={id} id={`settings-panel-${id}`} role="tabpanel"
        aria-labelledby={`settings-tab-${id}`} hidden={active !== id}>
        {panels[id]}
      </section>)}
    </div>
  </dialog>;
}
