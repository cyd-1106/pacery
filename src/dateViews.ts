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

export function applyDayOrder<T extends { key: string }>(rows: T[], entries: string[]): T[] {
  const rank = new Map(entries.map((key, index) => [key, index]));
  return [...rows].sort((left, right) =>
    (rank.get(left.key) ?? entries.length) - (rank.get(right.key) ?? entries.length));
}

export function stepSelection<T extends { key: string }>(
  rows: T[], moved: ReadonlySet<string>, direction: "up" | "down",
): T[] {
  const next = [...rows];
  if (direction === "down") next.reverse();
  for (let index = 1; index < next.length; index++) {
    if (moved.has(next[index].key) && !moved.has(next[index - 1].key)) {
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
    }
  }
  return direction === "down" ? next.reverse() : next;
}

export function isAnytime(dates: Schedule, today: string, paused: boolean, organized = true) {
  return organized && !paused && (dates.startDate === null || dates.startDate <= today);
}

export function startsTomorrow(dates: Schedule, tomorrow: string, paused: boolean) {
  return !paused && dates.startDate === tomorrow;
}

export function byDeadline<T extends Schedule>(left: T, right: T) {
  return (left.deadline ?? "").localeCompare(right.deadline ?? "");
}

export type UpcomingNode = { day: string; start: boolean; due: boolean };

export function upcomingNodes(dates: Schedule, today: string, paused: boolean): UpcomingNode[] {
  const start = !paused && dates.startDate && dates.startDate > today ? dates.startDate : null;
  const deadline = dates.deadline && dates.deadline > today ? dates.deadline : null;
  if (start && start === deadline) return [{ day: start, start: true, due: true }];
  const nodes: UpcomingNode[] = [];
  if (start) nodes.push({ day: start, start: true, due: false });
  if (deadline) nodes.push({ day: deadline, start: false, due: true });
  return nodes;
}
