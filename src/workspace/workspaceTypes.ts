import type { Heading, Project } from "../features/organization/organization";
import type { TagCatalog } from "../features/tags/catalog";
import type { ProjectLog } from "./workspaceProjection";
import type { Task } from "../features/tasks/task";
import type { View } from "./views";

export type LoadStatus = "loading" | "ready" | "error";

export type ArchiveView = "logbook" | "trash";

export type PurgeTarget = { id: string; trashedAt: string };

export type HistoryDirection = "undo" | "redo";

export type BusinessHistory = { revision: number; canUndo: boolean; canRedo: boolean };

export type TaskWrite<T> = { value: T; history: BusinessHistory };

export type TaskWriteWithProjects<T> = TaskWrite<T> & { projects: Project[] };

export type SelectionContext = { view: View; ids: string[]; anchor: string | null; active: string | null };

export type TrashOrigin = { id: string; area: string | null; project: string | null; heading: string | null; available: boolean };

export type TaskProjection = {
  inbox: Task[]; standaloneTasks: Task[]; areaTasks: Task[]; projectTasks: Task[]; archive: Task[] | null;
  projects: Project[]; projectHistory: ProjectLog[] | null;
  headings: Heading[];
};

export type Replay = {
  ids: string[];
  selection: SelectionContext | null;
  projectId: string | null;
  projection: TaskProjection;
};

export type QuickEntryUpdate = { revision: number; projection: TaskProjection; history: BusinessHistory; tags: TagCatalog };
