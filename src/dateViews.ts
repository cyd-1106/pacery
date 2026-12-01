import type { Schedule } from "./ScheduleDialog";
import { calendarFormatter, dayFromFormatter } from "./calendar.ts";

export type TodaySection = "daytime" | "tonight" | "pausedDue";

export function todaySection(dates: Schedule, today: string, paused: boolean): TodaySection | null {
  const due = dates.deadline !== null && dates.deadline <= today;
  if (paused) return due ? "pausedDue" : null;
  if (dates.tonightDate === today) return "tonight";
  return due || (dates.startDate !== null && dates.startDate <= today) ? "daytime" : null;
}

export function historyByDay<T extends { endedAt: string | null; status: string }>(
  records: T[], filter: string, timeZone: string,
) {
  const days = new Map<string, T[]>();
  const time = calendarFormatter(timeZone);
  for (const record of records) {
    if (!record.endedAt || (filter !== "all" && record.status !== filter)) continue;
    const day = dayFromFormatter(new Date(record.endedAt), time);
    const group = days.get(day);
    if (group) group.push(record);
    else days.set(day, [record]);
  }
  return days;
}
