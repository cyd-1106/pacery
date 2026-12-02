import type { Schedule } from "../scheduling/schedule";

export type Area = { id: string; name: string };
export type Heading = { id: string; title: string; projectId: string };

export type ProjectDetails = { title: string; notes: string; areaId: string | null };
export type Project = ProjectDetails & Schedule & {
  id: string;
  paused: boolean;
  progress: { completed: number; total: number };
};
