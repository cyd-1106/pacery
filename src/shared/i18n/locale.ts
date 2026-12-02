import { chinese } from "./zh-Hans";

export const language = /^zh(?:-|$)/i.test(navigator.language) ? "zh-Hans" : "en";
const useChinese = language === "zh-Hans";

export function t(message: keyof typeof chinese): string {
  return useChinese ? chinese[message] : message;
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
