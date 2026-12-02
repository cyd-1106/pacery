import type { Schedule } from "../scheduling/schedule";

export type ChecklistItem = { id: string; text: string; done: boolean };

export type Task = Schedule & {
  id: string;
  title: string;
  notes: string;
  status: "pending" | "completed" | "canceled";
  endedAt: string | null;
  trashedAt: string | null;
  checklist: ChecklistItem[];
  areaId: string | null;
  projectId: string | null;
  headingId: string | null;
  standalone: boolean;
  paused: boolean;
};
