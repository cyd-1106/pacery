export function localDay(now = new Date(), timeZone?: string): string {
  if (timeZone) {
    return dayFromFormatter(now, calendarFormatter(timeZone));
  }
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function calendarFormatter(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", calendar: "gregory",
  });
}

export function dayFromFormatter(now: Date, formatter: Intl.DateTimeFormat) {
  const parts = formatter.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

export function calendarDate(day: string) {
  return new Date(`${day}T00:00:00.000Z`);
}

export function dayOffset(day: string, days: number): string {
  const date = calendarDate(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function nextMonday(day: string): string {
  const weekday = calendarDate(day).getUTCDay();
  return dayOffset(day, ((8 - weekday) % 7) || 7);
}

export function formatDay(day: string, dateStyle: "full" | "medium" = "medium") {
  return new Intl.DateTimeFormat(undefined, { dateStyle, timeZone: "UTC" }).format(calendarDate(day));
}
