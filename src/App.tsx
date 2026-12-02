import { format, localizeMessage, shortcut, t } from "./shared/i18n/locale";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ActionDisclosure, closeActionDisclosure } from "./ActionDisclosure";
import { AreaNameDialog, NameDialog } from "./AreaNameDialog";
import type { Area } from "./AreaNameDialog";
import { Checklist } from "./Checklist";
import type { ChecklistHistory, ChecklistItem } from "./Checklist";
import { ContainerArchiveDialog, ContainerArchiveList } from "./ContainerArchive";
import type { ArchivedContainers, ContainerTarget, ContainerWorkspace } from "./ContainerArchive";
import { DataTools } from "./features/data-tools/DataTools";
import { HeadingDeleteDialog } from "./HeadingDeleteDialog";
import type { Heading } from "./HeadingDeleteDialog";
import { ProjectDialog } from "./ProjectDialog";
import type { Project } from "./ProjectDialog";
import { dateConflict, DateActions, readSchedule, ScheduleDialog } from "./features/scheduling/ScheduleDialog";
import type { DateField, Schedule, ScheduleResult, ScheduleTarget } from "./features/scheduling/ScheduleDialog";
import { ProjectEndDialog } from "./ProjectEndDialog";
import type { ProjectEndTarget } from "./ProjectEndDialog";
import { destinationKey, moveChoices, PointerDropPreview, TaskDragPreview, TaskMoveDialog, todayOrderDestination, useTaskDrag } from "./TaskMove";
import type { Destination, DragPreview, MoveOption, Placement } from "./TaskMove";
import { emptySelection, selectRow, selectionAfterRemoval, selectionAfterReplay } from "./selection";
import type { Selection } from "./selection";
import { dayOffset, formatDay } from "./features/scheduling/calendar";
import { TagDialog, tagTargetKey } from "./Tags";
import type { TagCatalog, TagEdit, TagTarget } from "./Tags";
import { checklistProgress, noteLinks, TaskReadPreview } from "./TaskReadPreview";
import type { TaskContentSection } from "./TaskReadPreview";
import { QuickFind } from "./features/search/QuickFind";
import type { SearchHit } from "./features/search/QuickFind";
import { QuickEntryShortcutDialog, useQuickEntryShortcut } from "./features/quick-entry/QuickEntryShortcut";
import type { ShortcutStatus } from "./features/quick-entry/QuickEntryShortcut";
import { applyDayOrder, byDeadline, historyByDay, isAnytime, startsTomorrow, stepSelection, todaySection, upcomingNodes } from "./features/scheduling/dateViews";
import type { TodaySection, UpcomingNode } from "./features/scheduling/dateViews";
import { useLocalCalendar } from "./features/scheduling/useLocalCalendar";
import { AppearanceControl } from "./appearance";
import { VirtualTaskList } from "./VirtualTaskList";
import "./App.css";

