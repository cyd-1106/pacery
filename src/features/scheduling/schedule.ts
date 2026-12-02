export type Schedule = { startDate: string | null; deadline: string | null; tonightDate: string | null };
export type DateField = "startDate" | "deadline";
export type ScheduleTarget = { kind: "task" | "project"; id: string; title: string; dates: Schedule };
export type ScheduleResult = { status: "saved" | "invalidDate" } | { status: "changed"; dates: Schedule };

export function readSchedule({ startDate, deadline, tonightDate }: Schedule): Schedule {
  return { startDate, deadline, tonightDate };
}

export function dateConflict({ startDate, deadline }: Schedule) {
  return Boolean(startDate && deadline && startDate > deadline);
}
