import type { ChecklistItem } from "../Checklist";
import type { Heading } from "../HeadingDeleteDialog";
import type { Project } from "../ProjectDialog";
import type { TagTarget } from "../features/tags/catalog";
import { applyDayOrder, byDeadline, historyByDay, isAnytime, startsTomorrow, todaySection, upcomingNodes } from "../features/scheduling/dateViews.ts";
import type { TodaySection, UpcomingNode } from "../features/scheduling/dateViews.ts";
import type { Schedule } from "../features/scheduling/ScheduleDialog";
import type { View } from "./views";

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

export type TodayRow = { key: string; kind: "task"; item: Task } | { key: string; kind: "project"; item: Project };

export type UpcomingRow = TodayRow & UpcomingNode;

export type HistoryFilter = "completed" | "canceled" | "all";

export type ProjectLog = {
  id: string;
  title: string;
  status: "completed" | "canceled";
  endedAt: string;
  canReopen: boolean;
};

const todaySections: TodaySection[] = ["daytime", "tonight", "pausedDue"];

type ActiveView = {
  view: View;
  today: string;
  tomorrow: string;
  tagId: string | null;
  areaId: string | null;
  projectId: string | null;
  projects: Project[];
};

type WorkspaceProjectionInput = ActiveView & {
  activeView: boolean;
  hasProject: boolean;
  projectHeadings: Heading[];
  tasks: Task[];
  history: Task[];
  projectHistory: ProjectLog[];
  historyFilter: HistoryFilter;
  timeZone: string;
  orderForDay: string[] | null;
  groupToday: boolean;
  upcomingCaptureDay: string;
  matchesTags: (kind: TagTarget["kind"], id: string) => boolean;
};

export function taskPaused(task: Task, availableProjects: Project[]) {
  return task.paused || availableProjects.some((item) => item.id === task.projectId && item.paused);
}

export function groupProjectTasks(tasks: Task[], headings: Heading[]) {
  const ungrouped = { heading: null, tasks: [] as Task[] };
  const groups = headings.map((heading) => ({ heading, tasks: [] as Task[] }));
  const byId = new Map(groups.map((group) => [group.heading.id, group.tasks]));
  for (const task of tasks) {
    const group = task.headingId ? byId.get(task.headingId) : undefined;
    (group ?? ungrouped.tasks).push(task);
  }
  return [ungrouped, ...groups];
}

export function matchesActiveView(task: Task, { view, today, tomorrow, tagId, areaId, projectId, projects }: ActiveView) {
  if (tagId) return true;
  if (view === "today") return todaySection(task, today, taskPaused(task, projects)) !== null;
  if (view === "anytime") return isAnytime(task, today, taskPaused(task, projects),
    task.standalone || task.areaId !== null || task.projectId !== null);
  if (view === "someday") return task.paused;
  if (view === "tomorrow") return startsTomorrow(task, tomorrow, taskPaused(task, projects));
  if (view === "deadlines") return task.deadline !== null;
  if (view === "upcoming") return upcomingNodes(task, today, taskPaused(task, projects)).length > 0;
  if (view === "all-projects") return false;
  return task.areaId === areaId && task.projectId === projectId && !task.standalone;
}

export function projectWorkspace(context: WorkspaceProjectionInput) {
  const {
    view, today, projects, activeView, hasProject, projectHeadings, tasks, history, projectHistory,
    historyFilter, timeZone, orderForDay, groupToday, upcomingCaptureDay, matchesTags,
  } = context;
  const historyDays = view === "logbook"
    ? historyByDay([...history, ...projectHistory].sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? "")), historyFilter, timeZone)
    : new Map<string, (Task | ProjectLog)[]>();
  const unfilteredTasksInView = activeView ? tasks.filter((task) => matchesActiveView(task, context)) : [];
  const activeTasksInView = unfilteredTasksInView.filter((task) => matchesTags("task", task.id));
  const projectGroups = hasProject ? groupProjectTasks(activeTasksInView, projectHeadings) : [];
  const dayRows = view === "today" ? applyDayOrder<TodayRow>([
    ...projects.filter((item) => todaySection(item, today, item.paused)).map((item): TodayRow => ({ key: `project:${item.id}`, kind: "project", item })),
    ...unfilteredTasksInView.map((item): TodayRow => ({ key: `task:${item.id}`, kind: "task", item })),
  ], orderForDay ?? []) : [];
  const dayGroups = todaySections.map((id) => {
    const groups = new Map<string | null, TodayRow[]>();
    for (const row of dayRows) {
      const paused = row.kind === "project" ? row.item.paused : taskPaused(row.item, projects);
      if (todaySection(row.item, today, paused) !== id || !matchesTags(row.kind, row.item.id)) continue;
      const owner = !groupToday ? null : row.kind === "project" ? row.item.id : row.item.projectId;
      const group = groups.get(owner);
      if (group) group.push(row);
      else groups.set(owner, [row]);
    }
    return { id, groups };
  });
  const todayGroupByTask = new Map<string, TodayRow[]>();
  for (const { groups } of dayGroups) {
    for (const rows of groups.values()) {
      for (const row of rows) {
        if (row.kind === "task") todayGroupByTask.set(row.item.id, rows);
      }
    }
  }
  const upcomingGroups = new Map<string, UpcomingRow[]>();
  const upcomingTaskDays = new Map<string, string>();
  if (view === "upcoming") {
    const rows: TodayRow[] = [
      ...projects.filter((item) => matchesTags("project", item.id)).map((item): TodayRow => ({ key: `project:${item.id}`, kind: "project", item })),
      ...activeTasksInView.map((item): TodayRow => ({ key: `task:${item.id}`, kind: "task", item })),
    ];
    upcomingGroups.set(upcomingCaptureDay, []);
    for (const row of rows) {
      const paused = row.kind === "project" ? row.item.paused : taskPaused(row.item, projects);
      for (const node of upcomingNodes(row.item, today, paused)) {
        const dateRows = upcomingGroups.get(node.day) ?? [];
        dateRows.push({ ...row, ...node });
        upcomingGroups.set(node.day, dateRows);
      }
    }
  }
  const upcomingDates = [...upcomingGroups.keys()].sort();
  const upcomingTasks: Task[] = [];
  for (const day of upcomingDates) {
    for (const row of upcomingGroups.get(day) ?? []) {
      if (row.kind === "task" && !upcomingTaskDays.has(row.item.id)) {
        upcomingTaskDays.set(row.item.id, day);
        upcomingTasks.push(row.item);
      }
    }
  }
  const visibleTasks = activeView ? hasProject ? projectGroups.flatMap((group) => group.tasks)
    : view === "today" ? dayGroups.flatMap(({ groups }) => Array.from(groups.values()).flat()
      .flatMap((row) => row.kind === "task" ? [row.item] : []))
      : view === "upcoming" ? upcomingTasks
        : view === "deadlines" ? [...activeTasksInView].sort(byDeadline) : activeTasksInView
    : view === "trash" ? history : Array.from(historyDays.values()).flat().filter((entry): entry is Task => !("canReopen" in entry));
  const visibleIds = visibleTasks.map(({ id }) => id);
  return {
    historyDays, projectGroups, dayRows, dayGroups, todayGroupByTask,
    upcomingGroups, upcomingTaskDays, upcomingDates, visibleTasks, visibleIds,
  };
}