type Task = Schedule & {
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
type TodayRow = { key: string; kind: "task"; item: Task } | { key: string; kind: "project"; item: Project };
type CaptureTarget = MoveOption & { day: string | null };
type CaptureDraft = { id: string; target: CaptureTarget };
const inboxCapture: CaptureTarget = { destination: { kind: "inbox" }, day: null, label: t("Inbox") };

function standaloneCapture(day: string | null): CaptureTarget {
  return { destination: { kind: "standalone" }, day, label: t("Standalone tasks") };
}
type UpcomingRow = TodayRow & UpcomingNode;
type ScheduleOptions = { initialStart?: string; moveStart?: boolean; switchField?: boolean; inline?: boolean };
type UpcomingDragSource = { id: string; row: UpcomingRow; field: DateField; trigger: HTMLElement };
type LoadStatus = "loading" | "ready" | "error";
type ArchiveView = "logbook" | "trash";
type View = keyof typeof viewTitle | `area:${string}` | `project:${string}` | `tag:${string}`;
type SelectionCommand = {
  key: string; label: string; run: (trigger: HTMLButtonElement) => void; disabled: boolean; danger: boolean;
};
type TaskAction = "complete" | "cancel" | "restore" | "trash" | "restoreFromTrash";
type HistoryFilter = "completed" | "canceled" | "all";
type SearchContext = {
  view: View; top: number; selection: Selection; tagIds: string[]; historyFilter: HistoryFilter; focus: HTMLElement | null;
};
type ResolvedSearchHit = SearchHit & { task?: Task };
type FindFocus ={ view: View; id: string; detail?: { taskId: string; section: TaskContentSection } };
type PurgeTarget = { id: string; trashedAt: string };
type HistoryDirection = "undo" | "redo";
type WorkspaceMenuAction = "workspace-new" | "workspace-find" | "workspace-go" | "workspace-help" |
  "workspace-complete" | "workspace-move" | "workspace-trash";
type BusinessHistory = { revision: number; canUndo: boolean; canRedo: boolean };
type TaskWrite<T> = { value: T; history: BusinessHistory };
type TaskWriteWithProjects<T> = TaskWrite<T> & { projects: Project[] };
type SelectionContext = { view: View; ids: string[]; anchor: string | null; active: string | null };
type TrashOrigin = { id: string; area: string | null; project: string | null; heading: string | null; available: boolean };
type Outcome = { message: string; visible: boolean };
type ProjectLog = { id: string; title: string; status: "completed" | "canceled"; endedAt: string; canReopen: boolean };
type TaskProjection = {
  inbox: Task[]; standaloneTasks: Task[]; areaTasks: Task[]; projectTasks: Task[]; archive: Task[] | null;
  projects: Project[]; projectHistory: ProjectLog[] | null;
  headings: Heading[];
};
type Replay = {
  ids: string[];
  selection: SelectionContext | null;
  projectId: string | null;
  projection: TaskProjection;
};
type QuickEntryUpdate = { revision: number; projection: TaskProjection; history: BusinessHistory; tags: TagCatalog };
const quickEntryAvailable = isTauri() && /Macintosh/.test(navigator.userAgent);
const initialBusinessHistory: BusinessHistory = { revision: 0, canUndo: false, canRedo: false };
const viewTitle = {
  inbox: t("Inbox"), today: t("Today"), anytime: t("Anytime"), someday: t("Someday"), upcoming: t("Upcoming"),
  tomorrow: t("Tomorrow"), deadlines: t("Deadlines"), "all-projects": t("All Projects"),
  logbook: t("Logbook"), trash: t("Trash"), archive: t("Archive"),
};
const viewChoices = (Object.keys(viewTitle) as (keyof typeof viewTitle)[]).map((id) => ({ id, title: viewTitle[id] }));

function isBuiltIn(view: string): view is keyof typeof viewTitle {
  return Object.prototype.hasOwnProperty.call(viewTitle, view);
}

const lastViewKey = "pacery.lastView";
const denseTaskListSize = 160;

function readExpandedAreas(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem("pacery.expandedAreas") ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function initialView(): View {
  const saved = localStorage.getItem(lastViewKey);
  if (saved === null) return "inbox";
  if (saved && isBuiltIn(saved)) return saved;
  if (saved?.startsWith("area:") && saved.length > 5) return `area:${saved.slice(5)}`;
  if (saved?.startsWith("project:") && saved.length > 8) return `project:${saved.slice(8)}`;
  return "today";
}

function isTextControl(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest("input, textarea, select, [contenteditable]"));
}

const todaySections: { id: TodaySection; title: string }[] = [
  { id: "daytime", title: t("Daytime") },
  { id: "tonight", title: t("Tonight") },
  { id: "pausedDue", title: t("Paused but due") },
];

function Deadline({ day, today }: { day: string; today: string }) {
  return <time className="task-deadline" dateTime={day} data-overdue={day < today || undefined}>
    {day < today ? t("Overdue") : t("Due")} {formatDay(day)}
  </time>;
}

const deadlineDragHint = t("Use the deadline action to change this date.");

function UpcomingDragPreview({ preview }: { preview: DragPreview<UpcomingDragSource> }) {
  const { row, field } = preview.source;
  const day = preview.target?.key;
  const reason = field === "deadline" ? deadlineDragHint : preview.target?.reason ?? (day ? null : t("Drop on a date"));
  return <PointerDropPreview preview={preview} reason={reason}>
    <strong>{row.item.title}</strong>
    {field === "startDate" && <>
      <span>{day ? `${formatDay(row.day)} → ${formatDay(day)}` : format("Start {date}", { date: formatDay(row.day) })}</span>
      {row.item.deadline && <span>{format("Deadline stays {date}", { date: formatDay(row.item.deadline) })}</span>}
      {day && dateConflict({ ...row.item, startDate: day }) && <span>{t("Start is later than the deadline.")}</span>}
    </>}
  </PointerDropPreview>;
}

function groupProjectTasks(tasks: Task[], headings: Heading[]) {
  const ungrouped = { heading: null, tasks: [] as Task[] };
  const groups = headings.map((heading) => ({ heading, tasks: [] as Task[] }));
  const byId = new Map(groups.map((group) => [group.heading.id, group.tasks]));
  for (const task of tasks) {
    const group = task.headingId ? byId.get(task.headingId) : undefined;
    (group ?? ungrouped.tasks).push(task);
  }
  return [ungrouped, ...groups];
}

function taskDestination(task: Task): Destination {
  if (task.projectId) return { kind: "project", id: task.projectId, headingId: task.headingId };
  if (task.areaId) return { kind: "area", id: task.areaId };
  return { kind: task.standalone ? "standalone" : "inbox" };
}

function addOrderReplacements(replacements: Map<string, string>, before: TodayRow[], after: TodayRow[]) {
  after.forEach((row, index) => {
    if (row !== before[index]) replacements.set(before[index].key, row.key);
  });
}

function App() {
  const { day: today, timeZone } = useLocalCalendar();
  const [businessHistory, setBusinessHistory] = useState(initialBusinessHistory);
  const historyVersion = useRef(initialBusinessHistory.revision);
  const quickEntryVersion = useRef(0);
  const quickEntryReading = useRef(false);
  const [selection, setSelection] = useState(emptySelection);
  const [selectionMenuOpen, setSelectionMenuOpen] = useState(false);
  const selectionMenu = useRef<HTMLDialogElement>(null);
  const selectionMenuTrigger = useRef<HTMLButtonElement | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [view, setView] = useState(initialView);
  const [quickEntryShortcut, setQuickEntryShortcut] = useQuickEntryShortcut(quickEntryAvailable);
  const [workspaceSettingsOpen, setWorkspaceSettingsOpen] = useState(false);
  const workspaceSettings = useRef<HTMLDialogElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [shortcutSettings, setShortcutSettings] = useState<"workspace" | "capture" | null>(null);
  const shortcutSettingsTrigger = useRef<HTMLButtonElement | null>(null);
  const [compactNavOpen, setCompactNavOpen] = useState(false);
  const compactNav = useRef<HTMLDivElement>(null);
  const compactNavToggle = useRef<HTMLButtonElement>(null);
  const [tagCatalog, setTagCatalog] = useState<TagCatalog>({ tags: [], memberships: [] });
  const [tagError, setTagError] = useState(false);
  const [tagFiltersByView, setTagFiltersByView] = useState<Partial<Record<View, string[]>>>({});
  const [revealedTask, setRevealedTask] = useState<{ view: View; id: string } | null>(null);
  const tagBack = useRef<View>("inbox");
  const [tagDialog, setTagDialog] = useState<{ mode: "manage" | "assign"; tasks: TagTarget[]; projects: string[] } | null>(null);
  const tagTrigger = useRef<HTMLElement | null>(null);
  const tagRead = useRef(0);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [viewMenuOnly, setViewMenuOnly] = useState(false);
  const [keyboardHelpOpen, setKeyboardHelpOpen] = useState(false);
  const keyboardHelp = useRef<HTMLDialogElement>(null);
  const keyboardHelpTrigger = useRef<HTMLElement | null>(null);
  const viewMenuTrigger = useRef<HTMLElement | null>(null);
  const [recentViews, setRecentViews] = useState<string[]>([]);
  const [findFocus, setFindFocus] = useState<FindFocus | null>(null);
  const [searchReturn, setSearchReturn] = useState<SearchContext | null>(null);
  const [returningToSearchOrigin, setReturningToSearchOrigin] = useState<SearchContext | null>(null);
  const page = useRef<HTMLElement>(null);
  const [upcomingDay, setUpcomingDay] = useState<string | null>(null);
  const upcomingFocusNode = useRef<{ id: string; day: string } | null>(null);
  const [jumpDate, setJumpDate] = useState<string | null>(null);
  const [groupToday, setGroupToday] = useState(false);
  const [selectedTodayProject, setSelectedTodayProject] = useState<string | null>(null);
  const [todayOrder, setTodayOrder] = useState<{ day: string; entries: string[] } | null>(null);
  const [todayOrderError, setTodayOrderError] = useState(false);
  const [orderAttempt, setOrderAttempt] = useState(0);
  const [areas, setAreas] = useState<Area[]>([]);
  const [expandedAreas, setExpandedAreas] = useState(readExpandedAreas);
  const [areaStatus, setAreaStatus] = useState<LoadStatus>("loading");
  const [areaLoadAttempt, setAreaLoadAttempt] = useState(0);
  const [areaEditor, setAreaEditor] = useState<Area | "new" | null>(null);
  const [areaMoving, setAreaMoving] = useState(false);
  const [areaError, setAreaError] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectStatus, setProjectStatus] = useState<LoadStatus>("loading");
  const [projectLoadAttempt, setProjectLoadAttempt] = useState(0);
  const [projectEditor, setProjectEditor] = useState<{ project: Project | null; defaultArea: string | null } | null>(null);
  const [projectWorking, setProjectWorking] = useState(false);
  const [projectError, setProjectError] = useState("");
  const [pauseTargets, setPauseTargets] = useState<Task[] | null>(null);
  const [pauseError, setPauseError] = useState("");
  const [scheduleEditor, setScheduleEditor] = useState<({ target: ScheduleTarget; field: DateField; tasks?: Task[] } & ScheduleOptions) | null>(null);
  const scheduleTrigger = useRef<HTMLElement | null>(null);
  const scheduleReturn = useRef<{ trigger: HTMLElement | null; target?: ScheduleTarget } | null>(null);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [headingStatus, setHeadingStatus] = useState<LoadStatus>("loading");
  const [headingLoadAttempt, setHeadingLoadAttempt] = useState(0);
  const [headingEditor, setHeadingEditor] = useState<Heading | "new" | null>(null);
  const [deletingHeading, setDeletingHeading] = useState<Heading | null>(null);
  const [headingWorking, setHeadingWorking] = useState(false);
  const [headingError, setHeadingError] = useState("");
  const [captureHeadingId, setCaptureHeadingId] = useState<string | null>(null);
  const [movingTasks, setMovingTasks] = useState<Task[] | null>(null);
  const [endingProject, setEndingProject] = useState<ProjectEndTarget | null>(null);
  const [projectHistory, setProjectHistory] = useState<ProjectLog[]>([]);
  const [archivingContainer, setArchivingContainer] = useState<ContainerTarget | null>(null);
  const [archived, setArchived] = useState<ArchivedContainers | null>(null);
  const [containerArchiveStatus, setContainerArchiveStatus] = useState<LoadStatus>("loading");
  const [containerArchiveError, setContainerArchiveError] = useState("");
  const [restoringContainer, setRestoringContainer] = useState<string | null>(null);
  const [history, setHistory] = useState<Task[]>([]);
  const [trashOrigins, setTrashOrigins] = useState(new Map<string, TrashOrigin>());
  const [historyStatus, setHistoryStatus] = useState<LoadStatus>("loading");
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("completed");
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleError, setLifecycleError] = useState("");
  const [purgeTargets, setPurgeTargets] = useState<PurgeTarget[] | null>(null);
  const [purgeError, setPurgeError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [title, setTitle] = useState("");
  const [captureDraft, setCaptureDraft] = useState<CaptureDraft | null>(null);
  const [captureRequested, setCaptureRequested] = useState(false);
  const [changingCaptureTarget, setChangingCaptureTarget] = useState(false);
  const captureFocusRequested = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<"write" | "destination" | null>(null);
  const [outcome, setOutcome] = useState<Outcome>({ message: "", visible: false });
  function setAnnouncement(message: string) {
    setOutcome({ message, visible: false });
  }
  function showOutcome(message: string) {
    setOutcome({ message, visible: true });
  }
  const [editDraft, setEditDraft] = useState<Task | null>(null);
  const [editDay, setEditDay] = useState<string | null>(null);
  const focusEditTitle = useCallback((control: HTMLTextAreaElement | null) => {
    if (!control) return;
    const viewport = control.closest(".page")?.getBoundingClientRect();
    const bounds = control.getBoundingClientRect();
    const visible = viewport && bounds.bottom > viewport.top && bounds.top < viewport.bottom;
    control.focus({ preventScroll: Boolean(visible) });
  }, []);
  const [readingTask, setReadingTask] = useState<{ task: Task; section?: TaskContentSection } | null>(null);
  const readingTrigger = useRef<HTMLElement | null>(null);
  const [editError, setEditError] = useState("");
  const [editingBusy, setEditingBusy] = useState(false);
  const editorReturnFocus = useRef<string | null>(null);
  const [checklistBusy, setChecklistBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const navigationFocus = useRef<string | null>(null);
  const pauseTaskDialog = useRef<HTMLDialogElement>(null);
  const pauseTaskTrigger = useRef<HTMLElement | null>(null);
  const pauseProjectDialog = useRef<HTMLDialogElement>(null);
  const purgeDialog = useRef<HTMLDialogElement>(null);
  const purgeTrigger = useRef<HTMLElement>(null);
  const areaEditorTrigger = useRef<HTMLElement>(null);
  const areaMovePending = useRef(false);
  const projectEditorTrigger = useRef<HTMLElement>(null);
  const projectWritePending = useRef(false);
  const headingWritePending = useRef(false);
  const headingTrigger = useRef<HTMLElement>(null);
  const taskMoveTrigger = useRef<HTMLElement | null>(null);
  const projectEndTrigger = useRef<HTMLElement>(null);
  const archiveTrigger = useRef<HTMLElement>(null);
  const containerRestorePending = useRef(false);
  const savingNow = useRef(false);
  const editingNow = useRef(false);
  const checklistNow = useRef(false);
  const checklistHistory = useRef(new Map<string, ChecklistHistory>());
  const lifecycleNow = useRef(false);
  const historyRead = useRef(0);
  const activeRead = useRef(0);
  const areaRead = useRef(0);
  const projectRead = useRef(0);
  const headingRead = useRef(0);
  const containerArchiveRead = useRef(0);
  const composing = useRef(false);
  const compositionEndAt = useRef(-Infinity);
  const archiveView = view === "logbook" || view === "trash" ? view : null;
  const isContainerArchive = view === "archive";
  const activeView = archiveView === null && !isContainerArchive;
  const shortcutView = view === "tomorrow" || view === "deadlines" || view === "all-projects";
  const tomorrow = dayOffset(today, 1);
  const upcomingCaptureDay = upcomingDay && upcomingDay > today ? upcomingDay : tomorrow;
  const tagId = view.startsWith("tag:") ? view.slice(4) : null;
  const displayedTag = tagCatalog.tags.find((tag) => tag.id === tagId);
  const areaId = view.startsWith("area:") ? view.slice(5) : null;
  const projectId = view.startsWith("project:") ? view.slice(8) : null;
  const areaIndex = areas.findIndex(({ id }) => id === areaId);
  const area = areas[areaIndex];
  const project = projects.find(({ id }) => id === projectId);
  const projectHeadings = headings.filter((heading) => heading.projectId === projectId);
  const headingId = projectHeadings.some((heading) => heading.id === captureHeadingId) ? captureHeadingId : null;
  const projectArea = areas.find(({ id }) => id === project?.areaId);
  const projectSiblings = project ? projects.filter((item) => item.areaId === project.areaId) : [];
  const projectIndex = projectSiblings.findIndex(({ id }) => id === projectId);
  const pageTitle = (tagId ? displayedTag?.name ?? t("Tag results") : undefined) ?? project?.title ?? area?.name ?? (isBuiltIn(view) ? viewTitle[view] : projectId ? t("Project") : t("Area"));
  const membershipByTarget = new Map<string, Set<string>>();
  for (const link of tagCatalog.memberships) {
    const key = tagTargetKey(link);
    const existing = membershipByTarget.get(key);
    if (existing) existing.add(link.tagId);
    else membershipByTarget.set(key, new Set([link.tagId]));
  }
  const activeTagFilters = (tagFiltersByView[view] ?? []).filter((id) => tagCatalog.tags.some((tag) => tag.id === id));
  function setViewTagFilters(update: (ids: string[]) => string[]) {
    setTagFiltersByView((current) => ({ ...current, [view]: update(current[view] ?? []) }));
    setSelection(emptySelection);
    setSelectedTodayProject(null);
    setRevealedTask(null);
  }
  function matchesTags(kind: TagTarget["kind"], id: string) {
    const assigned = membershipByTarget.get(tagTargetKey({ kind, id }));
    if (tagId) return assigned?.has(tagId) ?? false;
    if (kind === "task" && revealedTask?.view === view && revealedTask.id === id) return true;
    return activeTagFilters.every((tag) => assigned?.has(tag));
  }
  const inboxCount = tasks.filter((task) => !task.standalone && task.areaId === null && task.projectId === null).length;
  const moveOptions = moveChoices(areas, projects, headings);
  const moveOptionByKey = new Map(moveOptions.map((option) => [destinationKey(option.destination), option]));
  const projectDestination: Destination | null = projectId ? { kind: "project", id: projectId, headingId } : null;
  const localCaptureTarget: CaptureTarget = projectDestination
    ? { destination: projectDestination, day: null, label: pageTitle }
    : areaId ? { destination: { kind: "area", id: areaId }, day: null, label: pageTitle }
      : view === "today" ? standaloneCapture(today)
        : view === "upcoming" ? standaloneCapture(upcomingCaptureDay)
          : view === "anytime" ? standaloneCapture(null) : inboxCapture;
  const captureTarget = captureDraft?.target ?? localCaptureTarget;
  const captureKey = destinationKey(captureTarget.destination);
  const captureOption = moveOptionByKey.get(captureKey);
  const captureTargetMissing = saveError === "destination" ||
    (captureTarget.destination.kind === "area" ? areaStatus === "ready" :
      captureTarget.destination.kind === "project" && projectStatus === "ready" && headingStatus === "ready") && !captureOption;
  const captureLabel = captureOption?.label ?? captureTarget.label;
  const captureDayLabel = captureTarget.day
    ? `${captureTarget.day === today ? `${t("Today")} · ` : ""}${captureLabel} · ${formatDay(captureTarget.day, "full")}`
    : captureLabel;
  const captureHeading = captureTarget.destination.kind === "project" && captureTarget.destination.id === projectId
    ? captureTarget.destination.headingId : undefined;
  const captureVisible = status === "ready" &&
    ((activeView && !tagId && view !== "someday" && view !== "today" && !shortcutView) || captureRequested || !!captureDraft);
  const taskDrag = useTaskDrag<Task>((sources, key, placement) => {
    if (key === todayOrderDestination && placement) {
      void reorderDayByDrop(sources, placement);
      return;
    }
    const option = moveOptions.find(({ destination }) => destinationKey(destination) === key);
    if (option) void moveTasks(sources, option, placement).catch((reason) => {
      setLifecycleError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t move the tasks. Try again."));
      requestAnimationFrame(() => focusRow(sources[0].id));
    });
  }, "move", (sources, key, placement) => {
    if (key !== todayOrderDestination || !placement) return null;
    if (!orderForDay || todayOrderError) return t("Today order is unavailable.");
    return todayDropGroup(sources, placement) ? null : t("Drop within the same Today group.");
  });

  const draggingOverNavigation = taskDrag.preview &&
    compactNav.current?.contains(document.elementFromPoint(taskDrag.preview.x, taskDrag.preview.y));

  const dateDrag = useTaskDrag<UpcomingDragSource>(([source], day) => {
    if (view === "upcoming" && day > today && source.field === "startDate") {
      openSchedule(source.row.kind, source.row.item, "startDate", source.trigger, { initialStart: day, moveStart: true });
    }
  }, "date");

  useEffect(() => {
    if (projectArea?.id) setExpandedAreas((current) => current.has(projectArea.id)
      ? current : new Set([...current, projectArea.id]));
  }, [projectArea?.id]);

  useEffect(() => {
    localStorage.setItem("pacery.expandedAreas", JSON.stringify([...expandedAreas]));
  }, [expandedAreas]);

  function toggleAreaProjects(id: string) {
    setExpandedAreas((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function focusSection(id: string) {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }

  useEffect(() => {
    localStorage.setItem(lastViewKey, view);
    if (isBuiltIn(view)) setRecentViews((current) => [view, ...current.filter((id) => id !== view)].slice(0, 5));
  }, [view]);

  useEffect(() => {
    if ((projectId && projectStatus === "ready" && !project) || (areaId && areaStatus === "ready" && !area)) {
      setView("today");
    }
  }, [projectId, projectStatus, project, areaId, areaStatus, area]);

  const restoreArchiveView = useEffectEvent(() => {
    if (archiveView) void loadArchive(archiveView);
    if (isContainerArchive) void loadContainerArchive();
  });

  useEffect(() => {
    restoreArchiveView();
  }, []);

  useEffect(() => {
    if (!quickEntryAvailable) return;
    let active = true;
    const listening = listen("quick-entry-shortcut-settings", () => {
      if (active) {
        shortcutSettingsTrigger.current = null;
        setShortcutSettings("capture");
      }
    }, { target: { kind: "WebviewWindow", label: "main" } }).catch((error) => {
      console.error(t("Couldn’t open the shortcut settings."), error);
    });
    return () => {
      active = false;
      void listening.then((unlisten) => unlisten?.());
    };
  }, []);

  useLayoutEffect(() => {
    if (workspaceSettingsOpen && !workspaceSettings.current?.open) workspaceSettings.current?.showModal();
  }, [workspaceSettingsOpen]);

  function closeWorkspaceSettings() {
    workspaceSettings.current?.close();
    setWorkspaceSettingsOpen(false);
    settingsButton.current?.focus({ preventScroll: true });
  }

  function openShortcutSettings(trigger: HTMLButtonElement) {
    shortcutSettingsTrigger.current = trigger;
    setShortcutSettings("workspace");
  }

  function closeShortcutSettings(status?: ShortcutStatus) {
    if (status) setQuickEntryShortcut(status);
    const resumeCapture = shortcutSettings === "capture";
    setShortcutSettings(null);
    requestAnimationFrame(() => {
      const trigger = shortcutSettingsTrigger.current;
      (trigger?.isConnected ? trigger : document.getElementById("workspace-settings-title"))?.focus();
      if (resumeCapture) {
        void invoke("open_quick_entry").catch(() => setLifecycleError(t("Quick Entry couldn’t open. Try again.")));
      }
    });
  }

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

  const onHistoryMenu = useEffectEvent((direction: HistoryDirection) => {
    if (composing.current || performance.now() - compositionEndAt.current < 35) return;
    if (isTextControl(document.activeElement)) {
      // The macOS menu owns this shortcut, so ask WebKit to use its editing history.
      document.execCommand(direction);
    } else if (!document.querySelector("dialog[open]")) {
      routeTaskHistory(direction, document.activeElement);
    }
  });

  function routeTaskHistory(direction: HistoryDirection, target: EventTarget | null) {
    const checklist = target instanceof Element && target.closest(".checklist");
    if (checklist) checklist.dispatchEvent(new CustomEvent("pacery-checklist-history", { detail: direction }));
    else void replayHistory(direction);
  }

  const onWorkspaceMenu = useEffectEvent((action: WorkspaceMenuAction) => {
    if (composing.current || document.querySelector("dialog[open]")) return;
    const control = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (action === "workspace-new") focusCaptureInput();
    if (action === "workspace-find" || action === "workspace-go") openViewMenu(control, action === "workspace-go");
    if (action === "workspace-help") {
      keyboardHelpTrigger.current = control;
      setKeyboardHelpOpen(true);
    }
    if (!selectedTasks.length || taskWriteBusy || editDraft) return;
    if (action === "workspace-move") void openTaskMove(selectedTasks, control);
    const trigger = control instanceof HTMLButtonElement ? control : undefined;
    if (action === "workspace-complete") {
      void changeLifecycle(selectedTasks, activeView ? "complete" : view === "logbook" ? "restore" : "restoreFromTrash", trigger);
    }
    if (action === "workspace-trash" && view !== "trash") void changeLifecycle(selectedTasks, "trash", trigger);
  });
  useEffect(() => {
    if (!quickEntryAvailable) return;
    let active = true;
    const listening = listen<WorkspaceMenuAction>("workspace-menu", ({ payload }) => {
      if (active) onWorkspaceMenu(payload);
    }, { target: { kind: "WebviewWindow", label: "main" } });
    return () => {
      active = false;
      void listening.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  useLayoutEffect(() => {
    if (keyboardHelpOpen && !keyboardHelp.current?.open) keyboardHelp.current?.showModal();
  }, [keyboardHelpOpen]);

  function closeKeyboardHelp() {
    keyboardHelp.current?.close();
    setKeyboardHelpOpen(false);
    keyboardHelpTrigger.current?.focus();
  }

  useEffect(() => {
    let active = true;
    const listening = listen<HistoryDirection>("task-history-menu", ({ payload }) => {
      if (active) onHistoryMenu(payload);
    }, { target: { kind: "WebviewWindow", label: "main" } }).catch((error) => {
      console.error(t("Couldn’t connect the Edit menu."), error);
    });
    return () => {
      active = false;
      void listening.then((unlisten) => unlisten?.());
    };
  }, []);

  useEffect(() => {
    if (status === "ready" && activeView) {
      const pending = navigationFocus.current;
      navigationFocus.current = null;
      const control = pending ? document.getElementById(pending) : null;
      (control ?? input.current ?? document.getElementById(view))?.focus();
    }
  }, [status, activeView, view]);

  useLayoutEffect(() => {
    if (editDraft || !editorReturnFocus.current) return;
    const control = rowControl(editorReturnFocus.current);
    editorReturnFocus.current = null;
    (control ?? input.current ?? document.getElementById(view))?.focus();
  }, [editDraft, view]);

  useLayoutEffect(() => {
    if (selectionMenuOpen && !selectionMenu.current?.open) selectionMenu.current?.showModal();
  }, [selectionMenuOpen]);

  useEffect(() => {
    const dialog = pauseTaskDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [pauseTargets]);

  useEffect(() => {
    const dialog = purgeDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [purgeTargets]);

  useLayoutEffect(() => {
    if (captureVisible && captureFocusRequested.current) {
      captureFocusRequested.current = false;
      input.current?.focus();
    }
  }, [captureVisible]);

  function focusCaptureInput() {
    if (input.current) input.current.focus();
    else {
      captureFocusRequested.current = true;
      setCaptureRequested(true);
    }
  }

  const onCaptureShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
        && event.key.toLowerCase() === "n" && !event.isComposing && !composing.current
        && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      if (!event.repeat) focusCaptureInput();
      return;
    }
  });
  useEffect(() => {
    const keydown = (event: globalThis.KeyboardEvent) => onCaptureShortcut(event);
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);

  function guardComposition(event: KeyboardEvent) {
    if (
      (event.key === "Enter" || event.key === "Escape") &&
      (composing.current ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        performance.now() - compositionEndAt.current < 35)
    ) {
      // Native composition owns this Enter. A same-frame form submit is guarded below.
      compositionEndAt.current = performance.now();
      event.stopPropagation();
      return true;
    }
    return false;
  }

  function compositionEnded() {
    composing.current = false;
    compositionEndAt.current = performance.now();
  }

  function closeEditor(id: string) {
    if (scheduleEditor?.inline) setScheduleEditor(null);
    editorReturnFocus.current = id;
    setEditDraft(null);
    setEditError("");
  }

  async function saveEdit(next?: Task, restoreFocus = true) {
    if (!editDraft || editingNow.current || checklistNow.current || composing.current || performance.now() - compositionEndAt.current < 35) {
      return false;
    }
    const title = editDraft.title.trim();
    if (!title) {
      setEditError(t("Enter a task title."));
      document.getElementById("edit-title")?.focus();
      return false;
    }

    const original = tasks.find(({ id }) => id === editDraft.id);
    const occurrence = view === "upcoming" ? upcomingFocusNode.current : null;
    editingNow.current = true;
    setEditingBusy(true);
    setEditError("");
    try {
      if (original?.title !== title || original?.notes !== editDraft.notes) {
        const { value: updated, history } = await invoke<TaskWrite<Task>>("edit_task", {
          id: editDraft.id,
          title,
          notes: editDraft.notes,
          selection: selectionContext,
        });
        updateBusinessHistory(history);
        setTasks((current) => current.map((task) => updated.id === task.id ? updated : task));
        setAnnouncement(t("Task updated."));
      }
      if (scheduleEditor?.inline && next?.id !== editDraft.id) setScheduleEditor(null);
      if (next) {
        if (next.id !== editDraft.id) setEditDay(occurrence?.id === next.id ? occurrence.day : null);
        setEditDraft(next);
      } else if (restoreFocus) closeEditor(editDraft.id);
      else setEditDraft(null);
      return true;
    } catch {
      setEditError(t("Changes couldn’t be saved. Your draft is still here."));
      if (!isTextControl(document.activeElement)) document.getElementById("edit-title")?.focus();
      return false;
    } finally {
      editingNow.current = false;
      setEditingBusy(false);
    }
  }

  async function saveChecklist(id: string, expected: ChecklistItem[], items: ChecklistItem[]) {
    if (editingNow.current || checklistNow.current || lifecycleNow.current) {
      throw new Error("A task write is in progress");
    }
    checklistNow.current = true;
    setChecklistBusy(true);
    try {
      const updated = await invoke<Task>("save_task_checklist", { id, expected, items });
      setTasks((current) => current.map((task) => task.id === id ? updated : task));
      setEditDraft((current) => current?.id === id ? { ...current, checklist: updated.checklist } : current);
    } finally {
      checklistNow.current = false;
      setChecklistBusy(false);
    }
  }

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

  async function navigateTo(next: View, focusArchiveHeading = true) {
    if (view === next) return true;
    if (lifecycleNow.current || editingNow.current || checklistNow.current
        || savingNow.current || areaMovePending.current || projectWritePending.current || headingWritePending.current
        || containerRestorePending.current) return false;
    if (editDraft && !await saveEdit(undefined, false)) return false;
    setLifecycleError("");
    setAreaError("");
    setProjectError("");
    setHeadingError("");
    setCaptureHeadingId(null);
    setCaptureRequested(false);
    setChangingCaptureTarget(false);
    setRevealedTask(null);
    setSelection(emptySelection);
    setSelectedTodayProject(null);
    setCompactNavOpen(false);
    setView(next);
    if (next === "logbook" || next === "trash") {
      void loadArchive(next);
      if (focusArchiveHeading) requestAnimationFrame(() => document.getElementById(next)?.focus());
    } else {
      historyRead.current++;
      if (next === "archive") {
        void loadContainerArchive();
        if (focusArchiveHeading) requestAnimationFrame(() => document.getElementById(next)?.focus());
      }
    }
    return true;
  }

  async function navigate(event: MouseEvent<HTMLAnchorElement>, next: View) {
    event.preventDefault();
    const compactLink = event.currentTarget.closest("#workspace-sidebar") && compactNavToggle.current?.offsetWidth;
    if (await navigateTo(next) && compactLink) {
      setCompactNavOpen(false);
      setFindFocus({ view: next, id: next });
    }
  }

  async function openAreaEditor(target: Area | "new", trigger: HTMLElement) {
    if (areaMovePending.current || lifecycleNow.current || editingNow.current || checklistNow.current
        || savingNow.current || containerRestorePending.current) return;
    if (editDraft && !await saveEdit(undefined, false)) return;
    areaEditorTrigger.current = trigger;
    setAreaEditor(target);
  }

  function closeAreaEditor() {
    setAreaEditor(null);
    requestAnimationFrame(() => areaEditorTrigger.current?.focus());
  }

  function areaSaved(result: Area[], id: string) {
    setAreas(result);
    if (areaEditor === "new") {
      setAreaEditor(null);
      void navigateTo(`area:${id}`);
    } else {
      closeAreaEditor();
    }
  }

  async function moveArea(direction: "up" | "down") {
    const neighbor = areas[areaIndex + (direction === "up" ? -1 : 1)];
    if (!area || !neighbor || areaMovePending.current) return;
    areaMovePending.current = true;
    setAreaMoving(true);
    setAreaError("");
    try {
      setAreas(await invoke<Area[]>("move_area", { id: area.id, neighbor: neighbor.id, direction }));
      setAnnouncement(format("{name} moved {direction}.", { name: area.name, direction: direction === "up" ? t("up") : t("down") }));
    } catch (reason) {
      setAreaError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t reorder areas. Try again."));
    } finally {
      areaMovePending.current = false;
      setAreaMoving(false);
    }
  }

  function activeDestination(task: Task) {
    return projects.find(({ id }) => id === task.projectId)?.title
      ?? areas.find(({ id }) => id === task.areaId)?.name ?? (task.standalone ? t("Standalone tasks") : t("Inbox"));
  }

  function trashLocation(task: Task) {
    const origin = trashOrigins.get(task.id);
    const path = origin ? [origin.area, origin.project, origin.heading].filter(Boolean).join(" / ") : "";
    const original = path || taskPath(task);
    const unavailable = task.status === "pending" && (origin ? !origin.available :
      Boolean((task.projectId && !projects.some(({ id }) => id === task.projectId))
        || (task.areaId && !areas.some(({ id }) => id === task.areaId))));
    const destination = task.status !== "pending" ? t("Logbook") : unavailable ? t("Inbox") : original;
    return { original, destination, unavailable };
  }

  function taskPaused(task: Task, availableProjects = projects) {
    return task.paused || availableProjects.some((item) => item.id === task.projectId && item.paused);
  }

  function matchesActiveView(task: Task, availableProjects = projects) {
    if (tagId) return true;
    if (view === "today") return todaySection(task, today, taskPaused(task, availableProjects)) !== null;
    if (view === "anytime") return isAnytime(task, today, taskPaused(task, availableProjects),
      task.standalone || task.areaId !== null || task.projectId !== null);
    if (view === "someday") return task.paused;
    if (view === "tomorrow") return startsTomorrow(task, tomorrow, taskPaused(task, availableProjects));
    if (view === "deadlines") return task.deadline !== null;
    if (view === "upcoming") return upcomingNodes(task, today, taskPaused(task, availableProjects)).length > 0;
    if (view === "all-projects") return false;
    return task.areaId === areaId && task.projectId === projectId && !task.standalone;
  }

  async function openHeadingDialog(mode: "edit" | "delete", heading: Heading | "new", trigger: HTMLElement) {
    if (headingWritePending.current || projectWritePending.current || lifecycleNow.current
        || editingNow.current || checklistNow.current || savingNow.current) return;
    if (editDraft && !await saveEdit(undefined, false)) return;
    headingTrigger.current = closeActionDisclosure(trigger);
    if (mode === "edit") setHeadingEditor(heading);
    else if (heading !== "new") setDeletingHeading(heading);
  }

  function closeHeadingDialog() {
    setHeadingEditor(null);
    setDeletingHeading(null);
    requestAnimationFrame(() => headingTrigger.current?.focus());
  }

  async function saveHeading(id: string, title: string) {
    const creating = headingEditor === "new";
    const { value, history } = creating
      ? await invoke<TaskWrite<Heading[]>>("create_heading", { requestId: id, projectId, title })
      : await invoke<TaskWrite<Heading[]>>("rename_heading", { id, title });
    setHeadings(value);
    updateBusinessHistory(history);
    if (creating) {
      setHeadingEditor(null);
      setCaptureHeadingId(id);
      requestAnimationFrame(() => input.current?.focus());
    } else closeHeadingDialog();
  }

  async function moveHeading(heading: Heading, direction: "up" | "down", trigger: HTMLButtonElement) {
    const index = projectHeadings.findIndex(({ id }) => id === heading.id);
    const neighbor = projectHeadings[index + (direction === "up" ? -1 : 1)];
    if (!neighbor || headingWritePending.current || projectWritePending.current) return;
    headingWritePending.current = true;
    setHeadingWorking(true);
    setHeadingError("");
    try {
      const { value, history } = await invoke<TaskWrite<Heading[]>>("move_heading", { id: heading.id, neighbor: neighbor.id, direction });
      setHeadings(value);
      updateBusinessHistory(history);
      setAnnouncement(format("{name} moved {direction}.", { name: heading.title, direction: direction === "up" ? t("up") : t("down") }));
    } catch (reason) {
      setHeadingError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t reorder headings. Try again."));
    } finally {
      headingWritePending.current = false;
      setHeadingWorking(false);
      requestAnimationFrame(() => trigger.focus());
    }
  }

  async function openProjectEditor(target: Project | null, defaultArea: string | null, trigger: HTMLElement) {
    if (projectWritePending.current || lifecycleNow.current || editingNow.current || checklistNow.current
        || savingNow.current || containerRestorePending.current) return;
    if (editDraft && !await saveEdit(undefined, false)) return;
    projectEditorTrigger.current = closeActionDisclosure(trigger);
    setProjectEditor({ project: target, defaultArea });
  }

  function closeProjectEditor() {
    setProjectEditor(null);
    requestAnimationFrame(() => projectEditorTrigger.current?.focus());
  }

  function projectSaved(result: Project[], id: string) {
    setProjects(result);
    if (projectEditor?.project) {
      closeProjectEditor();
      setAnnouncement(t("Project saved."));
    } else {
      setProjectEditor(null);
      void navigateTo(`project:${id}`);
    }
  }

  async function moveProject(direction: "up" | "down") {
    const neighbor = projectSiblings[projectIndex + (direction === "up" ? -1 : 1)];
    if (!project || !neighbor || projectWritePending.current || lifecycleNow.current || savingNow.current) return;
    projectWritePending.current = true;
    setProjectWorking(true);
    setProjectError("");
    try {
      setProjects(await invoke<Project[]>("move_project", { id: project.id, neighbor: neighbor.id, direction }));
      setAnnouncement(format("{name} moved {direction}.", { name: project.title, direction: direction === "up" ? t("up") : t("down") }));
    } catch (reason) {
      setProjectError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t reorder projects. Try again."));
    } finally {
      projectWritePending.current = false;
      setProjectWorking(false);
    }
  }

  function openSchedule(kind: ScheduleTarget["kind"], record: Pick<ScheduleTarget, "id" | "title"> & Schedule,
    field: DateField, trigger: HTMLElement | null, options?: ScheduleOptions) {
    if (taskWriteBusy || projectWorking || headingWorking || restoringContainer) return;
    scheduleTrigger.current = trigger;
    setScheduleEditor({ target: { kind, id: record.id, title: record.title, dates: readSchedule(record) }, field, ...options });
  }

  async function saveInlineSchedule(task: Task, expected: Schedule, dates: Schedule): Promise<ScheduleResult | { status: "blocked" }> {
    if (lifecycleNow.current || editingNow.current || checklistNow.current || savingNow.current) {
      throw new Error("A task write is in progress");
    }
    const leavesView = !matchesActiveView({ ...task, ...dates });
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    try {
      // Finish the text edit before removing its row from the current view.
      if (leavesView && editDraft && !await saveEdit(editDraft, false)) return { status: "blocked" };
      const result = await saveSchedule({ kind: "task", id: task.id, title: task.title, dates: readSchedule(task) }, expected, dates);
      if (result.status === "saved" && leavesView) {
        setEditDraft(null);
        setSelection((current) => selectionAfterRemoval(current, visibleIds, new Set([task.id])));
      }
      return result;
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function closeSchedule() {
    scheduleReturn.current = { target: scheduleEditor?.target, trigger: scheduleTrigger.current };
    setScheduleEditor(null);
  }

  useLayoutEffect(() => {
    const origin = scheduleReturn.current;
    if (scheduleEditor || !origin) return;
    scheduleReturn.current = null;
    const target = origin.target?.kind === "task" ? rowControl(origin.target.id) : null;
    const day = origin.trigger?.closest<HTMLElement>("[data-upcoming-day]")?.dataset.upcomingDay;
    const dayHeading = day ? document.getElementById(`upcoming-${day}`) : null;
    (origin.trigger?.isConnected ? origin.trigger : target ?? dayHeading ?? document.getElementById(view))?.focus();
  }, [scheduleEditor, view]);

  function updateTaskSchedules(writes: { id: string; dates: Schedule }[]) {
    const updated = new Map(writes.map(({ id, dates }) => [id, dates]));
    function withDates(item: Task) {
      const dates = updated.get(item.id);
      return dates ? { ...item, ...dates } : item;
    }
    setTasks((items) => items.map(withDates));
    setEditDraft((item) => item && withDates(item));
  }

  function openBatchStart(records: Task[], trigger: HTMLButtonElement) {
    if (taskWriteBusy || projectWorking || headingWorking || restoringContainer) return;
    const deadline = records.flatMap((item) => item.deadline ? [item.deadline] : []).sort()[0] ?? null;
    const dates = { startDate: null, deadline, tonightDate: null };
    scheduleTrigger.current = trigger;
    setScheduleEditor({
      target: { kind: "task", id: records[0].id, title: format("{count} selected tasks", { count: records.length }), dates },
      field: "startDate", moveStart: true, tasks: records,
    });
  }

  async function saveSchedule(target: ScheduleTarget, expected: Schedule, dates: Schedule, batch?: Task[]): Promise<ScheduleResult> {
    if (batch) {
      const result = await invoke<TaskWrite<{ id: string; dates: Schedule }[]>>("set_task_start_dates", {
        targets: batch.map((item) => ({ id: item.id, expected: readSchedule(item) })),
        startDate: dates.startDate, selection: selectionContext,
      });
      updateBusinessHistory(result.history);
      updateTaskSchedules(result.value);
      showOutcome(dates.startDate
        ? format("{count} tasks now start {date}.", { count: batch.length, date: formatDay(dates.startDate) })
        : format("Start dates cleared for {count} tasks.", { count: batch.length }));
      return { status: "saved" };
    }
    const result = await invoke<TaskWrite<ScheduleResult>>("set_schedule", {
      target: { kind: target.kind, id: target.id }, expected, dates, selection: selectionContext,
    });
    updateBusinessHistory(result.history);
    if (result.value.status === "invalidDate") return result.value;
    const saved = result.value.status === "changed" ? result.value.dates : dates;
    if (target.kind === "task") {
      if (view === "upcoming" && result.value.status === "saved") {
        const current = upcomingFocusNode.current;
        const day = current?.id === target.id && current.day === expected.deadline && current.day !== expected.startDate
          ? saved.deadline ?? saved.startDate : saved.startDate ?? saved.deadline;
        upcomingFocusNode.current = day ? { id: target.id, day } : null;
      }
      updateTaskSchedules([{ id: target.id, dates: saved }]);
    } else {
      setProjects((items) => items.map((item) => item.id === target.id ? { ...item, ...saved } : item));
    }
    if (result.value.status === "saved") {
      const parts = [];
      if (expected.startDate !== saved.startDate || expected.tonightDate !== saved.tonightDate) {
        parts.push(saved.tonightDate === today ? t("Tonight") : saved.startDate
          ? format("Start {date}", { date: formatDay(saved.startDate) }) : t("Start date cleared"));
      }
      if (expected.deadline !== saved.deadline) parts.push(saved.deadline
        ? format("Due {date}", { date: formatDay(saved.deadline) }) : t("Deadline cleared"));
      if (parts.length) showOutcome(format("Schedule for {name} · {dates}", { name: target.title, dates: parts.join(" · ") }));
    }
    return result.value;
  }

  function closeTaskPause() {
    pauseTaskDialog.current?.close();
    setPauseTargets(null);
    requestAnimationFrame(() => {
      const trigger = pauseTaskTrigger.current;
      (trigger?.isConnected ? trigger : document.getElementById(view))?.focus();
    });
  }

  async function setTasksPaused(records: Task[], paused: boolean, trigger: HTMLButtonElement | null) {
    if (lifecycleNow.current || taskWriteBusy || projectWorking || headingWorking || restoringContainer) return;
    if (trigger) pauseTaskTrigger.current = trigger;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setPauseError("");
    setLifecycleError("");
    try {
      if (editDraft && !await saveEdit(undefined, false)) return;
      const result = await invoke<TaskWrite<Task[]>>("set_tasks_paused", {
        targets: records.map((item) => ({ id: item.id, expected: readSchedule(item) })),
        paused,
        selection: selectionContext,
      });
      const updated = new Map(result.value.map((item) => [item.id, item]));
      setTasks((items) => items.map((item) => updated.get(item.id) ?? item));
      updateBusinessHistory(result.history);
      const removed = new Set(result.value.filter((item) => !matchesActiveView(item)).map(({ id }) => id));
      if (removed.size > 0) setSelection((current) => selectionAfterRemoval(current, visibleIds, removed));
      showOutcome(paused ? format("{count} paused · Available in Someday", { count: result.value.length })
        : format("{count} resumed · {locations}", {
          count: result.value.length, locations: [...new Set(result.value.map(taskPath))].join(" · "),
        }));
      closeTaskPause();
    } catch (reason) {
      const message = typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t update availability. Try again.");
      if (paused) setPauseError(message);
      else setLifecycleError(message);
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function openTaskPause(records: Task[], trigger: HTMLButtonElement) {
    if (taskWriteBusy || projectWorking || headingWorking || restoringContainer) return;
    pauseTaskTrigger.current = trigger;
    setPauseError("");
    setPauseTargets(records);
  }

  async function toggleProjectPause(confirmed = false) {
    if (!project || projectWritePending.current || lifecycleNow.current || editingNow.current
        || checklistNow.current || savingNow.current) return;
    const paused = !project.paused;
    const { startDate, deadline, tonightDate } = project;
    if (paused && (startDate || tonightDate) && !confirmed) {
      pauseProjectDialog.current?.showModal();
      return;
    }
    pauseProjectDialog.current?.close();
    projectWritePending.current = true;
    setProjectWorking(true);
    setProjectError("");
    try {
      const result = await invoke<TaskWrite<Project[]>>("set_project_paused", {
        id: project.id, paused, expected: { startDate, deadline, tonightDate },
      });
      applyProjects(result.value);
      updateBusinessHistory(result.history);
      setAnnouncement(paused ? t("Project paused.") : t("Project resumed."));
    } catch (reason) {
      setProjectError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t update the project. Try again."));
    } finally {
      projectWritePending.current = false;
      setProjectWorking(false);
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

  async function openContainerArchive(target: ContainerTarget, trigger: HTMLElement) {
    if (areaMovePending.current || projectWritePending.current || lifecycleNow.current
        || editingNow.current || checklistNow.current || savingNow.current) return;
    if (editDraft && !await saveEdit(undefined, false)) return;
    archiveTrigger.current = closeActionDisclosure(trigger);
    setArchivingContainer(target);
  }

  function closeContainerArchive() {
    setArchivingContainer(null);
    requestAnimationFrame(() => archiveTrigger.current?.focus());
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

  function containerArchived(workspace: ContainerWorkspace<Task>) {
    applyContainerWorkspace(workspace);
    setContainerArchiveError("");
    setSelection(emptySelection);
    setAnnouncement(format("{name} archived.", { name: archivingContainer?.name ?? "" }));
    setArchivingContainer(null);
    setView("archive");
    setFindFocus({ view: "archive", id: "archive" });
  }

  async function restoreContainer({ kind, id, name }: ContainerTarget) {
    if (containerRestorePending.current) return;
    containerRestorePending.current = true;
    setRestoringContainer(id);
    setContainerArchiveError("");
    try {
      applyContainerWorkspace(await invoke<ContainerWorkspace<Task>>("restore_container", { kind, id }));
      setAnnouncement(format("{name} restored.", { name }));
      setFindFocus({ view: "archive", id: "archive" });
    } catch (reason) {
      setContainerArchiveError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t restore this item. Try again."));
    } finally {
      containerRestorePending.current = false;
      setRestoringContainer(null);
    }
  }

  function taskPath(task: Task) {
    const key = destinationKey(taskDestination(task));
    return moveOptionByKey.get(key)?.label ?? activeDestination(task);
  }

  function openOriginalTask(task: Task) {
    const destination: View = task.projectId ? `project:${task.projectId}` : task.areaId ? `area:${task.areaId}`
      : !task.standalone ? "inbox" : task.paused ? "someday" : task.startDate && task.startDate > today ? "upcoming" : "anytime";
    void openFindResult({ kind: "Task", id: task.id, title: task.title, destination, focusId: `edit-${task.id}`, rank: 0 })
      .then((opened) => { if (!opened) setLifecycleError(t("That result is no longer available. Choose another result or search again.")); })
      .catch(() => setLifecycleError(t("Search couldn’t finish.")));
  }

  function projectLink(item: Project, className: string) {
    return <a key={item.id} className={className} href={`#project:${item.id}`}
      data-move-target={destinationKey({ kind: "project", id: item.id, headingId: null })}
      aria-current={item.id === projectId ? "page" : undefined}
      onClick={(event) => navigate(event, `project:${item.id}`)}>
      <span>{item.title}</span>{item.paused && <span className="project-pause-label">{t("Paused")}</span>}
    </a>;
  }

  const historyDays = view === "logbook"
    ? historyByDay([...history, ...projectHistory].sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? "")), historyFilter, timeZone)
    : new Map<string, (Task | ProjectLog)[]>();
  const unfilteredTasksInView = activeView ? tasks.filter((task) => matchesActiveView(task)) : [];
  const activeTasksInView = unfilteredTasksInView.filter((task) => matchesTags("task", task.id));
  const projectGroups = project ? groupProjectTasks(activeTasksInView, projectHeadings) : [];
  const orderForDay = todayOrder?.day === today ? todayOrder.entries : null;
  const dayRows = view === "today" ? applyDayOrder<TodayRow>([
    ...projects.filter((item) => todaySection(item, today, item.paused)).map((item): TodayRow => ({ key: `project:${item.id}`, kind: "project", item })),
    ...unfilteredTasksInView.map((item): TodayRow => ({ key: `task:${item.id}`, kind: "task", item })),
  ], orderForDay ?? []) : [];
  const dayGroups = todaySections.map(({ id, title }) => {
    const groups = new Map<string | null, TodayRow[]>();
    for (const row of dayRows) {
      const paused = row.kind === "project" ? row.item.paused : taskPaused(row.item);
      if (todaySection(row.item, today, paused) !== id || !matchesTags(row.kind, row.item.id)) continue;
      const owner = !groupToday ? null : row.kind === "project" ? row.item.id : row.item.projectId;
      const group = groups.get(owner);
      if (group) group.push(row);
      else groups.set(owner, [row]);
    }
    return { id, title, groups };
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
      const paused = row.kind === "project" ? row.item.paused : taskPaused(row.item);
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
  const visibleTasks = activeView ? project ? projectGroups.flatMap((group) => group.tasks)
    : view === "today" ? dayGroups.flatMap(({ groups }) => Array.from(groups.values()).flat()
      .flatMap((row) => row.kind === "task" ? [row.item] : []))
      : view === "upcoming" ? upcomingTasks
        : view === "deadlines" ? [...activeTasksInView].sort(byDeadline) : activeTasksInView
    : view === "trash" ? history : Array.from(historyDays.values()).flat().filter((entry): entry is Task => !("canReopen" in entry));
  const visibleIds = visibleTasks.map(({ id }) => id);
  const selectedTasks = visibleTasks.filter(({ id }) => selection.ids.has(id));
  const selectedTask = selectedTasks.length === 1 ? selectedTasks[0] : null;
  const selectedTodayKeys = new Set(selectedTasks.map(({ id }) => `task:${id}`));
  if (view === "today" && !selectedTasks.length && selectedTodayProject) selectedTodayKeys.add(`project:${selectedTodayProject}`);
  const selectedTodayGroups = view === "today" && selectedTodayKeys.size
    ? dayGroups.flatMap(({ groups }) => [...groups.values()]).filter((rows) => rows.some(({ key }) => selectedTodayKeys.has(key)))
    : [];
  const showSelectedProject = selectedTodayGroups.length > 0 && !selectedTasks.length;
  const activeRow = visibleIds.find((id) => id !== editDraft?.id && id === selection.active)
    ?? visibleIds.find((id) => id !== editDraft?.id);
  const taskWriteBusy = lifecycleBusy || editingBusy || checklistBusy || saving;
  const menuHasSelection = Boolean(selectedTasks.length && !taskWriteBusy && !editDraft);
  const menuCanMove = menuHasSelection && activeView && !projectWorking && !areaMoving && !headingWorking;
  const menuCanTrash = menuHasSelection && view !== "trash";
  useEffect(() => {
    if (quickEntryAvailable) {
      void invoke("set_workspace_menu_actions", { complete: menuHasSelection, moveTasks: menuCanMove, trash: menuCanTrash })
        .catch(() => {});
    }
  }, [menuHasSelection, menuCanMove, menuCanTrash]);
  const historyAvailable = !isContainerArchive && !editDraft && !purgeTargets && (activeView ? status : historyStatus) === "ready";
  const showSelectionDock = !editDraft && (activeView ? Boolean(selectedTasks.length || showSelectedProject)
    : Boolean(archiveView && historyStatus === "ready" && selectedTasks.length));
  useLayoutEffect(() => {
    if (showSelectionDock && document.activeElement?.matches(".task-title")) {
      document.activeElement.scrollIntoView({ block: "nearest" });
    }
  }, [showSelectionDock]);
  const selectionContext: SelectionContext = {
    view,
    ids: Array.from(selection.ids),
    anchor: selection.anchor,
    active: selection.active,
  };

  async function refreshTags() {
    const read = ++tagRead.current;
    try {
      const catalog = await invoke<TagCatalog>("list_tags");
      if (read === tagRead.current) {
        setTagCatalog(catalog);
        setTagError(false);
      }
    } catch {
      if (read === tagRead.current) setTagError(true);
    }
  }

  useEffect(() => { void refreshTags(); }, [loadAttempt]);

  function openTags(mode: "manage" | "assign", trigger: HTMLElement | null, records: Task[] = [], projectIds: string[] = []) {
    const parent = trigger?.closest("dialog");
    if (taskWriteBusy || [...document.querySelectorAll("dialog[open]")].some(
      (dialog) => dialog !== workspaceSettings.current || dialog !== parent,
    )) return;
    tagTrigger.current = trigger;
    setTagDialog({ mode, tasks: records.map(({ id }) => ({ kind: "task", id })), projects: projectIds });
  }

  function closeTags() {
    setTagDialog(null);
    requestAnimationFrame(() => (tagTrigger.current?.isConnected ? tagTrigger.current : document.getElementById("manage-tags"))?.focus());
  }

  async function editTags(edit: TagEdit) {
    const { value, history } = await invoke<TaskWrite<TagCatalog>>("edit_tags", { edit, selection: selectionContext });
    tagRead.current++;
    setTagCatalog(value);
    setTagError(false);
    if (edit.action === "delete") {
      setTagFiltersByView((current) => Object.fromEntries(Object.entries(current)
        .map(([key, ids]) => [key, (ids ?? []).filter((id) => id !== edit.id)])));
    }
    updateBusinessHistory(history);
  }

  function updateBusinessHistory(next: BusinessHistory) {
    if (next.revision < historyVersion.current) return;
    historyVersion.current = next.revision;
    setBusinessHistory(next);
  }

  async function openProjectEnd(action: ProjectEndTarget["action"], trigger: HTMLButtonElement) {
    if (!project || lifecycleNow.current || editingNow.current || checklistNow.current || savingNow.current
        || projectWritePending.current || areaMovePending.current) return;
    if (editDraft && !await saveEdit(undefined, false)) return;
    projectEndTrigger.current = closeActionDisclosure(trigger);
    setEndingProject({ id: project.id, title: project.title, action });
  }

  function closeProjectEnd() {
    setEndingProject(null);
    requestAnimationFrame(() => projectEndTrigger.current?.focus());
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

  function canSyncQuickEntry() {
    return !editDraft && !lifecycleNow.current && !editingNow.current && !checklistNow.current
      && !savingNow.current && !areaMovePending.current && !projectWritePending.current
      && !headingWritePending.current && !containerRestorePending.current && !document.querySelector("dialog[open]");
  }

  const applyQuickEntryUpdate = useEffectEvent((update: QuickEntryUpdate, requestedView: View, epoch: number, projectsEpoch: number) => {
    if (!canSyncQuickEntry() || requestedView !== view || activeRead.current !== epoch
      || projectRead.current !== projectsEpoch || update.history.revision < historyVersion.current) return;
    quickEntryVersion.current = update.revision;
    applyTaskProjection(update.projection);
    tagRead.current++;
    setTagCatalog(update.tags);
    setTagError(false);
    updateBusinessHistory(update.history);
  });

  const syncQuickEntry = useEffectEvent(async () => {
    if (quickEntryReading.current || !canSyncQuickEntry()) return;
    const epoch = activeRead.current;
    const projectsEpoch = projectRead.current;
    quickEntryReading.current = true;
    try {
      const update = await invoke<QuickEntryUpdate | null>("quick_entry_updates", {
        since: quickEntryVersion.current,
        archive: archiveView,
      });
      if (update) applyQuickEntryUpdate(update, view, epoch, projectsEpoch);
    } catch (error) {
      console.error(t("Couldn’t synchronize Quick Entry."), error);
    } finally {
      quickEntryReading.current = false;
    }
  });

  useEffect(() => {
    if (!quickEntryAvailable) return;
    let active = true;
    const refresh = () => { if (active) void syncQuickEntry(); };
    const listening = listen<number>("quick-entry-saved", ({ payload }) => {
      if (payload > quickEntryVersion.current) refresh();
    }).catch((error) => console.error(t("Couldn’t listen for Quick Entry saves."), error));
    window.addEventListener("focus", refresh);
    const poll = window.setInterval(() => { if (document.hasFocus()) refresh(); }, 2500);
    refresh();
    return () => {
      active = false;
      window.clearInterval(poll);
      window.removeEventListener("focus", refresh);
      void listening.then((unlisten) => unlisten?.());
    };
  }, []);

  function headingDeleted(projection: TaskProjection, historyState: BusinessHistory) {
    applyTaskProjection(projection);
    updateBusinessHistory(historyState);
    if (captureHeadingId === deletingHeading?.id) setCaptureHeadingId(null);
    setDeletingHeading(null);
    setAnnouncement(t("Heading deleted. Its tasks are now ungrouped."));
    requestAnimationFrame(() => document.getElementById("project-ungrouped-title")?.focus());
  }

  function projectEnded(projection: TaskProjection, historyState: BusinessHistory) {
    if (!endingProject) return;
    applyTaskProjection(projection);
    updateBusinessHistory(historyState);
    setSelection(emptySelection);
    const status = endingProject.action === "complete" ? "completed" : "canceled";
    setHistoryFilter(status);
    setLifecycleError("");
    setView("logbook");
    setAnnouncement(status === "completed" ? t("Project completed.") : t("Project canceled."));
    setEndingProject(null);
    requestAnimationFrame(() => document.getElementById(`log-project-${endingProject.id}`)?.focus());
  }

  async function reopenProject(entry: ProjectLog, trigger: HTMLButtonElement) {
    if (lifecycleNow.current || !entry.canReopen) return;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setLifecycleError("");
    try {
      const { value, history: historyState } = await invoke<TaskWrite<TaskProjection>>("reopen_project", { id: entry.id });
      applyTaskProjection(value);
      updateBusinessHistory(historyState);
      setSelection(emptySelection);
      setView(`project:${entry.id}`);
      setAnnouncement(t("Project reopened."));
    } catch (reason) {
      setLifecycleError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t reopen the project. Try again."));
      requestAnimationFrame(() => trigger.focus());
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function refreshRestoredWorkspace() {
    closeWorkspaceSettings();
    activeRead.current++;
    historyRead.current++;
    areaRead.current++;
    projectRead.current++;
    headingRead.current++;
    containerArchiveRead.current++;
    setTagFiltersByView({});
    setRevealedTask(null);
    checklistHistory.current.clear();
    setBusinessHistory((current) => ({ ...current, canUndo: false, canRedo: false }));
    setSelection(emptySelection);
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
    setCaptureHeadingId(null);
    setHistory([]);
    setProjectHistory([]);
    setStatus("loading");
    setView("inbox");
    setLifecycleError("");
    setSaveError(null);
    setAnnouncement("");
    setLoadAttempt((attempt) => attempt + 1);
  }

  async function replayHistory(direction: HistoryDirection) {
    const allowed = direction === "undo" ? businessHistory.canUndo : businessHistory.canRedo;
    if (!allowed || !historyAvailable || lifecycleNow.current || editingNow.current || checklistNow.current || savingNow.current
        || projectWritePending.current || areaMovePending.current || headingWritePending.current) return;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setLifecycleError("");
    setAnnouncement("");
    try {
      const { value, history } = await invoke<TaskWrite<Replay>>("replay_task_history", {
        direction,
        revision: businessHistory.revision,
        archive: archiveView,
      });
      const { projection } = value;
      const activeTasks = applyTaskProjection(projection);
      updateBusinessHistory(history);
      await refreshTags();

      const replayedProjectView = value.projectId ? `project:${value.projectId}` as const : null;
      const projectIsActive = projection.projects.some(({ id }) => id === value.projectId);
      if (replayedProjectView === view && !projectIsActive) {
        setView("logbook");
        setHistoryFilter("all");
        setSelection(emptySelection);
        void loadArchive("logbook");
        setAnnouncement(direction === "undo" ? t("Project action undone.") : t("Project action redone."));
        requestAnimationFrame(() => document.getElementById("logbook")?.focus());
        return;
      }
      const returnToProject = Boolean(replayedProjectView && projectIsActive && direction === "undo"
        && view === "logbook" && value.selection?.view === replayedProjectView);
      const nextView = returnToProject && replayedProjectView ? replayedProjectView : view;
      const visible = returnToProject ? activeTasks.filter((task) => task.projectId === value.projectId)
        : activeView ? activeTasks.filter((task) => matchesActiveView(task, projection.projects)) : projection.archive ?? [];
      const nextProject = returnToProject ? value.projectId : projectId;
      const ordered = nextView === "logbook" ? Array.from(historyByDay(visible, historyFilter, timeZone).values()).flat()
        : nextProject ? groupProjectTasks(visible, projection.headings.filter((item) => item.projectId === nextProject)).flatMap((group) => group.tasks)
          : visible;
      const original = direction === "undo" && value.selection?.view === nextView
        ? { ...value.selection, ids: new Set(value.selection.ids) } : null;
      const next = selectionAfterReplay(selection, visibleIds, ordered.map(({ id }) => id), value.ids, original);
      setSelection(next);
      const subject = value.projectId ? t("Project") : t("Task");
      setAnnouncement(direction === "undo" ? format("{subject} action undone.", { subject }) : format("{subject} action redone.", { subject }));
      if (returnToProject) {
        navigationFocus.current = next.active ? `edit-${next.active}` : nextView;
        setView(nextView);
      } else {
        requestAnimationFrame(() => {
          const target = next.active && rowControl(next.active);
          (target || document.getElementById(nextView))?.focus();
        });
      }
    } catch {
      setLifecycleError(direction === "undo"
        ? t("Couldn’t undo the last action. Try again.")
        : t("Couldn’t redo the last action. Try again."));
      requestAnimationFrame(() => document.getElementById(`business-${direction}`)?.focus());
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function openViewMenu(trigger: HTMLElement | null, viewsOnly = false) {
    if (taskWriteBusy || projectWorking || areaMoving || headingWorking || restoringContainer || document.querySelector("dialog[open]")) return;
    viewMenuTrigger.current = trigger;
    setViewMenuOnly(viewsOnly);
    setViewMenuOpen(true);
  }

  function closeViewMenu() {
    setViewMenuOpen(false);
    requestAnimationFrame(() => viewMenuTrigger.current?.focus());
  }

  async function openFindResult(hit: SearchHit, dismiss?: () => void) {
    const origin = dismiss ? {
      view, top: page.current?.scrollTop ?? 0, selection, tagIds: activeTagFilters, historyFilter,
      focus: (selection.active && rowControl(selection.active)) || viewMenuTrigger.current,
    } : null;
    const resolved: ResolvedSearchHit | null = hit.kind === "View" ? hit : await invoke<ResolvedSearchHit | null>("resolve_quick_find", {
      kind: hit.kind, id: hit.id, today,
    });
    if (!resolved) return false;
    const target = hit.kind === "Tag" ? `tag:${hit.id}` as const : resolved.destination as View;
    if (hit.kind === "Tag" && !tagId) tagBack.current = view;
    if (target === view && resolved.focusId && editDraft && !await saveEdit(undefined, false)) return false;
    if (!await navigateTo(target, false)) return false;
    if (resolved.task) {
      const record = resolved.task;
      setTasks((current) => {
        if (record.status !== "pending") return current.filter((task) => task.id !== record.id);
        return current.some((task) => task.id === record.id)
          ? current.map((task) => task.id === record.id ? record : task) : [record, ...current];
      });
    }
    dismiss?.();
    if (dismiss) setViewMenuOpen(false);
    if (origin) setSearchReturn(origin);
    setCompactNavOpen(false);
    if (target === "logbook" && resolved.focusId) setHistoryFilter("all");
    if (hit.kind === "Task" && resolved.focusId) setRevealedTask({ view: target, id: hit.id });
    const projectNotes = hit.kind === "Project" && hit.detail === "notes" && target.startsWith("project:");
    setFindFocus({
      view: target,
      id: projectNotes ? "project-notes" : resolved.focusId ?? target,
      detail: hit.kind === "Task" && hit.detail ? { taskId: hit.id, section: hit.detail } : undefined,
    });
    return true;
  }

  async function returnToSearchOrigin() {
    if (!searchReturn || !await navigateTo(searchReturn.view, false)) return;
    setFindFocus(null);
    setRevealedTask(null);
    setTagFiltersByView((current) => ({ ...current, [searchReturn.view]: searchReturn.tagIds }));
    setHistoryFilter(searchReturn.historyFilter);
    setSelection(searchReturn.selection);
    setReturningToSearchOrigin(searchReturn);
    setSearchReturn(null);
  }

  useEffect(() => {
    const origin = returningToSearchOrigin;
    if (!origin || origin.view !== view || (archiveView ? historyStatus === "loading" : status === "loading")) return;
    const row = origin.selection.active ? rowControl(origin.selection.active) : null;
    (row ?? (origin.focus?.isConnected ? origin.focus : document.getElementById(view)))?.focus({ preventScroll: true });
    if (page.current) page.current.scrollTop = origin.top;
    setReturningToSearchOrigin(null);
  }, [returningToSearchOrigin, view, archiveView, historyStatus, status]);

  useEffect(() => {
    if (!findFocus || findFocus.view !== view) return;
    const target = document.getElementById(findFocus.id);
    if (target) {
      if (target instanceof HTMLDetailsElement) {
        target.open = true;
        target.querySelector("summary")?.focus();
      } else target.focus();
      const requested = findFocus.detail;
      if (requested) {
        const record = (archiveView ? history : tasks).find(({ id }) => id === requested.taskId);
        if (record) readTaskContent(record, target, requested.section);
      }
      setFindFocus(null);
    } else if (activeView ? status === "error" || headingStatus === "error" : historyStatus === "error") {
      document.getElementById(view)?.focus();
      setFindFocus(null);
    }
  }, [findFocus, view, activeView, archiveView, status, headingStatus, historyStatus, tasks, history, projectHistory, activeTagFilters.length, revealedTask]);

  function workspaceKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (searchReturn && !event.defaultPrevented && event.altKey && event.key === "ArrowLeft"
        && !isTextControl(event.target) && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      if (!event.repeat) void returnToSearchOrigin();
      return;
    }
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey
        && !event.nativeEvent.isComposing && !composing.current && !event.repeat && event.key.toLowerCase() === "f"
        && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      openViewMenu(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      return;
    }
    if (!event.defaultPrevented && activeView && selectedTasks.length && event.shiftKey
        && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "m"
        && !event.nativeEvent.isComposing && !isTextControl(event.target) && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      if (!event.repeat) {
        const control = document.activeElement;
        void openTaskMove(selectedTasks, control instanceof HTMLElement ? control : null);
      }
      return;
    }
    if (
      event.defaultPrevented || event.altKey || !(event.metaKey || event.ctrlKey) ||
      event.key.toLowerCase() !== "z" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
      composing.current || performance.now() - compositionEndAt.current < 35 ||
      isTextControl(event.target) ||
      document.querySelector("dialog[open]") ||
      (!historyAvailable && !(event.target instanceof Element && event.target.closest(".checklist")))
    ) return;
    event.preventDefault();
    if (!event.repeat) routeTaskHistory(event.shiftKey ? "redo" : "undo", event.target);
  }

  function rowControl(id: string) {
    const occurrence = view === "upcoming" ? upcomingFocusNode.current : null;
    const exact = occurrence?.id === id ? document.getElementById(`edit-${id}-${occurrence.day}`) : null;
    return exact ?? document.getElementById(`edit-${id}`) ?? document.getElementById(`log-task-${id}`);
  }

  function focusRow(id: string) {
    const control = rowControl(id) ?? document.getElementById("edit-title");
    if (control) control.focus();
    else if (activeView) setFindFocus({ view, id: `edit-${id}` });
  }

  function focusAfterRemoval(removed: ReadonlySet<string>, alwaysFocusRow = false, completing = false) {
    const useSelection = selection.ids.size > 0 || (alwaysFocusRow && !completing);
    const next = selectionAfterRemoval(useSelection ? selection : emptySelection, visibleIds, removed);
    setSelection(useSelection ? next : emptySelection);
    requestAnimationFrame(() => {
      const fallback = (!completing && (activeView ? input.current : document.getElementById("history-filter"))) || document.getElementById(view);
      const target = next.active && (useSelection || alwaysFocusRow ? rowControl(next.active) : document.getElementById(`lifecycle-${next.active}`));
      (target || fallback)?.focus({ preventScroll: completing && !target });
    });
  }

  function canMoveTasks() {
    return activeView && status === "ready" && !lifecycleNow.current && !editingNow.current
      && !checklistNow.current && !savingNow.current && !headingWritePending.current
      && !projectWritePending.current && !areaMovePending.current;
  }

  async function openTaskMove(sources: Task[], trigger: HTMLElement | null) {
    if (!canMoveTasks() || !sources.length) return;
    if (editDraft && !await saveEdit(undefined, false)) return;
    taskMoveTrigger.current = trigger;
    setMovingTasks(sources);
  }

  function closeTaskMove() {
    setMovingTasks(null);
    requestAnimationFrame(() => taskMoveTrigger.current?.focus());
  }

  async function moveTasks(sources: Task[], option: MoveOption, placement: Placement | null = null) {
    if (!canMoveTasks() || editDraft || !sources.length) return;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setLifecycleError("");
    setAnnouncement("");
    try {
      const { value, history } = await invoke<TaskWrite<{ moved: number; projection: TaskProjection }>>("move_tasks", {
        sources: sources.map((task) => ({ id: task.id, from: taskDestination(task) })),
        destination: option.destination,
        placement,
        selection: selectionContext,
      });
      const activeTasks = applyTaskProjection(value.projection);
      updateBusinessHistory(history);
      setMovingTasks(null);
      const inView = activeTasks.filter((task) => matchesActiveView(task));
      const ordered = projectId
        ? groupProjectTasks(inView, value.projection.headings.filter((heading) => heading.projectId === projectId)).flatMap((group) => group.tasks)
        : inView;
      const next = selectionAfterReplay(selection, visibleIds, ordered.map(({ id }) => id), sources.map(({ id }) => id), null);
      setSelection(next);
      const subject = value.moved === 1 ? t("Task") : format("{count} tasks", { count: value.moved });
      showOutcome(value.moved ? format("{subject} moved to {name}.", { subject, name: option.label })
        : placement ? t("Tasks are already in that position.") : t("Tasks are already at that destination."));
      requestAnimationFrame(() => {
        const control = next.active ? document.getElementById(`edit-${next.active}`) : null;
        (control ?? input.current)?.focus();
      });
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function openSelectionMenu(trigger: HTMLButtonElement, task?: Task) {
    if (taskWriteBusy || editDraft || document.querySelector("dialog[open]")) return;
    if (task) {
      setSelectedTodayProject(null);
      setSelection((current) => current.ids.has(task.id)
        ? { ...current, active: task.id } : selectRow(current, visibleIds, task.id, false, false));
    }
    trigger.focus({ preventScroll: true });
    selectionMenuTrigger.current = trigger;
    setSelectionMenuOpen(true);
  }

  function closeSelectionMenu() {
    selectionMenu.current?.close();
    setSelectionMenuOpen(false);
    const trigger = selectionMenuTrigger.current;
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    return trigger;
  }

  function rowContextMenu(event: MouseEvent<HTMLElement>, task: Task) {
    if ((event.target as HTMLElement).closest(".task-editor")) return;
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>(".task-title");
    if (!trigger) return;
    event.preventDefault();
    const day = event.currentTarget.closest<HTMLElement>("[data-upcoming-day]")?.dataset.upcomingDay;
    if (day) upcomingFocusNode.current = { id: task.id, day };
    openSelectionMenu(trigger, task);
  }

  async function deselectOnBackground(event: MouseEvent<HTMLElement>) {
    if ((!selection.ids.size && !selection.active && !selectedTodayProject && !editDraft) || taskWriteBusy
        || event.defaultPrevented || !(event.target instanceof Element)
        || event.target.closest("button, a, input, textarea, select, label, summary, dialog, [contenteditable], .task-list > li")
        || window.getSelection()?.isCollapsed === false) return;
    if (scheduleEditor?.inline) {
      closeSchedule();
      return;
    }
    if (editDraft && !await saveEdit(undefined, false)) return;
    setSelection(emptySelection);
    setSelectedTodayProject(null);
    document.getElementById(view)?.focus({ preventScroll: true });
  }

  async function selectTask(event: MouseEvent<HTMLButtonElement>, task: Task) {
    if (lifecycleNow.current || checklistNow.current || editingNow.current) return;
    const { shiftKey, metaKey, ctrlKey } = event;
    if (editDraft && !await saveEdit(undefined, false)) return;
    setSelectedTodayProject(null);
    setSelection((current) => selectRow(current, visibleIds, task.id, shiftKey, metaKey || ctrlKey));
    focusRow(task.id);
  }

  function readTaskContent(task: Task, trigger: HTMLElement | null, section?: TaskContentSection) {
    if (document.querySelector("dialog[open]")) return;
    readingTrigger.current = trigger;
    setReadingTask({ task, section });
  }

  function closeTaskContent() {
    const trigger = readingTrigger.current;
    const id = readingTask?.task.id;
    setReadingTask(null);
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    else if (id) rowControl(id)?.focus();
  }

  function openEditor(task: Task) {
    if (lifecycleNow.current || checklistNow.current || editingNow.current || editDraft?.id === task.id) return;
    setSelectedTodayProject(null);
    const occurrence = view === "upcoming" ? upcomingFocusNode.current : null;
    if (editDraft) void saveEdit(task);
    else {
      setEditDay(occurrence?.id === task.id ? occurrence.day : null);
      setEditDraft(task);
    }
  }

  function selectionKeys(event: KeyboardEvent<HTMLButtonElement>, task: Task) {
    if (guardComposition(event) || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.altKey) return;
    const modifier = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const arrow = key === "arrowup" || key === "arrowdown";
    if (!modifier && (key === "contextmenu" || (event.shiftKey && key === "f10"))) {
      event.preventDefault();
      openSelectionMenu(event.currentTarget, task);
      return;
    }
    const enter = key === "enter" && !modifier && !event.shiftKey && activeView;
    const selectAll = modifier && key === "a";
    const move = modifier && event.shiftKey && key === "m" && activeView;
    const action: TaskAction | undefined = !modifier ? undefined
      : key === "k" ? activeView ? "complete" : view === "logbook" ? "restore" : "restoreFromTrash"
      : key === "backspace" && view !== "trash" ? "trash" : undefined;

    if (!(arrow && !modifier) && key !== "escape" && !enter && !selectAll && !action && !move) return;
    event.preventDefault();
    if (lifecycleNow.current || checklistNow.current || editingNow.current || (event.repeat && (enter || action || move))) return;
    setSelectedTodayProject(null);
    if (enter) {
      openEditor(task);
    } else if (action) {
      void changeLifecycle(selectedTasks.length ? selectedTasks : [task], action, event.currentTarget);
    } else if (move) {
      void openTaskMove(selectedTasks.length ? selectedTasks : [task], event.currentTarget);
    } else if (selectAll) {
      setSelection({ ids: new Set(visibleIds), anchor: task.id, active: task.id });
    } else if (key === "escape") {
      setSelection({ ...emptySelection, active: task.id });
    } else {
      const index = visibleIds.indexOf(task.id);
      const next = visibleIds[index + (key === "arrowup" ? -1 : 1)];
      if (!next) return;
      const extend = event.shiftKey;
      setSelection((current) => selectRow({ ...current, active: task.id }, visibleIds, next, extend, false));
      focusRow(next);
    }
  }

  function selectionControl(task: Task) {
    return {
      id: `edit-${task.id}`,
      tabIndex: task.id === activeRow ? 0 : -1,
      "aria-pressed": selection.ids.has(task.id),
      "aria-keyshortcuts": "Shift+F10",
      onClick: (event: MouseEvent<HTMLButtonElement>) => { void selectTask(event, task); },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => selectionKeys(event, task),
    };
  }

  async function animateCompletedRows(ids: ReadonlySet<string>) {
    const viewport = page.current;
    if (!viewport || document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const { top, bottom } = viewport.getBoundingClientRect();
    const animations: Animation[] = [];
    for (const row of viewport.querySelectorAll<HTMLElement>("[data-move-row]")) {
      if (!ids.has(row.dataset.moveRow ?? "")) continue;
      const bounds = row.getBoundingClientRect();
      if (bounds.bottom <= top || bounds.top >= bottom) continue;
      row.dataset.completing = "true";
      animations.push(row.animate([
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: 0.38 },
        { opacity: 0, translate: "0 -4px" },
      ], { duration: 230, easing: "ease-in", fill: "forwards" }));
    }
    await Promise.allSettled(animations.map(({ finished }) => finished));
  }

  async function changeLifecycle(
    targets: Task[],
    action: TaskAction,
    trigger?: HTMLButtonElement,
  ) {
    if (!targets.length || lifecycleNow.current || editingNow.current || checklistNow.current || savingNow.current
        || projectWritePending.current || areaMovePending.current || containerRestorePending.current) return;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setLifecycleError("");
    if (action !== "complete") setAnnouncement("");
    const ids = targets.map(({ id }) => id);
    try {
      if (editDraft && !await saveEdit(undefined, false)) return;
      const { value: updated, history, projects } = await invoke<TaskWriteWithProjects<Task[]>>("change_tasks", {
        ids, action, selection: selectionContext,
      });
      const removed = new Set(updated.map(({ id }) => id));
      if (action === "complete") await animateCompletedRows(removed);
      updateBusinessHistory(history);
      applyProjects(projects);
      const clearTasks = (current: Task[]) => current.filter(({ id }) => !removed.has(id));
      if (activeView) setTasks(clearTasks);
      else setHistory(clearTasks);
      const restoring = action === "restore" || action === "restoreFromTrash";
      if (restoring && updated.some(({ status }) => status === "pending")) {
        setStatus("loading");
        setLoadAttempt((attempt) => attempt + 1);
      }
      const subject = updated.length === 1 ? t("Task") : format("{count} tasks", { count: updated.length });
      const messages = {
        complete: format("{subject} completed and moved to Logbook.", { subject }),
        cancel: format("{subject} canceled and moved to Logbook.", { subject }),
        trash: format("{subject} moved to Trash.", { subject }),
      };
      if (restoring) {
        const counts = new Map<string, number>();
        for (const task of updated) {
          const destination = task.status === "pending" ? taskPath(task) : t("Logbook");
          counts.set(destination, (counts.get(destination) ?? 0) + 1);
        }
        showOutcome(counts.size === 1 ? format("{subject} restored to {name}.", { subject, name: counts.keys().next().value ?? "" })
          : format("Restored {items}.", { items: Array.from(counts, ([name, count]) => format("{count} to {name}", { count, name })).join(", ") }));
      } else {
        showOutcome(messages[action]);
      }
      focusAfterRemoval(removed, trigger !== undefined, action === "complete");
    } catch {
      setLifecycleError(targets.length === 1
        ? t("The task status couldn’t be changed. Try again.")
        : t("The selected tasks couldn’t be updated. Try again."));
      requestAnimationFrame(() => {
        const target = trigger?.isConnected ? trigger : document.getElementById(`lifecycle-${ids[0]}`);
        target?.focus();
      });
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function confirmPurge(tasks: Task[], trigger: HTMLElement) {
    const targets = tasks.flatMap(({ id, trashedAt }) => trashedAt ? [{ id, trashedAt }] : []);
    if (lifecycleNow.current || targets.length === 0) return;
    purgeTrigger.current = trigger;
    setPurgeError("");
    setPurgeTargets(targets);
  }

  function cancelPurge() {
    if (lifecycleNow.current) return;
    purgeDialog.current?.close();
    setPurgeTargets(null);
    requestAnimationFrame(() => purgeTrigger.current?.focus());
  }

  async function purgeConfirmed() {
    if (!purgeTargets || lifecycleNow.current) return;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setPurgeError("");
    setAnnouncement("");
    try {
      updateBusinessHistory(await invoke<BusinessHistory>("purge_trashed_tasks", { targets: purgeTargets }));
      const removed = new Set(purgeTargets.map(({ id }) => id));
      for (const id of removed) checklistHistory.current.delete(id);
      setHistory((current) => current.filter(({ id }) => !removed.has(id)));
      purgeDialog.current?.close();
      setPurgeTargets(null);
      showOutcome(purgeTargets.length === 1 ? t("Task permanently deleted.") : format("{count} tasks permanently deleted.", { count: purgeTargets.length }));
      if (selection.ids.size) focusAfterRemoval(removed);
      else requestAnimationFrame(() => document.getElementById("trash")?.focus());
    } catch {
      setPurgeError(t("Couldn’t confirm deletion. Try again or reopen Trash to refresh the list."));
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function editKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || guardComposition(event) || lifecycleNow.current) return;
    if (event.key === "Escape" && editDraft && !editingNow.current && !checklistNow.current) {
      event.preventDefault();
      closeEditor(editDraft.id);
    } else if (event.key === "Enter" && event.target instanceof Element &&
        (event.target.id === "edit-title" ||
          ((event.metaKey || event.ctrlKey) && !event.target.closest(".checklist, .inline-schedule")))) {
      event.preventDefault();
      void saveEdit();
    }
  }

  function updateCaptureTitle(value: string) {
    setTitle(value);
    if (value.trim()) {
      if (!captureDraft) setCaptureDraft({ id: crypto.randomUUID(), target: { ...localCaptureTarget, label: captureLabel } });
      if (saveError === "write") setSaveError(null);
    } else {
      setCaptureDraft(null);
      setChangingCaptureTarget(false);
      setSaveError(null);
    }
  }

  function retargetCapture(target: CaptureTarget) {
    setCaptureDraft((current) => current && { ...current, target });
    setSaveError(null);
  }

  async function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || !captureDraft || captureTargetMissing || savingNow.current || lifecycleNow.current
        || projectWritePending.current || areaMovePending.current || containerRestorePending.current
        || composing.current || performance.now() - compositionEndAt.current < 35) return;
    const { destination, day } = captureDraft.target;
    const savedDestination = captureDayLabel;
    savingNow.current = true;
    setSaving(true);
    setSaveError(null);
    setAnnouncement("");

    try {
      const { value: task, history, projects } = await invoke<TaskWriteWithProjects<Task>>("capture_task", {
        requestId: captureDraft.id,
        title: trimmed,
        areaId: destination.kind === "area" ? destination.id : null,
        projectId: destination.kind === "project" ? destination.id : null,
        headingId: destination.kind === "project" ? destination.headingId : null,
        plan: destination.kind === "standalone" ? { startDate: day } : null,
        selection: selectionContext,
      });
      updateBusinessHistory(history);
      applyProjects(projects);
      setTasks((current) => {
        if (task.status !== "pending" || task.trashedAt) return current.filter(({ id }) => id !== task.id);
        if (current.some(({ id }) => id === task.id)) return current.map((row) => row.id === task.id ? task : row);
        return [task, ...current];
      });
      setTitle("");
      setCaptureDraft(null);
      setChangingCaptureTarget(false);
      const matchesTarget = destinationKey(taskDestination(task)) === destinationKey(destination) && task.startDate === day;
      showOutcome(task.status === "pending" && !task.trashedAt
        ? format("Task added to {name}.", { name: matchesTarget ? savedDestination : activeDestination(task) })
        : t("Task already saved."));
    } catch (reason) {
      setSaveError(reason === "This capture destination is unavailable." ? "destination" : "write");
    } finally {
      savingNow.current = false;
      setSaving(false);
      input.current?.focus();
    }
  }

  async function reorderDay(replacements: Map<string, string>, restoreFocus: () => void) {
    if (!replacements.size || lifecycleNow.current || !orderForDay || todayOrderError || taskWriteBusy || projectWorking || editDraft) return;
    const entries = dayRows.map(({ key }) => replacements.get(key) ?? key);
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setLifecycleError("");
    try {
      const result = await invoke<TaskWrite<string[]>>("reorder_today", { day: today, expected: orderForDay, entries, selection: selectionContext });
      setTodayOrder({ day: today, entries: result.value });
      updateBusinessHistory(result.history);
      setAnnouncement(t("Today order updated."));
    } catch (reason) {
      setLifecycleError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t reorder Today. Try again."));
      setOrderAttempt((attempt) => attempt + 1);
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
      requestAnimationFrame(restoreFocus);
    }
  }

  function todayDropGroup(sources: Task[], placement: Placement) {
    const group = todayGroupByTask.get(placement.taskId);
    return group && sources.every((task) => todayGroupByTask.get(task.id) === group) ? group : null;
  }

  async function reorderDayByDrop(sources: Task[], placement: Placement) {
    const rows = todayDropGroup(sources, placement);
    if (!rows) return;
    const sourceKeys = new Set(sources.map(({ id }) => `task:${id}`));
    const kept = rows.filter(({ key }) => !sourceKeys.has(key));
    const target = kept.findIndex(({ key }) => key === `task:${placement.taskId}`);
    if (target < 0) return;
    kept.splice(target + Number(placement.side === "after"), 0, ...rows.filter(({ key }) => sourceKeys.has(key)));
    const replacements = new Map<string, string>();
    addOrderReplacements(replacements, rows, kept);
    await reorderDay(replacements, () => focusRow(sources[0].id));
  }

  function todayControls(inMenu = false) {
    if (!selectedTodayGroups.some((rows) => rows.length > 1)) return null;
    return <div className="day-order-controls" role="group" aria-label={t("Order in Today")}>
      {(["up", "down"] as const).map((direction) => {
        const replacements = new Map<string, string>();
        for (const rows of selectedTodayGroups) addOrderReplacements(replacements, rows, stepSelection(rows, selectedTodayKeys, direction));
        return <button key={direction} className="secondary" type="button"
          aria-disabled={!orderForDay || todayOrderError || taskWriteBusy || projectWorking || !replacements.size}
          onClick={(event) => {
            const control = inMenu ? closeSelectionMenu() : event.currentTarget;
            void reorderDay(replacements, () => control?.focus());
          }}>
          {direction === "up" ? t("Move up") : t("Move down")}
        </button>;
      })}
    </div>;
  }

  function selectionCommands(): SelectionCommand[] {
    if (!selectedTasks.length) return [];
    const command = (key: string, label: string, run: SelectionCommand["run"], disabled = taskWriteBusy, danger = false) =>
      ({ key, label, run, disabled, danger });
    if (!activeView) {
      const restore: TaskAction = view === "logbook" ? "restore" : "restoreFromTrash";
      return [
        command("restore", t("Restore selected"), (trigger) => void changeLifecycle(selectedTasks, restore, trigger)),
        view === "trash"
          ? command("remove", t("Permanently delete selected"), (trigger) => confirmPurge(selectedTasks, trigger), taskWriteBusy, true)
          : command("remove", t("Move selected to Trash"), (trigger) => void changeLifecycle(selectedTasks, "trash", trigger), taskWriteBusy, true),
        ...(view === "logbook" && selectedTask?.projectId && projects.some(({ id }) => id === selectedTask.projectId)
          ? [command("project", t("Open project"), () => { void navigateTo(`project:${selectedTask.projectId}`); })] : []),
      ];
    }
    const dateBusy = taskWriteBusy || projectWorking;
    const available = selectedTasks.filter((item) => !item.paused);
    const paused = selectedTasks.filter((item) => item.paused);
    return [
      ...(view === "today" && selectedTask ? [command("schedule", t("Schedule…"),
        (trigger) => openSchedule("task", selectedTask, selectedTask.paused ? "deadline" : "startDate", trigger,
          { switchField: !selectedTask.paused }), dateBusy)] : []),
      ...(selectedTask ? [command("edit", t("Edit task"), () => openEditor(selectedTask))] : []),
      ...(!selectedTask ? [command("complete", t("Complete selected"), (trigger) => void changeLifecycle(selectedTasks, "complete", trigger))] : []),
      command("move", t("Move…"), (trigger) => void openTaskMove(selectedTasks, trigger),
        taskWriteBusy || headingWorking || projectWorking || areaMoving),
      ...(selectedTask && !selectedTask.paused
        ? [command("start", selectedTask.startDate ? format("Start {date}", { date: formatDay(selectedTask.startDate) }) : t("Set start…"),
          (trigger) => openSchedule("task", selectedTask, "startDate", trigger), dateBusy)]
        : !selectedTask && !paused.length
          ? [command("start", t("Set start dates…"), (trigger) => openBatchStart(selectedTasks, trigger), dateBusy)] : []),
      ...(selectedTask ? [command("deadline", selectedTask.deadline ? format("Due {date}", { date: formatDay(selectedTask.deadline) }) : t("Set deadline…"),
        (trigger) => openSchedule("task", selectedTask, "deadline", trigger), dateBusy)] : []),
      command("tags", t("Tags…"), (trigger) => openTags("assign", trigger, selectedTasks)),
      ...(available.length ? [command("pause", t("Pause…"), (trigger) => openTaskPause(available, trigger))] : []),
      ...(paused.length ? [command("resume", t("Resume"), (trigger) => void setTasksPaused(paused, false, trigger))] : []),
      command("remove", t("Move selected to Trash"), (trigger) => void changeLifecycle(selectedTasks, "trash", trigger), taskWriteBusy, true),
    ];
  }

  function selectionButton(command: SelectionCommand, inMenu = false) {
    return <button key={command.key} type="button" disabled={command.disabled}
      className={command.danger ? "task-cancel" : "secondary"} data-command={command.key}
      aria-keyshortcuts={command.key === "move" ? shortcut("Shift+M") : undefined}
      onClick={(event) => {
        const trigger = inMenu ? closeSelectionMenu() : event.currentTarget;
        if (trigger) command.run(trigger);
      }}>{command.label}</button>;
  }

  function upcomingActions(row: UpcomingRow) {
    const chosen = upcomingFocusNode.current;
    const selectedDay = chosen?.id === row.item.id ? chosen.day : upcomingTaskDays.get(row.item.id);
    const canEdit = row.kind === "project" || (selection.ids.has(row.item.id) && selectedDay === row.day);
    function role(field: DateField, label: string) {
      const isStart = field === "startDate";
      const startDrag = (event: PointerEvent<HTMLElement>) => {
        if (taskWriteBusy || projectWorking || editDraft || !canMoveTasks()) return;
        dateDrag.start(event, [{ id: row.item.id, row, field, trigger: event.currentTarget }],
          new Set([row.day]), isStart ? null : deadlineDragHint);
      };
      return canEdit ? <button className="date-role date-drag-handle" type="button"
        data-date-role={field} aria-label={format(isStart ? "Change start for {name}" : "Change deadline for {name}", { name: row.item.title })}
        disabled={taskWriteBusy || projectWorking} onPointerDown={startDrag}
        onClick={(event) => openSchedule(row.kind, row.item, field, event.currentTarget, isStart ? { moveStart: true } : undefined)}>
        {label}
      </button> : <span className="date-role date-drag-handle" data-date-role={field} onPointerDown={startDrag}>{label}</span>;
    }

    return <div className="upcoming-actions">
      {row.start && role("startDate", t("Start"))}
      {row.due && role("deadline", t("Deadline"))}
    </div>;
  }

  function goToUpcomingDay(day: string, focusCapture: boolean) {
    if (day <= today) return;
    setUpcomingDay(day);
    setJumpDate(day);
    if (focusCapture) retargetCapture(standaloneCapture(day));
    requestAnimationFrame(() => {
      const target = focusCapture ? input.current : document.getElementById(`upcoming-${day}`);
      target?.focus();
    });
  }

  function renderActiveTask(task: Task, controls?: React.ReactNode, node?: UpcomingNode) {
    const secondaryNode = node && upcomingTaskDays.get(task.id) !== node.day;
    const chosenDay = task.id === editDraft?.id && node && editDay;
    const hasChosenDay = chosenDay && upcomingNodes(task, today, taskPaused(task)).some(({ day }) => day === chosenDay);
    const editing = editDraft?.id === task.id && (hasChosenDay ? chosenDay === node?.day : !secondaryNode);
    const selectionProps = selectionControl(task);
    const suffix = secondaryNode ? `-${node.day}` : "";
    const notes = Boolean(task.notes.trim());
    const progress = task.checklist.length ? checklistProgress(task.checklist) : "";
    const contentSummary = [notes && t("Notes"), progress].filter(Boolean).join(" · ");
    const showPath = !task.standalone && (view === "today" ? !groupToday :
      view === "upcoming" || view === "tomorrow" || view === "deadlines" || view === "anytime" || view === "someday");
    return (
      <li key={task.id} data-selected={selection.ids.has(task.id)} data-move-row={task.id}
        onContextMenu={(event) => rowContextMenu(event, task)}
        onKeyDown={editing ? editKeys : undefined}
        data-move-title={task.title} data-move-target={view === "today" ? todayOrderDestination
          : view === "inbox" || areaId || projectId ? destinationKey(taskDestination(task)) : undefined}>
        <div className="task-row" onDoubleClick={(event) => {
          if (editing || event.shiftKey || event.metaKey || event.ctrlKey || !(event.target instanceof Element)) return;
          if (event.target.closest("button, a")?.matches(":not(.task-title)")) return;
          if (node) upcomingFocusNode.current = { id: task.id, day: node.day };
          openEditor(task);
        }}>
          <button className="complete-task" id={`lifecycle-${task.id}${suffix}`} type="button" aria-label={format("Complete {name}", { name: task.title })} disabled={lifecycleBusy || checklistBusy} onClick={(event) => void changeLifecycle([task], "complete", event.currentTarget)} />
          {editing && editDraft ? (
            <div className="task-title-editor">
              {/* Use the same wrapping as the task button to size the field. */}
              <span className="task-title" aria-hidden="true">{editDraft.title}{"\u200b"}</span>
              <textarea
                className="task-title"
                id="edit-title"
                ref={focusEditTitle}
                rows={1}
                form="task-edit-form"
                aria-label={t("Title")}
                value={editDraft.title}
                readOnly={editingBusy || lifecycleBusy}
                onFocus={() => { if (node) upcomingFocusNode.current = { id: task.id, day: node.day }; }}
                onCompositionStart={() => { composing.current = true; }}
                onCompositionEnd={compositionEnded}
                onChange={(event) => {
                  const title = event.target.value.replace(/[\r\n]/g, "");
                  setEditDraft((current) => current && { ...current, title });
                }}
              />
            </div>
          ) : (
            <button className="task-title" type="button" {...selectionProps} id={`edit-${task.id}${suffix}`}
              tabIndex={secondaryNode ? 0 : selectionProps.tabIndex}
              onFocus={() => { if (node) upcomingFocusNode.current = { id: task.id, day: node.day }; }}
              onClick={(event) => {
                if (node) upcomingFocusNode.current = { id: task.id, day: node.day };
                selectionProps.onClick(event);
              }}
              onPointerDown={(event) => {
                if (!node && !editDraft && canMoveTasks()) {
                  const sources = selection.ids.has(task.id) ? selectedTasks : [task];
                  taskDrag.start(event, sources, new Set(sources.map((source) => destinationKey(taskDestination(source)))));
                }
              }}>
              {task.title}
            </button>
          )}
          {showPath && <span className="task-source">{taskPath(task)}</span>}
          {contentSummary && <button type="button" className="secondary task-summary" aria-haspopup="dialog"
            aria-label={format("{content} for {name}", { content: contentSummary, name: task.title })}
            onClick={(event) => readTaskContent(task, event.currentTarget)}>{contentSummary}</button>}
          {taskPaused(task) && view !== "someday" && <span className="task-status">
            {task.paused ? t("Paused") : t("Project paused")}</span>}
          {!node && task.deadline && <Deadline day={task.deadline} today={today} />}
          {controls}
        </div>
        {editing && editDraft && <div className="task-expansion">
          <div className="task-editor">
            <form className="task-fields" id="task-edit-form"
              onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}>
              <label htmlFor="edit-notes">{t("Notes")}</label>
              <textarea
                id="edit-notes"
                rows={3}
                value={editDraft.notes}
                readOnly={editingBusy || lifecycleBusy}
                onCompositionStart={() => { composing.current = true; }}
                onCompositionEnd={compositionEnded}
                onChange={(event) => {
                  const notes = event.target.value;
                  setEditDraft((current) => current && { ...current, notes });
                }}
              />
              {noteLinks(editDraft.notes).map((link) => (
                <button className="note-link" key={link} type="button" onClick={() => {
                  void openUrl(link).catch(() => setEditError(t("The link couldn’t be opened.")));
                }}>
                  {format("Open {link}", { link })}
                </button>
              ))}
              {editError && <p className="error" role="alert">{editError}</p>}
            </form>
            <Checklist
              taskId={task.id}
              items={task.checklist}
              history={checklistHistory.current}
              disabled={editingBusy || lifecycleBusy}
              save={(expected, next) => saveChecklist(task.id, expected, next)}
            />
            <div className="task-editor-details">
              <DateActions dates={task} paused={task.paused} disabled={taskWriteBusy} inline
                expanded={scheduleEditor?.inline ? scheduleEditor.field : undefined}
                onOpen={(field, trigger) => {
                  if (scheduleEditor?.inline && scheduleEditor.field === field) closeSchedule();
                  else openSchedule("task", task, field, trigger, { inline: true });
                }} />
              <button className="secondary" type="button" disabled={taskWriteBusy}
                onClick={(event) => openTags("assign", event.currentTarget, [task])}>{t("Tags…")}</button>
              {tagCatalog.tags.filter(({ id }) => membershipByTarget.get(`task:${task.id}`)?.has(id))
                .map(({ id, name }) => <span className="tag-label" key={id}>{name}</span>)}
            </div>
            {scheduleEditor?.inline && scheduleEditor.target.id === task.id && <ScheduleDialog
              key={scheduleEditor.field} {...scheduleEditor} today={today}
              onSave={(expected, dates) => saveInlineSchedule(task, expected, dates)} onClose={closeSchedule} />}
            <small className="task-editor-note">{t("Dates and checklist changes are saved separately.")}</small>
            <div className="edit-actions task-editor-actions">
              <button className="secondary task-editor-save" type="submit" form="task-edit-form" disabled={editingBusy || lifecycleBusy || checklistBusy}>{t("Save changes")}</button>
              <button className="secondary" type="button" disabled={editingBusy || lifecycleBusy || checklistBusy} onClick={() => closeEditor(task.id)}>
                {t("Discard changes")}
              </button>
              <ActionDisclosure label={t("More actions")}>
                <button className="secondary" type="button" disabled={taskWriteBusy}
                  onClick={(event) => task.paused ? void setTasksPaused([task], false, event.currentTarget)
                    : openTaskPause([task], event.currentTarget)}>{task.paused ? t("Resume task") : t("Pause task…")}</button>
                <button className="task-cancel" type="button" disabled={editingBusy || lifecycleBusy || checklistBusy}
                  onClick={(event) => void changeLifecycle([task], "cancel", event.currentTarget)}>{t("Cancel task")}</button>
                <button className="task-cancel" type="button" disabled={editingBusy || lifecycleBusy || checklistBusy}
                  onClick={(event) => void changeLifecycle([task], "trash", event.currentTarget)}>{t("Move to Trash")}</button>
              </ActionDisclosure>
            </div>
          </div>
        </div>}
      </li>
    );
  }

  function taskList(records: Task[], labels: { "aria-label"?: string; "aria-labelledby"?: string }) {
    if (records.length < denseTaskListSize) {
      return <ul {...labels} className="task-list">{records.map((task) => renderActiveTask(task))}</ul>;
    }
    const pendingRow = findFocus?.view === view && findFocus.id.startsWith("edit-") ? findFocus.id.slice(5) : null;
    const focusedRow = document.activeElement?.closest<HTMLElement>("[data-move-row]")?.dataset.moveRow;
    return <VirtualTaskList {...labels} items={records} pinnedIds={[activeRow, editDraft?.id, pendingRow, focusedRow]}
      render={renderActiveTask} />;
  }

  const commands = selectionCommands();
  const orderButtons = todayControls();
  const primaryKeys = activeView ? [selectedTask ? "edit" : "complete", "move"] : ["restore"];
  if (view === "today" && selectedTask) primaryKeys.push("schedule");
  const primaryCommands = primaryKeys.flatMap((key) => commands.find((command) => command.key === key) ?? []);


  return (
    <div className="workspace" data-native-titlebar={quickEntryAvailable || undefined} data-task-dragging={taskDrag.dragging || dateDrag.dragging || undefined} onKeyDown={workspaceKeys}
      onClickCapture={(event) => {
        if (taskDrag.suppressClick.current || dateDrag.suppressClick.current) {
          event.preventDefault();
          event.stopPropagation();
          taskDrag.suppressClick.current = false;
          dateDrag.suppressClick.current = false;
        }
      }}>
      {dateDrag.preview && <UpcomingDragPreview preview={dateDrag.preview} />}
      {taskDrag.preview && <TaskDragPreview preview={taskDrag.preview} options={moveOptions} />}
      <a className="sr-only skip-link" href={`#${view}`} onClick={(event) => {
        event.preventDefault();
        document.getElementById(view)?.focus();
      }}>{t("Skip to content")}</a>
      {quickEntryAvailable && <div className="workspace-titlebar" data-tauri-drag-region aria-hidden="true" />}
      <div ref={compactNav} className="workspace-nav" data-open={compactNavOpen || draggingOverNavigation || undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && compactNavOpen && compactNavToggle.current?.offsetWidth) {
            event.preventDefault();
            setCompactNavOpen(false);
            compactNavToggle.current.focus();
          }
        }}>
        <div className="compact-navigation">
          <span className="compact-view-title">{pageTitle}</span>
          <button type="button" id="compact-nav-toggle" ref={compactNavToggle}
            aria-expanded={Boolean(compactNavOpen || draggingOverNavigation)} aria-controls="workspace-sidebar" onClick={() => setCompactNavOpen((open) => !open)}>
            {compactNavOpen ? t("Close views") : t("Switch view")}
          </button>
        </div>
        <aside className="sidebar" id="workspace-sidebar">
          <div className="sidebar-shortcuts">
            <button type="button" className="nav-item view-menu-trigger" aria-keyshortcuts={shortcut("Shift+F")}
              disabled={taskWriteBusy || projectWorking} onClick={(event) => openViewMenu(event.currentTarget)}>
              <span className="search-mark" aria-hidden="true" />
              <span>{t("Quick Find…")}</span>
              <kbd aria-hidden="true">{shortcut("Shift+F").startsWith("Meta") ? "⇧⌘F" : "Ctrl+⇧+F"}</kbd>
            </button>
            {quickEntryAvailable && <button type="button" className="nav-item sidebar-action"
              onClick={() => {
                void invoke("open_quick_entry").catch(() => setLifecycleError(t("Quick Entry couldn’t open. Try again.")));
              }}><span className="add-mark" aria-hidden="true" />{t("Quick Entry…")}</button>}
            {quickEntryShortcut && !quickEntryShortcut.registered && <div className="shortcut-conflict sidebar-conflict">
              <p role="status">{format("“{keys}” is unavailable.", { keys: quickEntryShortcut.accelerator })}</p>
              <button className="nav-item" type="button" onClick={(event) => openShortcutSettings(event.currentTarget)}>
                {t("Change Quick Entry Shortcut…")}
              </button>
            </div>}
          </div>
          <nav className="workspace-navigation" aria-label={t("Workspace")}>
            <a className="nav-item" href="#inbox" data-move-target="inbox"
              aria-current={view === "inbox" ? "page" : undefined} onClick={(event) => void navigate(event, "inbox")}>
              {t("Inbox")}
              {inboxCount > 0 && <span className="nav-count">{inboxCount}</span>}
            </a>
            <a className="nav-item" href="#today" aria-current={view === "today" ? "page" : undefined}
              onClick={(event) => void navigate(event, "today")}>{t("Today")}</a>
            <a className="nav-item" href="#upcoming" aria-current={view === "upcoming" ? "page" : undefined}
              onClick={(event) => void navigate(event, "upcoming")}>{t("Upcoming")}</a>
            <a className="nav-item" href="#anytime" data-move-target="standalone" aria-current={view === "anytime" ? "page" : undefined}
              onClick={(event) => void navigate(event, "anytime")}>{t("Anytime")}</a>
            <a className="nav-item" href="#someday" aria-current={view === "someday" ? "page" : undefined}
              onClick={(event) => void navigate(event, "someday")}>{t("Someday")}</a>
          </nav>
          <nav className="areas-navigation" aria-label={t("Areas")}>
            <h2>{t("Areas")}</h2>
            {areas.map((item) => {
              const children = projects.filter((project) => project.areaId === item.id);
              const expanded = expandedAreas.has(item.id);
              return <div className="sidebar-area" key={item.id}>
                <a className="nav-item" href={`#area:${item.id}`} data-move-target={destinationKey({ kind: "area", id: item.id })}
                  aria-current={item.id === areaId ? "page" : undefined}
                  onClick={(event) => navigate(event, `area:${item.id}`)}><span className="area-mark" aria-hidden="true" />{item.name}</a>
                {children.length > 0 && <button className="nav-item area-expander" type="button" aria-expanded={expanded}
                  aria-controls={`area-project-nav-${item.id}`} aria-label={format("Projects in {name}", { name: item.name })}
                  onClick={() => toggleAreaProjects(item.id)} />}
                {children.length > 0 && <div className="sidebar-area-projects" id={`area-project-nav-${item.id}`} hidden={!expanded}>
                  {children.map((project) => projectLink(project, "nav-item"))}
                </div>}
              </div>;
            })}
            {areaStatus === "error" && (
              <button type="button" className="nav-item" onClick={() => {
                setAreaStatus("loading");
                setAreaLoadAttempt((attempt) => attempt + 1);
              }}>{t("Retry loading areas")}</button>
            )}
          </nav>
          <nav className="areas-navigation" aria-label={t("Unassigned projects")}>
            <h2>{t("Projects")}</h2>
            {projects.filter((item) => item.areaId === null).map((item) => projectLink(item, "nav-item"))}
            {projectStatus === "error" && (
              <button type="button" className="nav-item" onClick={() => {
                setProjectStatus("loading");
                setProjectLoadAttempt((attempt) => attempt + 1);
              }}>{t("Retry loading projects")}</button>
            )}
          </nav>
          {taskDrag.dragging && projects.length > 0 && <div className="drag-destinations" aria-label={t("Project drop destinations")}>
            <h2>{t("Drop on a project or heading")}</h2>
            {moveOptions.filter(({ destination }) => destination.kind === "project").map(({ destination, label }) => (
              <div className="nav-item" key={destinationKey(destination)} data-move-target={destinationKey(destination)}>{label}</div>
            ))}
          </div>}
          <nav className="history-navigation" aria-label={t("History")}>
            <a className="nav-item" href="#logbook" aria-current={view === "logbook" ? "page" : undefined} onClick={(event) => void navigate(event, "logbook")}>
              {t("Logbook")}
            </a>
            <a className="nav-item" href="#archive" aria-current={isContainerArchive ? "page" : undefined}
              onClick={(event) => navigate(event, "archive")}>
              {t("Archive")}
            </a>
            <a className="nav-item" href="#trash" aria-current={view === "trash" ? "page" : undefined} onClick={(event) => void navigate(event, "trash")}>
              {t("Trash")}
            </a>
          </nav>
        </aside>
      </div>

      <div className="workspace-body">
      <main className="page" ref={page} onClick={(event) => void deselectOnBackground(event)}>
        <div className="content">
          {shortcutSettings && <QuickEntryShortcutDialog onClose={closeShortcutSettings} />}
          <header className="page-heading">
            <div className="page-title">
              <h1 id={view} tabIndex={-1}>{pageTitle}</h1>
              {(view === "today" || view === "tomorrow") && (
                <time className="view-date" dateTime={view === "today" ? today : tomorrow}>
                  {formatDay(view === "today" ? today : tomorrow, "full")}
                </time>
              )}
              {view === "today" && <p className="view-scope">{t("Open work scheduled to start or due by today.")}</p>}
              {view === "upcoming" && <p className="view-scope">{t("Start dates and deadlines from tomorrow onward.")}</p>}
            </div>
          </header>
          {searchReturn && <button className="secondary search-return" type="button" aria-keyshortcuts="Alt+ArrowLeft"
            onClick={() => void returnToSearchOrigin()}>{t("Back to search origin")}</button>}
          {tagError && <p role="alert">{t("Tags couldn’t load.")} <button type="button" className="secondary"
            onClick={() => void refreshTags()}>{t("Retry tags")}</button></p>}
          {tagDialog && <TagDialog mode={tagDialog.mode} catalog={tagCatalog} tasks={tagDialog.tasks}
            selectedProjects={tagDialog.projects} projects={projects.map((item) => {
              const parent = areas.find(({ id }) => id === item.areaId);
              return { ...item, path: parent ? `${parent.name} / ${item.title}` : item.title };
            })} onEdit={editTags} onClose={closeTags} />}
          {activeView && !tagId && tagCatalog.tags.length > 0 && <div className="tag-toolbar">
            <details>
              <summary id="active-tag-filter">{t("Filter by tags")}{activeTagFilters.length ? ` (${activeTagFilters.length})` : ""}</summary>
              <fieldset className="tag-fields">
                <legend>{t("Match all selected tags")}</legend>
                <ul className="tag-options">{tagCatalog.tags.map(({ id, name }) => <li key={id}><label>
                  <input type="checkbox" checked={activeTagFilters.includes(id)} onChange={(event) => {
                    const checked = event.target.checked;
                    setViewTagFilters((current) => checked ? [...current, id] : current.filter((tag) => tag !== id));
                  }} />{name}
                </label></li>)}</ul>
              </fieldset>
            </details>
            {activeTagFilters.map((id) => {
              const name = tagCatalog.tags.find((tag) => tag.id === id)?.name ?? id;
              return <button key={id} type="button" className="tag-chip" aria-label={format("Remove filter {name}", { name })}
                onClick={() => {
                  setViewTagFilters((current) => current.filter((tag) => tag !== id));
                  document.getElementById("active-tag-filter")?.focus();
                }}>{name} ×</button>;
            })}
            {!!activeTagFilters.length && <button type="button" className="secondary" onClick={() => {
              setViewTagFilters(() => []);
              document.getElementById("active-tag-filter")?.focus();
            }}>{t("Clear tag filters")}</button>}
            {view === "inbox" && status === "ready" && activeTagFilters.length > 0 && <span className="tag-label" role="status">
              {visibleTasks.length === 1 ? t("1 matching task") : format("{count} matching tasks", { count: visibleTasks.length })}
            </span>}
          </div>}
          {projectArea && <a className="project-parent" href={`#area:${projectArea.id}`}
            onClick={(event) => navigate(event, `area:${projectArea.id}`)}>{projectArea.name}</a>}
          {project && (
            <>
              <div className="project-actions" role="group" aria-label={t("Project management")}>
                <ActionDisclosure label={t("Project actions")}>
                  <button className="secondary" type="button" disabled={taskWriteBusy || headingWorking || headingStatus !== "ready"}
                    onClick={(event) => void openHeadingDialog("edit", "new", closeActionDisclosure(event.currentTarget))}>{t("New Heading…")}</button>
                  <button type="button" className="secondary" disabled={taskWriteBusy || projectWorking}
                    onClick={(event) => openTags("assign", closeActionDisclosure(event.currentTarget), [], [project.id])}>{t("Tags…")}</button>
                  {tagCatalog.tags.filter(({ id }) => membershipByTarget.get(`project:${project.id}`)?.has(id))
                    .map(({ id, name }) => <span className="tag-label" key={id}>{name}</span>)}
                  <button className="secondary" type="button" disabled={projectWorking || taskWriteBusy || areaStatus !== "ready"}
                    onClick={(event) => void openProjectEditor(project, project.areaId, event.currentTarget)}>{t("Edit project…")}</button>
                  <button className="secondary" type="button" aria-disabled={taskWriteBusy || projectWorking || projectIndex === 0}
                    onClick={() => { if (!taskWriteBusy) void moveProject("up"); }}>{t("Move up")}</button>
                  <button className="secondary" type="button" aria-disabled={taskWriteBusy || projectWorking || projectIndex === projectSiblings.length - 1}
                    onClick={() => { if (!taskWriteBusy) void moveProject("down"); }}>{t("Move down")}</button>
                  <DateActions dates={project} paused={project.paused} disabled={taskWriteBusy || projectWorking}
                    onOpen={(field, trigger) => openSchedule("project", project, field, closeActionDisclosure(trigger))} />
                  <button className="secondary" type="button" disabled={projectWorking || taskWriteBusy}
                    onClick={(event) => {
                      closeActionDisclosure(event.currentTarget);
                      void toggleProjectPause();
                    }}>{project.paused ? t("Resume project") : t("Pause project")}</button>
                  <button className="secondary" type="button" disabled={projectWorking || taskWriteBusy}
                    onClick={(event) => void openProjectEnd("complete", event.currentTarget)}>{t("Complete Project…")}</button>
                  <button className="task-cancel" type="button" disabled={projectWorking || taskWriteBusy}
                    onClick={(event) => void openProjectEnd("cancel", event.currentTarget)}>{t("Cancel Project…")}</button>
                  <button className="secondary" type="button" disabled={projectWorking || taskWriteBusy}
                    onClick={(event) => void openContainerArchive({ kind: "project", id: project.id, name: project.title }, event.currentTarget)}>
                    {t("Archive Project…")}
                  </button>
                </ActionDisclosure>
              </div>
              <dialog ref={pauseProjectDialog} aria-labelledby="project-pause-title" aria-describedby="project-pause-description">
                <h2 id="project-pause-title">{t("Pause project?")}</h2>
                <p id="project-pause-description">{t("Pausing clears the project’s start date and Tonight setting. Its deadline and its tasks’ dates are kept.")}</p>
                <div className="edit-actions">
                  <button className="secondary" type="button" autoFocus onClick={() => pauseProjectDialog.current?.close()}>{t("Cancel")}</button>
                  <button type="button" onClick={() => void toggleProjectPause(true)}>{t("Pause")}</button>
                </div>
              </dialog>
              {project.notes && <details className="project-notes" id="project-notes">
                <summary>{t("Notes")} <span className="project-notes-summary">{project.notes.split("\n", 1)[0]}</span></summary>
                <p>{project.notes}</p>
              </details>}
              <div className="project-progress">
                <progress aria-label={t("Project progress")} value={project.progress.completed} max={project.progress.total || 1} />
                <span>{format("{done} of {total} tasks complete", { done: project.progress.completed, total: project.progress.total })}</span>
                {project.paused && <span>{t("Project paused")}</span>}
                {project.startDate && <time dateTime={project.startDate}>{format("Start {date}", { date: formatDay(project.startDate) })}</time>}
                {project.deadline && <Deadline day={project.deadline} today={today} />}
              </div>
            </>
          )}
          {area && (
            <div className="area-actions">
              <ActionDisclosure key={area.id} label={t("Area actions")}>
                <button className="secondary" type="button" disabled={projectStatus !== "ready" || projectWorking || taskWriteBusy}
                  onClick={(event) => void openProjectEditor(null, area.id, closeActionDisclosure(event.currentTarget))}>{t("New Project…")}</button>
                <button className="secondary" type="button" disabled={areaMoving || taskWriteBusy}
                  onClick={(event) => void openAreaEditor(area, closeActionDisclosure(event.currentTarget))}>{t("Rename…")}</button>
                <button className="secondary" type="button" aria-disabled={areaMoving || areaIndex === 0}
                  onClick={() => void moveArea("up")}>{t("Move up")}</button>
                <button className="secondary" type="button" aria-disabled={areaMoving || areaIndex === areas.length - 1}
                  onClick={() => void moveArea("down")}>{t("Move down")}</button>
                <button className="task-cancel" type="button" disabled={areaMoving || projectWorking || taskWriteBusy}
                  onClick={(event) => void openContainerArchive({ kind: "area", id: area.id, name: area.name }, closeActionDisclosure(event.currentTarget))}>
                  {t("Archive Area…")}
                </button>
              </ActionDisclosure>
            </div>
          )}
          {areaError && <p className="error" role="alert">{areaError}</p>}
          {areaEditor && <AreaNameDialog area={areaEditor === "new" ? null : areaEditor}
            onClose={closeAreaEditor} onSaved={areaSaved} />}
          {projectError && <p className="error" role="alert">{projectError}</p>}
          {projectEditor && <ProjectDialog project={projectEditor.project} defaultArea={projectEditor.defaultArea} areas={areas}
            onClose={closeProjectEditor} onSaved={projectSaved} />}
          {endingProject && <ProjectEndDialog target={endingProject} selection={selectionContext}
            onClose={closeProjectEnd} onFinished={projectEnded} />}
          {headingError && <p className="error" role="alert">{headingError}</p>}
          {headingEditor && <NameDialog controlId="heading-title"
            existingId={headingEditor === "new" ? undefined : headingEditor.id}
            name={headingEditor === "new" ? "" : headingEditor.title}
            title={headingEditor === "new" ? t("New Heading") : t("Rename Heading")}
            label="Title" submitLabel={headingEditor === "new" ? t("Create Heading") : t("Save title")}
            onClose={closeHeadingDialog} onSave={saveHeading} />}
          {deletingHeading && <HeadingDeleteDialog heading={deletingHeading} selection={selectionContext}
            onClose={closeHeadingDialog} onDeleted={headingDeleted} />}
          {movingTasks && <TaskMoveDialog count={movingTasks.length} onClose={closeTaskMove}
            options={moveOptions.filter(({ destination }) => movingTasks.some((task) =>
              destinationKey(taskDestination(task)) !== destinationKey(destination)))}
            onMove={(option) => moveTasks(movingTasks, option)} />}
          {archivingContainer && <ContainerArchiveDialog target={archivingContainer}
            onClose={closeContainerArchive} onArchived={containerArchived} />}
          {area && <section className="area-projects" aria-labelledby="area-projects-title">
            <div className="date-view-actions">
              <h2 id="area-projects-title">{t("Projects")}</h2>
              <a href="#area-direct-tasks" onClick={(event) => {
                event.preventDefault();
                focusSection("area-direct-tasks");
              }}>{t("Direct tasks")}</a>
            </div>
            {projectStatus === "loading" && <p role="status">{t("Opening projects…")}</p>}
            {projectStatus === "error" && <p role="alert">{t("Projects couldn’t open.")}</p>}
            {projectStatus === "ready" && (projects.some((item) => item.areaId === area.id && matchesTags("project", item.id))
              ? <div className="area-project-list">{projects.filter((item) => item.areaId === area.id && matchesTags("project", item.id)).map((item) => projectLink(item, "project-link"))}</div>
              : <p>{t("No projects in this area.")}</p>)}
          </section>}
          {captureVisible && <form className="capture" onSubmit={addTask}>
            <label className="sr-only" htmlFor="task-title">{t("New task")}</label>
            <div className="capture-controls">
              <input id="task-title" ref={input} value={title} readOnly={saving}
                aria-describedby={captureTargetMissing ? "capture-destination capture-destination-error" : "capture-destination"}
                onKeyDown={(event) => {
                  if (guardComposition(event)) return;
                  if (event.key === "Escape" && view === "today" && !title.trim() && !savingNow.current) {
                    event.preventDefault();
                    setCaptureRequested(false);
                    document.getElementById("workspace-new-task")?.focus();
                  }
                }}
                onCompositionStart={() => { composing.current = true; }}
                onCompositionEnd={compositionEnded}
                onChange={(event) => updateCaptureTitle(event.target.value)}
                placeholder={t("What needs doing?")} autoComplete="off" />
              <button type="submit" disabled={saving || !title.trim() || captureTargetMissing}>
                {saving ? t("Adding…") : saveError === "write" ? t("Try again") : t("Add task")}
              </button>
            </div>
            <div className="capture-destination">
              <span id="capture-destination">{format("Save to {name}", { name: captureDayLabel })}</span>
              {captureDraft && <button className="secondary" type="button" disabled={saving}
                aria-expanded={changingCaptureTarget} aria-controls="capture-destination-picker"
                onClick={() => setChangingCaptureTarget((open) => !open)}>{t("Change destination…")}</button>}
            </div>
            {captureDraft && <fieldset id="capture-destination-picker" className="capture-destination-picker"
              disabled={saving} hidden={!changingCaptureTarget}>
              <legend className="sr-only">{t("Change destination…")}</legend>
              <label>{t("Destination")}
                <select value={captureTargetMissing ? "" : captureKey} onChange={(event) => {
                  const option = moveOptions.find(({ destination }) => destinationKey(destination) === event.target.value);
                  if (option) retargetCapture({ ...option, day: option.destination.kind === "standalone" ? captureTarget.day : null });
                }}>
                  {captureTargetMissing && <option value="" disabled>{t("Choose a destination")}</option>}
                  {moveOptions.map((option) => <option key={destinationKey(option.destination)}
                    value={destinationKey(option.destination)}>{option.label}</option>)}
                </select>
              </label>
              {captureTarget.destination.kind === "standalone" && <label>{t("Start date")}
                <input type="date" min="0001-01-01" max="9999-12-31" value={captureTarget.day ?? ""}
                  onChange={(event) => retargetCapture(standaloneCapture(event.target.value || null))} />
              </label>}
            </fieldset>}
            {captureHeading !== undefined && projectHeadings.length > 0 && <div className="capture-heading">
              <label htmlFor="capture-heading">{t("Heading")}</label>
              <select id="capture-heading" value={captureTargetMissing ? "__unavailable" : captureHeading ?? ""} disabled={saving} onChange={(event) => {
                const next = event.target.value || null;
                setCaptureHeadingId(next);
                const option = moveOptions.find(({ destination }) =>
                  destination.kind === "project" && destination.id === projectId && destination.headingId === next);
                if (option) retargetCapture({ ...option, day: null });
              }}>
                {captureTargetMissing && <option value="__unavailable" disabled>{t("Choose a destination")}</option>}
                <option value="">{t("Ungrouped")}</option>
                {projectHeadings.map((heading) => <option key={heading.id} value={heading.id}>{heading.title}</option>)}
              </select>
            </div>}
            {captureTargetMissing && <div className="capture-destination-error">
              <p id="capture-destination-error" className="error" role="alert">{t("This capture destination is unavailable.")}</p>
              {captureDraft && <button className="secondary" type="button" onClick={() => {
                retargetCapture(inboxCapture);
                input.current?.focus();
              }}>{t("Use Inbox")}</button>}
            </div>}
            {saveError === "write" && <p className="error" role="alert">{t("Task couldn’t be saved. Your draft is still here.")}</p>}
          </form>}
          {isContainerArchive && <>
            {containerArchiveStatus === "loading" && <p role="status">{t("Opening Archive…")}</p>}
            {containerArchiveStatus === "error" && <div role="alert">
              <p>{t("Archive couldn’t open.")}</p>
              <button type="button" onClick={() => void loadContainerArchive()}>{t("Try again")}</button>
            </div>}
            {containerArchiveError && <p className="error" role="alert">{containerArchiveError}</p>}
            {containerArchiveStatus === "ready" && archived && <ContainerArchiveList containers={archived}
              restoring={restoringContainer} onRestore={(target) => void restoreContainer(target)} />}
          </>}
          {archiveView && historyStatus === "loading" && <p role="status">{format("Opening {name}…", { name: pageTitle })}</p>}
          {archiveView && historyStatus === "error" && (
            <div role="alert">
              <p>{format("{name} couldn’t open.", { name: pageTitle })}</p>
              <button type="button" onClick={() => void loadArchive(archiveView)}>{t("Try again")}</button>
            </div>
          )}
          {view === "logbook" && historyStatus === "ready" && (
            <>
              <label className="history-filter" htmlFor="history-filter">{t("Show")}
                <select id="history-filter" value={historyFilter} disabled={lifecycleBusy} onChange={(event) => {
                  setSelection(emptySelection);
                  setHistoryFilter(event.target.value as HistoryFilter);
                }}>
                  <option value="completed">{t("Completed")}</option>
                  <option value="canceled">{t("Canceled")}</option>
                  <option value="all">{t("All activity")}</option>
                </select>
              </label>
              {historyDays.size === 0 && <p className="empty">{t("No matching activity.")}</p>}
              {Array.from(historyDays, ([day, entries]) => (
                <section className="history-day" key={day}>
                  <h2>{formatDay(day, "full")}</h2>
                  <ul className="task-list" aria-label={formatDay(day, "full")}>
                    {entries.map((task) => "canReopen" in task ? (
                      <li className="history-row project-history-row" key={`project:${task.id}`}
                        id={`log-project-${task.id}`} tabIndex={-1}>
                        <div>
                          <strong>{task.title}</strong>
                          <span className="task-status">{t("Project ·")} {task.status === "completed" ? t("Completed") : t("Canceled")}</span>
                        </div>
                        <button className="secondary" type="button" aria-label={format("Reopen {name}", { name: task.title })}
                          disabled={lifecycleBusy || !task.canReopen} onClick={(event) => void reopenProject(task, event.currentTarget)}>
                          {t("Reopen project")}
                        </button>
                        {!task.canReopen && <span className="task-status">{t("Restore from Archive first.")}</span>}
                      </li>
                    ) : (
                      <li className="history-row" key={`task:${task.id}`} data-selected={selection.ids.has(task.id)} onContextMenu={(event) => rowContextMenu(event, task)}>
                        <div>
                          <button className="task-title" type="button" {...selectionControl(task)} id={`log-task-${task.id}`}>{task.title}</button>
                          <span className="task-status">{task.status === "completed" ? t("Completed") : t("Canceled")} · {activeDestination(task)}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </>
          )}
          {view === "trash" && historyStatus === "ready" && (
            history.length === 0 ? <p className="empty">{t("Trash is empty.")}</p> : (
              <>
                <ActionDisclosure label={t("Trash actions")}>
                  <button className="task-cancel" type="button" disabled={lifecycleBusy}
                    onClick={(event) => confirmPurge(history, closeActionDisclosure(event.currentTarget))}>{t("Empty Trash")}</button>
                </ActionDisclosure>
                <ul className="task-list" aria-label={t("Trashed tasks")}>
                  {history.map((task) => {
                    const location = trashLocation(task);
                    return <li className="history-row" key={task.id} data-selected={selection.ids.has(task.id)} onContextMenu={(event) => rowContextMenu(event, task)}>
                      <div>
                        <button className="task-title" type="button" {...selectionControl(task)} id={`log-task-${task.id}`}>{task.title}</button>
                        <div className="task-status">
                          {task.status !== "pending" && <>{task.status === "completed" ? t("Completed") : t("Canceled")} · </>}
                          {format("Originally in {name}", { name: location.original })}
                        </div>
                        <div className="task-status">
                          {format("Restores to {name}", { name: location.destination })}
                          {location.unavailable && <> · {t("Original location is unavailable")}</>}
                        </div>
                      </div>
                    </li>;
                  })}
                </ul>
              </>
            )
          )}
          {readingTask && <TaskReadPreview {...readingTask.task} section={readingTask.section} onClose={closeTaskContent} />}
          {viewMenuOpen && <QuickFind views={viewChoices} recentViews={recentViews} today={today} viewsOnly={viewMenuOnly}
            onCancel={closeViewMenu} onOpen={openFindResult} />}
          {keyboardHelpOpen && <dialog ref={keyboardHelp} aria-labelledby="keyboard-help-title"
            onCancel={(event) => { event.preventDefault(); closeKeyboardHelp(); }}>
            <h2 id="keyboard-help-title">{t("Keyboard shortcuts")}</h2>
            <dl className="keyboard-shortcuts">
              <dt>{t("New task")}</dt><dd>⌘N</dd>
              <dt>{t("Quick Find")}</dt><dd>⇧⌘F</dd>
              <dt>{t("Selected task actions")}</dt><dd>⇧F10</dd>
              <dt>{t("Move…")}</dt><dd>⇧⌘M</dd>
              <dt>{t("Complete or restore tasks")}</dt><dd>⌘K</dd>
              <dt>{t("Move to Trash")}</dt><dd>⌘⌫</dd>
              <dt>{t("Undo")} / {t("Redo")}</dt><dd>⌘Z / ⇧⌘Z</dd>
              <dt>{t("Back to search origin")}</dt><dd>⌥←</dd>
            </dl>
            <button className="secondary" type="button" onClick={closeKeyboardHelp}>{t("Close")}</button>
          </dialog>}
          {scheduleEditor && !scheduleEditor.inline && <ScheduleDialog {...scheduleEditor} today={today} batch={Boolean(scheduleEditor.tasks)}
            onSave={(expected, dates) => saveSchedule(scheduleEditor.target, expected, dates, scheduleEditor.tasks)} onClose={closeSchedule} />}
          {pauseTargets && <dialog ref={pauseTaskDialog} aria-labelledby="task-pause-title" aria-describedby="task-pause-description"
            onCancel={(event) => { event.preventDefault(); if (!lifecycleNow.current) closeTaskPause(); }}>
            <h2 id="task-pause-title">{pauseTargets.length === 1 ? t("Pause task?") : format("Pause {count} tasks?", { count: pauseTargets.length })}</h2>
            <p id="task-pause-description">{t("Pausing clears the start date and Tonight setting. Deadlines are kept.")}</p>
            {pauseError && <p className="error" role="alert">{pauseError}</p>}
            <div className="edit-actions">
              <button type="button" className="secondary" autoFocus disabled={lifecycleBusy} onClick={closeTaskPause}>{t("Cancel")}</button>
              <button type="button" disabled={lifecycleBusy} onClick={() => void setTasksPaused(pauseTargets, true, null)}>{t("Pause")}</button>
            </div>
          </dialog>}
          {purgeTargets && (
            <dialog ref={purgeDialog} aria-labelledby="purge-title" aria-describedby="purge-description" onCancel={(event) => {
              event.preventDefault();
              cancelPurge();
            }}>
              <h2 id="purge-title">{purgeTargets.length === 1 ? t("Permanently delete 1 task?") : format("Permanently delete {count} tasks?", { count: purgeTargets.length })}</h2>
              <p id="purge-description">{t("Deleted tasks can no longer be restored.")}</p>
              {purgeError && <p className="error" role="alert">{purgeError}</p>}
              <div className="edit-actions">
                <button className="secondary" type="button" autoFocus disabled={lifecycleBusy} onClick={cancelPurge}>{t("Cancel")}</button>
                <button className="danger-button" type="button" disabled={lifecycleBusy} onClick={() => void purgeConfirmed()}>
                  {lifecycleBusy ? t("Deleting…") : t("Delete permanently")}
                </button>
              </div>
            </dialog>
          )}
          {activeView && status === "loading" && <p role="status">{format("Opening {name}…", { name: pageTitle })}</p>}
          {activeView && status === "error" && (
            <div role="alert">
              <p>{format("{name} couldn’t open.", { name: pageTitle })}</p>
              <button type="button" onClick={() => {
                setStatus("loading");
                setLoadAttempt((attempt) => attempt + 1);
              }}>
                {t("Try again")}
              </button>
            </div>
          )}
          {activeView && status === "ready" && (
            <>
              {tagId ? (
                <section className="tag-results" aria-label={t("Tag results")}>
                  <div className="date-view-actions">
                    <p>{t("Active tasks and projects in all locations")}</p>
                    {!searchReturn && <button className="secondary" type="button" onClick={() => void navigateTo(tagBack.current)}>
                      {t("Back to previous view")}
                    </button>}
                  </div>
                  {tagError ? <p className="empty">{t("Tags couldn’t load.")}</p>
                    : !displayedTag ? <p className="empty">{t("This tag is unavailable.")}</p> : (() => {
                      const taggedProjects = projects.filter((item) => matchesTags("project", item.id));
                      if (!visibleTasks.length && !taggedProjects.length) return <p className="empty">{t("No active items use this tag.")}</p>;
                      return <ul className="task-list" aria-label={t("Tag results")}>
                        {visibleTasks.map((task) => <li className="tag-result-row" key={task.id}>
                          <button type="button" className="task-title" onClick={() => openOriginalTask(task)}>{task.title}</button>
                          <span>{taskPath(task)}</span>
                        </li>)}
                        {taggedProjects.map((item) => <li className="tag-result-row" key={`project:${item.id}`}>
                          {projectLink(item, "project-link")}
                          <span>{areas.find(({ id }) => id === item.areaId)?.name ?? t("Project")}</span>
                        </li>)}
                      </ul>;
                    })()}
                </section>
              ) : view === "today" ? (
                <>
                  <div className="date-view-actions today-view-actions">
                    <label><input type="checkbox" checked={groupToday} onChange={(event) => {
                      setSelection(emptySelection);
                      setSelectedTodayProject(null);
                      setGroupToday(event.target.checked);
                    }} /> {t("Group by project")}</label>
                  </div>
                  {todayOrderError && <p role="alert">{t("Today order couldn’t load.")} <button type="button" className="secondary"
                    onClick={() => setOrderAttempt((attempt) => attempt + 1)}>{t("Try again")}</button></p>}
                  {projectStatus === "loading" && <p role="status">{t("Opening projects…")}</p>}
                  {projectStatus === "ready" && dayGroups.map(({ id, title, groups }) => {
                    if (groups.size === 0 && id !== "daytime") return null;
                    return <section className="date-section" key={id} aria-labelledby={`today-${id}`}>
                      <h2 id={`today-${id}`}>{title}</h2>
                      {groups.size === 0 && <p className="empty">{t("No tasks or projects planned for this section.")}</p>}
                      {Array.from(groups, ([owner, rows]) => {
                        const project = projects.find(({ id }) => id === owner);
                        const label = project?.title ?? (groupToday ? t("Outside projects") : title);
                        return <div key={owner ?? "outside"} className="today-group">
                          {groupToday && <h3>{project
                            ? <a href={`#project:${project.id}`} onClick={(event) => navigate(event, `project:${project.id}`)}>{label}</a>
                            : label}</h3>}
                          <ul className="task-list" aria-label={label}>
                            {rows.map((row) => row.kind === "task"
                              ? renderActiveTask(row.item)
                              : <li className="dated-project today-project" key={row.key}
                                data-selected={showSelectedProject && selectedTodayProject === row.item.id}>
                                {rows.length > 1 && <input type="checkbox" className="today-project-selection"
                                  aria-label={format("Select {name} for ordering", { name: row.item.title })}
                                  disabled={taskWriteBusy || Boolean(editDraft)}
                                  checked={showSelectedProject && selectedTodayProject === row.item.id}
                                  onChange={(event) => {
                                    setSelection(emptySelection);
                                    setSelectedTodayProject(event.target.checked ? row.item.id : null);
                                  }} />}
                                {projectLink(row.item, "project-link")}
                                {row.item.deadline && <Deadline day={row.item.deadline} today={today} />}
                              </li>)}
                          </ul>
                        </div>;
                      })}
                    </section>;
                  })}
                  {projectStatus === "error" && <p role="alert">{t("Projects couldn’t open. Retry from the sidebar.")}</p>}
                </>
              ) : view === "upcoming" ? (
                <>
                  <form className="jump-date" onSubmit={(event) => {
                    event.preventDefault();
                    goToUpcomingDay(jumpDate || upcomingCaptureDay, false);
                  }}>
                    <label htmlFor="upcoming-jump">{t("Jump to date")}</label>
                    <input id="upcoming-jump" type="date" min={tomorrow} max="9999-12-31"
                      value={jumpDate === "" || (jumpDate && jumpDate >= tomorrow) ? jumpDate : upcomingCaptureDay} onChange={(event) => setJumpDate(event.target.value)} required />
                    <button className="secondary" type="submit">{t("Go")}</button>
                  </form>
                  {projectStatus === "loading" && <p role="status">{t("Opening projects…")}</p>}
                  {projectStatus === "error" && <p role="alert">{t("Projects couldn’t open. Retry from the sidebar.")}</p>}
                  {projectStatus === "ready" && upcomingDates.map((day) => {
                    const rows = upcomingGroups.get(day) ?? [];
                    return <section className="date-section upcoming-day" key={day} aria-labelledby={`upcoming-${day}`}
                      data-upcoming-day={day}>
                      <div className="date-view-actions">
                        <h2 id={`upcoming-${day}`} tabIndex={-1}>{formatDay(day, "full")}</h2>
                        <button className="secondary" type="button" aria-label={format("New task for {date}", { date: formatDay(day, "full") })}
                          disabled={saving} onClick={() => goToUpcomingDay(day, true)}>{t("Add task here")}</button>
                      </div>
                      {!rows.length ? <p className="empty">{t("No tasks or projects scheduled for this date.")}</p>
                        : <ul className="task-list" aria-labelledby={`upcoming-${day}`}>
                          {rows.map((row) => row.kind === "task" ? renderActiveTask(row.item, upcomingActions(row), row)
                            : <li className="dated-project" key={row.key}>
                              {projectLink(row.item, "project-link")}
                              {upcomingActions(row)}
                            </li>)}
                        </ul>}
                    </section>;
                  })}
                </>
              ) : view === "anytime" || view === "someday" ? (
                <>
                  {projectStatus === "loading" && <p role="status">{t("Opening projects…")}</p>}
                  {projectStatus === "error" && <p role="alert">{t("Projects couldn’t open. Retry from the sidebar.")}</p>}
                  {projectStatus === "ready" && (() => {
                    const cards = projects.filter((item) => matchesTags("project", item.id) && (view === "someday" ? item.paused : isAnytime(item, today, item.paused)));
                    if (!cards.length && !visibleTasks.length) return <p className="empty">
                      {view === "someday" ? t("No paused tasks or projects.") : t("No organized tasks or projects available.")}</p>;
                    return <ul className="task-list" aria-label={format("{name} tasks and projects", { name: pageTitle })}>
                      {cards.map((item) => <li className="dated-project" key={`project:${item.id}`}>
                        {projectLink(item, "project-link")}
                        {item.deadline && <Deadline day={item.deadline} today={today} />}
                      </li>)}
                      {visibleTasks.map((task) => renderActiveTask(task))}
                    </ul>;
                  })()}
                </>
              ) : shortcutView ? (
                <>
                  {projectStatus === "loading" && <p role="status">{t("Opening projects…")}</p>}
                  {projectStatus === "error" && <p role="alert">{t("Projects couldn’t open. Retry from the sidebar.")}</p>}
                  {projectStatus === "ready" && (() => {
                    const cards = projects.filter((item) => matchesTags("project", item.id) && (view === "all-projects" || (view === "tomorrow"
                      ? startsTomorrow(item, tomorrow, item.paused) : item.deadline !== null)));
                    const rows: TodayRow[] = [
                      ...cards.map((item): TodayRow => ({ key: `project:${item.id}`, kind: "project", item })),
                      ...visibleTasks.map((item): TodayRow => ({ key: `task:${item.id}`, kind: "task", item })),
                    ];
                    if (view === "deadlines") rows.sort((left, right) => byDeadline(left.item, right.item));
                    if (!rows.length) return <p className="empty">{view === "tomorrow" ? t("Nothing starts tomorrow.")
                      : view === "deadlines" ? t("No pending deadlines.") : t("No active or paused projects.")}</p>;
                    return <ul className="task-list" aria-label={pageTitle}>
                      {rows.map((row) => row.kind === "task" ? renderActiveTask(row.item)
                        : <li className="dated-project" key={row.key}>
                          {projectLink(row.item, "project-link")}
                          {row.item.deadline && <Deadline day={row.item.deadline} today={today} />}
                        </li>)}
                    </ul>;
                  })()}
                </>
              ) : project ? (
                headingStatus === "ready" ? <>
                  {projectHeadings.length > 0 && <label className="heading-jump" htmlFor="heading-jump">
                    {t("Jump to heading")}
                    <select id="heading-jump" defaultValue="" onChange={(event) => {
                      const id = event.target.value;
                      event.target.value = "";
                      if (id) focusSection(id);
                    }}>
                      <option value="" disabled>{t("Choose a heading")}</option>
                      <option value="project-ungrouped-title">{t("Ungrouped")}</option>
                      {projectHeadings.map((heading) => <option key={heading.id} value={`heading-${heading.id}`}>{heading.title}</option>)}
                    </select>
                  </label>}
                  {projectGroups.map(({ heading, tasks: members }, groupIndex) => {
                  const labelId = heading ? `heading-${heading.id}` : "project-ungrouped-title";
                  const blocked = taskWriteBusy || projectWorking || headingWorking;
                  return <section className="project-heading" key={heading?.id ?? "ungrouped"} aria-labelledby={labelId}
                    data-move-target={destinationKey({ kind: "project", id: project.id, headingId: heading?.id ?? null })}>
                    <div className="project-heading-header">
                      <h2 id={labelId} tabIndex={-1}>{heading?.title ?? t("Ungrouped")}</h2>
                      {heading && <ActionDisclosure label={t("Actions")} name={format("{name} heading actions", { name: heading.title })}>
                        <button className="secondary" type="button" disabled={blocked}
                          onClick={(event) => void openHeadingDialog("edit", heading, event.currentTarget)}>{t("Rename")}</button>
                        <button className="secondary" type="button" aria-disabled={blocked || groupIndex === 1}
                          onClick={(event) => {
                            if (!blocked) void moveHeading(heading, "up", event.currentTarget);
                          }}>{t("Move up")}</button>
                        <button className="secondary" type="button" aria-disabled={blocked || groupIndex === projectHeadings.length}
                          onClick={(event) => {
                            if (!blocked) void moveHeading(heading, "down", event.currentTarget);
                          }}>{t("Move down")}</button>
                        <button className="task-cancel" type="button" disabled={blocked}
                          onClick={(event) => void openHeadingDialog("delete", heading, event.currentTarget)}>{t("Delete…")}</button>
                      </ActionDisclosure>}
                    </div>
                    {members.length > 0
                      ? taskList(members, { "aria-labelledby": labelId })
                      : <p className="heading-empty">{t("No tasks")}</p>}
                  </section>;
                })}
                </> : headingStatus === "loading" ? <p role="status">{t("Opening headings…")}</p> : <div role="alert">
                  <p>{t("Headings couldn’t open.")}</p>
                  <button type="button" onClick={() => {
                    setHeadingStatus("loading");
                    setHeadingLoadAttempt((attempt) => attempt + 1);
                  }}>{t("Try again")}</button>
                </div>
              ) : visibleTasks.length === 0 ? (
                <p className="empty" id={area ? "area-direct-tasks" : undefined} tabIndex={area ? -1 : undefined}>
                  {activeTagFilters.length ? t("No tasks match these tags.") : area ? t("No tasks in this area.") : t("Your inbox is clear.")}
                </p>
              ) : (
                <section className="capture-list" aria-label={t("Tasks")}>
                  {area && <h2 id="area-direct-tasks" tabIndex={-1}>{t("Tasks")} <span className="task-count">{visibleTasks.length}</span></h2>}
                  {taskList(visibleTasks, { "aria-label": format("{name} tasks", { name: pageTitle }) })}
                </section>
              )}
            </>
          )}
        </div>
      </main>
      <div className="workspace-footer">
      <div className={outcome.visible ? "operation-feedback" : "sr-only"}>
        <span role="status">{outcome.message}</span>
      </div>
      {lifecycleError && <p className="error operation-feedback" role="alert">{lifecycleError}</p>}
      {showSelectionDock && (
        <div className="selection-dock">
          <div className="selection-actions" role="group" aria-label={t(showSelectedProject ? "Selected project actions" : "Selected task actions")}>
            <span>{format("{count} selected", { count: selectedTasks.length || 1 })}</span>
            {primaryCommands.map((command) => selectionButton(command))}
            {orderButtons && <div className={showSelectedProject ? undefined : "selection-desktop-order"}>{orderButtons}</div>}
            {!showSelectedProject && <button className="secondary" type="button" aria-haspopup="dialog"
              onClick={(event) => openSelectionMenu(event.currentTarget)}>{t("More actions")}</button>}
          </div>
        </div>
      )}
      </div>
      </div>
      <div className="workspace-tools" role="group" aria-label={t("Workspace tools")}>
        <button id="workspace-new-task" className="toolbar-new-task" type="button" aria-keyshortcuts={shortcut("N")}
          onClick={focusCaptureInput}><span aria-hidden="true">+</span>{t("New task")}</button>
        <button id="workspace-new-area" className="secondary" type="button" aria-haspopup="dialog"
          disabled={areaStatus !== "ready" || areaMoving || taskWriteBusy || restoringContainer !== null}
          onClick={(event) => void openAreaEditor("new", event.currentTarget)}>{t("New Area…")}</button>
        <button id="workspace-new-project" className="secondary" type="button" aria-haspopup="dialog"
          disabled={projectStatus !== "ready" || areaStatus !== "ready" || projectWorking || taskWriteBusy || restoringContainer !== null}
          onClick={(event) => void openProjectEditor(null, area?.id ?? project?.areaId ?? null, event.currentTarget)}>{t("New Project…")}</button>
        <button id="workspace-settings-title" ref={settingsButton} className="secondary workspace-settings-button" type="button"
          aria-haspopup="dialog" onClick={() => setWorkspaceSettingsOpen(true)}>{t("Workspace settings")}</button>
      </div>
      <dialog className="workspace-settings" ref={workspaceSettings} aria-labelledby="workspace-settings-heading"
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          closeWorkspaceSettings();
        }}>
        <header>
          <h2 id="workspace-settings-heading">{t("Workspace settings")}</h2>
          <button type="button" className="secondary" autoFocus onClick={closeWorkspaceSettings}>{t("Close")}</button>
        </header>
        <AppearanceControl />
        <button id="manage-tags" className="secondary" type="button" disabled={taskWriteBusy}
          onClick={(event) => openTags("manage", event.currentTarget)}>{t("Manage Tags…")}</button>
        {tagCatalog.tags.length > 0 && projects.length > 0 && <button className="secondary" type="button" disabled={taskWriteBusy}
          onClick={(event) => openTags("assign", event.currentTarget)}>{t("Tag projects…")}</button>}
        {quickEntryAvailable && <button className="secondary" type="button" id="quick-entry-shortcut-settings"
          onClick={(event) => openShortcutSettings(event.currentTarget)}>{t("Quick Entry Shortcut…")}</button>}
        <DataTools restoreBlocked={taskWriteBusy || areaMoving || projectWorking || headingWorking || restoringContainer !== null || Boolean(editDraft)}
          onRestored={refreshRestoredWorkspace} />
      </dialog>
      {selectionMenuOpen && showSelectionDock && <dialog className="selection-menu" ref={selectionMenu}
        aria-labelledby="selection-menu-title" onCancel={(event) => { event.preventDefault(); closeSelectionMenu(); }}>
        <h2 id="selection-menu-title">{format("{count} selected", { count: selectedTasks.length })}</h2>
        <div className="selection-menu-actions">
          {commands.map((command) => selectionButton(command, true))}
          {todayControls(true)}
        </div>
        <button className="secondary" type="button" onClick={() => closeSelectionMenu()}>{t("Cancel")}</button>
      </dialog>}
    </div>
  );
}

export default App;
