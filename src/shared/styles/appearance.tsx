import { useEffect, useState } from "react";
import { t } from "../i18n/locale";

type Appearance = "system" | "light" | "dark";
const appearanceKey = "pacery.appearance";
const paletteKey = "pacery.palette";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const palettes = [
  { id: "classic", label: "Classic" },
  { id: "harbor", label: "Harbor Blue" },
  { id: "heather", label: "Heather Purple" },
  { id: "pure-white", label: "Pure White" },
] as const;

function readAppearance(): Appearance {
  const stored = localStorage.getItem(appearanceKey);
  return stored === "light" || stored === "dark" ? stored : "system";
}

function readPalette() {
  const stored = localStorage.getItem(paletteKey);
  return palettes.find(({ id }) => id === stored)?.id ?? "classic";
}

function applyAppearance() {
  const choice = readAppearance();
  document.documentElement.dataset.theme = choice === "system" ? (systemDark.matches ? "dark" : "light") : choice;
}

function applyPalette() {
  document.documentElement.dataset.palette = readPalette();
}

function isAppearanceEvent(event: StorageEvent) {
  return event.key === appearanceKey || event.key === paletteKey || event.key === null;
}

export function initializeAppearance() {
  applyAppearance();
  applyPalette();
  systemDark.addEventListener("change", applyAppearance);
  window.addEventListener("storage", (event) => {
    if (!isAppearanceEvent(event)) return;
    applyAppearance();
    applyPalette();
  });
}

export function AppearanceControl() {
  const [appearance, setAppearance] = useState(readAppearance);
  const [palette, setPalette] = useState(readPalette);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!isAppearanceEvent(event)) return;
      setAppearance(readAppearance());
      setPalette(readPalette());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  return <>
    <label className="settings-field appearance">
      <span>{t("Appearance mode")}</span>
      <select value={appearance} onChange={(event) => {
        const value = event.target.value as Appearance;
        localStorage.setItem(appearanceKey, value);
        applyAppearance();
        setAppearance(value);
      }}>
        <option value="system">{t("Follow System")}</option>
        <option value="light">{t("Light")}</option>
        <option value="dark">{t("Dark")}</option>
      </select>
    </label>
    <fieldset className="settings-palettes">
      <legend>{t("Color theme")}</legend>
      <div className="settings-palette-list">
        {palettes.map(({ id, label }) => (
          <label className="settings-palette" key={id}>
            <input type="radio" name="palette" value={id} checked={palette === id} onChange={() => {
              localStorage.setItem(paletteKey, id);
              applyPalette();
              setPalette(id);
            }} />
            <span>{t(label)}</span>
            <span className="settings-palette-swatch" data-palette-preview={id} aria-hidden="true" />
          </label>
        ))}
      </div>
    </fieldset>
  </>;
}
