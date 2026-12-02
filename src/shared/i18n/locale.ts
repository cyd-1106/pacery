import { chinese } from "./zh-Hans";

export type LanguagePreference = "system" | "en" | "zh-Hans";
const preferenceKey = "pacery.language";
const changes = new EventTarget();

export function getLanguagePreference(): LanguagePreference {
  const stored = localStorage.getItem(preferenceKey);
  return stored === "en" || stored === "zh-Hans" ? stored : "system";
}

function getLanguage() {
  const choice = getLanguagePreference();
  if (choice !== "system") return choice;
  return /^zh(?:-|$)/i.test(navigator.language) ? "zh-Hans" : "en";
}

let language = getLanguage();

export function currentLanguage() {
  return language;
}

function applyLanguage() {
  language = getLanguage();
  document.documentElement.lang = language;
  changes.dispatchEvent(new Event("change"));
}

export function initializeLanguage() {
  applyLanguage();
  window.addEventListener("languagechange", applyLanguage);
  window.addEventListener("storage", (event) => {
    if (event.key === preferenceKey || event.key === null) applyLanguage();
  });
}

export function subscribeLanguage(listener: () => void) {
  changes.addEventListener("change", listener);
  return () => changes.removeEventListener("change", listener);
}

export function setLanguagePreference(choice: LanguagePreference) {
  localStorage.setItem(preferenceKey, choice);
  applyLanguage();
}

export function t(message: keyof typeof chinese): string {
  return language === "zh-Hans" ? chinese[message] : message;
}

export function format(message: keyof typeof chinese, values: Record<string, string | number>) {
  return t(message).replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

export function localizeMessage(message: string) {
  return Object.prototype.hasOwnProperty.call(chinese, message) ? t(message as keyof typeof chinese) : message;
}

const modifier = /Macintosh/.test(navigator.userAgent) ? "Meta" : "Control";

export function shortcut(keys: string) {
  return `${modifier}+${keys}`;
}
