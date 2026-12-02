import { useEffect, useState } from "react";
import { t } from "../i18n/locale";

type Appearance = "system" | "light" | "dark";
const preferenceKey = "pacery.appearance";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

function preference(): Appearance {
  const stored = localStorage.getItem(preferenceKey);
  return stored === "light" || stored === "dark" ? stored : "system";
}

function applyAppearance() {
  const choice = preference();
  document.documentElement.dataset.theme = choice === "system" ? (systemDark.matches ? "dark" : "light") : choice;
}

export function initializeAppearance() {
  applyAppearance();
  systemDark.addEventListener("change", applyAppearance);
  window.addEventListener("storage", (event) => {
    if (event.key === preferenceKey || event.key === null) applyAppearance();
  });
}

export function AppearanceControl() {
  const [choice, setChoice] = useState(preference);
  useEffect(() => {
    const sync = () => setChoice(preference());
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  return <label className="settings-field appearance">
    <span>{t("Theme")}</span>
    <select value={choice} onChange={(event) => {
      const value = event.target.value as Appearance;
      localStorage.setItem(preferenceKey, value);
      applyAppearance();
      setChoice(value);
    }}>
      <option value="system">{t("Follow System")}</option>
      <option value="light">{t("Light")}</option>
      <option value="dark">{t("Dark")}</option>
    </select>
  </label>;
}
