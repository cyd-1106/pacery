import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { Area, Heading, Project } from "../features/organization/organization";
import type { ArchivedContainers, ContainerWorkspace } from "../features/organization/ContainerArchive";
import type { TagCatalog } from "../features/tags/catalog";
import type { ProjectLog } from "./workspaceProjection";
import type { Task } from "../features/tasks/task";
import type { ArchiveView, BusinessHistory, LoadStatus, QuickEntryUpdate, TaskProjection, TaskWrite, TaskWriteWithProjects, TrashOrigin } from "./workspaceTypes";
import type { View } from "./views";

const initialBusinessHistory: BusinessHistory = { revision: 0, canUndo: false, canRedo: false };

export type QuickEntryReadStamp = { tasks: number; projects: number };

export function useWorkspaceData(view: View, today: string) {
  const [businessHistory, setBusinessHistory] = useState(initialBusinessHistory);
  const historyVersion = useRef(initialBusinessHistory.revision);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [tagCatalog, setTagCatalog] = useState<TagCatalog>({ tags: [], memberships: [] });
  const [tagError, setTagError] = useState(false);
  const tagRead = useRef(0);
  const [todayOrder, setTodayOrder] = useState<{ day: string; entries: string[] } | null>(null);
  const [todayOrderError, setTodayOrderError] = useState(false);
  const [orderAttempt, setOrderAttempt] = useState(0);
  const [areas, setAreas] = useState<Area[]>([]);
  const [areaStatus, setAreaStatus] = useState<LoadStatus>("loading");
  const [areaLoadAttempt, setAreaLoadAttempt] = useState(0);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectStatus, setProjectStatus] = useState<LoadStatus>("loading");
  const [projectLoadAttempt, setProjectLoadAttempt] = useState(0);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [headingStatus, setHeadingStatus] = useState<LoadStatus>("loading");
  const [headingLoadAttempt, setHeadingLoadAttempt] = useState(0);
  const [projectHistory, setProjectHistory] = useState<ProjectLog[]>([]);
  const [archived, setArchived] = useState<ArchivedContainers | null>(null);
  const [containerArchiveError, setContainerArchiveError] = useState("");
  const [containerArchiveStatus, setContainerArchiveStatus] = useState<LoadStatus>("loading");
  const [history, setHistory] = useState<Task[]>([]);
  const [trashOrigins, setTrashOrigins] = useState(new Map<string, TrashOrigin>());
  const [historyStatus, setHistoryStatus] = useState<LoadStatus>("loading");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const historyRead = useRef(0);
  const activeRead = useRef(0);
  const areaRead = useRef(0);
  const projectRead = useRef(0);
  const headingRead = useRef(0);
  const containerArchiveRead = useRef(0);

  useEffect(() => {
    if (view !== "today") return;
    let active = true;
    setTodayOrderError(false);
    void invoke<string[]>("get_today_order", { day: today }).then((entries) => {
      if (active) setTodayOrder({ day: today, entries });
    }).catch(() => {
      if (active) setTodayOrderError(true);
    });
    return () => { active = false; };
  }, [view, today, businessHistory.revision, orderAttempt]);

  useEffect(() => {
    const read = ++activeRead.current;
    invoke<Task[]>("list_active_tasks")
      .then((result) => {
        if (activeRead.current === read) {
          setTasks(result);
          setStatus("ready");
        }
      })
      .catch(() => {
        if (activeRead.current === read) setStatus("error");
      });
    return () => {
      if (activeRead.current === read) activeRead.current++;
    };
  }, [loadAttempt]);

  useEffect(() => {
    const read = ++areaRead.current;
    void invoke<Area[]>("list_areas").then((result) => {
      if (areaRead.current === read) {
        setAreas(result);
        setAreaStatus("ready");
      }
    }).catch(() => {
      if (areaRead.current === read) setAreaStatus("error");
    });
    return () => { if (areaRead.current === read) areaRead.current++; };
  }, [areaLoadAttempt]);

  useEffect(() => {
    const read = ++projectRead.current;
    void invoke<Project[]>("list_projects").then((result) => {
      if (projectRead.current === read) {
        setProjects(result);
        setProjectStatus("ready");
      }
    }).catch(() => {
      if (projectRead.current === read) setProjectStatus("error");
    });
    return () => { if (projectRead.current === read) projectRead.current++; };
  }, [projectLoadAttempt]);

  useEffect(() => {
    const read = ++headingRead.current;
    void invoke<Heading[]>("list_headings").then((result) => {
      if (headingRead.current === read) {
        setHeadings(result);
        setHeadingStatus("ready");
      }
    }).catch(() => {
      if (headingRead.current === read) setHeadingStatus("error");
    });
    return () => { if (headingRead.current === read) headingRead.current++; };
  }, [headingLoadAttempt]);

  useEffect(() => {
    let active = true;
    void invoke<BusinessHistory>("task_history_state").then((history) => {
      if (active) updateBusinessHistory(history);
    }).catch(() => {
      // Writes also return the current history state.
    });
    return () => { active = false; };
  }, [loadAttempt]);

  async function loadArchive(target: ArchiveView) {
    const read = ++historyRead.current;
    setHistoryStatus("loading");
    try {
      if (target === "logbook") {
        const result = await invoke<{ tasks: Task[]; projects: ProjectLog[] }>("list_logbook");
        if (historyRead.current === read) {
          setHistory(result.tasks);
          setProjectHistory(result.projects);
          setHistoryStatus("ready");
        }
      } else {
        const [tasks, origins] = await Promise.all([
          invoke<Task[]>("list_trash"),
          invoke<TrashOrigin[]>("list_trash_origins").catch(() => []),
        ]);
        if (historyRead.current === read) {
          setHistory(tasks);
          setProjectHistory([]);
          setTrashOrigins(new Map(origins.map((origin) => [origin.id, origin])));
          setHistoryStatus("ready");
        }
      }
    } catch {
      if (historyRead.current === read) setHistoryStatus("error");
    }
  }

  async function loadContainerArchive() {
    const read = ++containerArchiveRead.current;
    setContainerArchiveStatus("loading");
    setContainerArchiveError("");
    try {
      const result = await invoke<ArchivedContainers>("list_archived_containers");
      if (containerArchiveRead.current === read) {
        setArchived(result);
        setContainerArchiveStatus("ready");
      }
    } catch {
      if (containerArchiveRead.current === read) setContainerArchiveStatus("error");
    }
  }

  function applyContainerWorkspace(workspace: ContainerWorkspace<Task>) {
    activeRead.current++;
    areaRead.current++;
    projectRead.current++;
    headingRead.current++;
    containerArchiveRead.current++;
    setTasks(workspace.tasks);
    setStatus("ready");
    setAreas(workspace.areas);
    setAreaStatus("ready");
    setProjects(workspace.projects);
    setProjectStatus("ready");
    setHeadings(workspace.headings);
    setHeadingStatus("ready");
    setArchived(workspace.archived);
    setContainerArchiveStatus("ready");
  }

  async function refreshTags() {
    const read = ++tagRead.current;
    try {
      const catalog = await invoke<TagCatalog>("list_tags");
      if (read === tagRead.current) {
        setTagCatalog(catalog);
        setTagError(false);
        return catalog;
      }
    } catch {
      if (read === tagRead.current) setTagError(true);
    }
    return null;
  }

  useEffect(() => { void refreshTags(); }, [loadAttempt]);

  function updateBusinessHistory(next: BusinessHistory) {
    if (next.revision < historyVersion.current) return;
    historyVersion.current = next.revision;
    setBusinessHistory(next);
  }

  function applyProjects(result: Project[]) {
    projectRead.current++;
    setProjects(result);
    setProjectStatus("ready");
  }

  function applyTaskProjection(projection: TaskProjection) {
    activeRead.current++;
    headingRead.current++;
    const activeTasks = [...projection.inbox, ...projection.standaloneTasks, ...projection.areaTasks, ...projection.projectTasks];
    setTasks(activeTasks);
    setStatus("ready");
    applyProjects(projection.projects);
    setHeadings(projection.headings);
    setHeadingStatus("ready");
    if (projection.archive) {
      historyRead.current++;
      setHistory(projection.archive);
      setHistoryStatus("ready");
    }
    if (projection.projectHistory) setProjectHistory(projection.projectHistory);
    return activeTasks;
  }

  function applyProjectionReceipt({ value, history }: TaskWrite<TaskProjection>) {
    const activeTasks = applyTaskProjection(value);
    updateBusinessHistory(history);
    return activeTasks;
  }

  function applyLifecycleReceipt(
    { value, history, projects }: TaskWriteWithProjects<Task[]>,
    removed: ReadonlySet<string>,
    activeView: boolean,
    restoring: boolean,
  ) {
    updateBusinessHistory(history);
    applyProjects(projects);
    const clearTasks = (tasks: Task[]) => tasks.filter(({ id }) => !removed.has(id));
    if (activeView) setTasks(clearTasks);
    else setHistory(clearTasks);
    if (restoring && value.some(({ status }) => status === "pending")) {
      setStatus("loading");
      setLoadAttempt((attempt) => attempt + 1);
    }
  }

  function applyTags(catalog: TagCatalog) {
    tagRead.current++;
    setTagCatalog(catalog);
    setTagError(false);
  }

  function invalidateHistoryRead() {
    historyRead.current++;
  }

  function reloadWorkspaceAfterRestore() {
    activeRead.current++;
    historyRead.current++;
    areaRead.current++;
    projectRead.current++;
    headingRead.current++;
    containerArchiveRead.current++;
    setBusinessHistory((current) => ({ ...current, canUndo: false, canRedo: false }));
    setTasks([]);
    setTodayOrder(null);
    setAreas([]);
    setAreaStatus("loading");
    setAreaLoadAttempt((attempt) => attempt + 1);
    setProjects([]);
    setProjectStatus("loading");
    setProjectLoadAttempt((attempt) => attempt + 1);
    setHeadings([]);
    setHeadingStatus("loading");
    setHeadingLoadAttempt((attempt) => attempt + 1);
    setHistory([]);
    setProjectHistory([]);
    setStatus("loading");
    setLoadAttempt((attempt) => attempt + 1);
  }

  function readQuickEntryStamp(): QuickEntryReadStamp {
    return { tasks: activeRead.current, projects: projectRead.current };
  }

  function applyQuickEntrySnapshot(update: QuickEntryUpdate, stamp: QuickEntryReadStamp) {
    if (activeRead.current !== stamp.tasks || projectRead.current !== stamp.projects
      || update.history.revision < historyVersion.current) return false;
    applyTaskProjection(update.projection);
    applyTags(update.tags);
    updateBusinessHistory(update.history);
    return true;
  }

  return {
    tasks, setTasks, status, setStatus, setLoadAttempt,
    areas, setAreas, areaStatus, setAreaStatus, setAreaLoadAttempt,
    projects, setProjects, projectStatus, setProjectStatus, setProjectLoadAttempt,
    headings, setHeadings, headingStatus, setHeadingStatus, setHeadingLoadAttempt,
    history, setHistory, projectHistory, historyStatus, invalidateHistoryRead, trashOrigins,
    todayOrder, setTodayOrder, todayOrderError, setOrderAttempt,
    tagCatalog, tagError, refreshTags, applyTags,
    businessHistory, updateBusinessHistory, applyProjects, applyProjectionReceipt, applyLifecycleReceipt,
    archived, containerArchiveStatus, containerArchiveError, setContainerArchiveError, loadArchive, loadContainerArchive, applyContainerWorkspace,
    reloadWorkspaceAfterRestore, readQuickEntryStamp, applyQuickEntrySnapshot,
  };
}
