import { invoke } from "@tauri-apps/api/core";
import type { TagCatalog } from "../features/tags/catalog";
import { createTagFilter } from "../features/tags/catalog";
import { format, t } from "../shared/i18n/locale";
import { selectionAfterReplay } from "../features/tasks/selection";
import type { Selection } from "../features/tasks/selection";
import type { projectWorkspace } from "./workspaceProjection";
import type { Task } from "../features/tasks/task";
import { replayedVisibleIds } from "./replayedVisibleIds";
import type { ArchiveView, BusinessHistory, HistoryDirection, Replay, TaskProjection, TaskWrite } from "./workspaceTypes";
import type { View } from "./views";

export async function replayWorkspaceHistory(direction: HistoryDirection, {
  businessHistory, archiveView, workspaceProjection, selection, visibleIds, tagCatalog, tagFiltersByView, revealedTask,
  isBlocked, setBusy, setLifecycleError, setAnnouncement, applyProjectionReceipt, refreshTags,
  setSelection, openProjectLogbook, openProjectView, rowControl,
}: {
  businessHistory: BusinessHistory;
  archiveView: ArchiveView | null;
  workspaceProjection: Parameters<typeof projectWorkspace>[0];
  tagCatalog: TagCatalog;
  tagFiltersByView: Partial<Record<View, string[]>>;
  revealedTask: { view: View; id: string } | null;
  selection: Selection;
  visibleIds: string[];
  isBlocked: () => boolean;
  setBusy: (busy: boolean) => void;
  setLifecycleError: (error: string) => void;
  setAnnouncement: (message: string) => void;
  applyProjectionReceipt: (receipt: TaskWrite<TaskProjection>) => Task[];
  refreshTags: () => Promise<TagCatalog | null>;
  setSelection: (selection: Selection) => void;
  openProjectLogbook: () => void;
  openProjectView: (view: View, activeId: string | null) => void;
  rowControl: (id: string) => HTMLElement | null;
}) {
  const { view, today } = workspaceProjection;
  const allowed = direction === "undo" ? businessHistory.canUndo : businessHistory.canRedo;
  if (!allowed || isBlocked()) return;
  setBusy(true);
  setLifecycleError("");
  setAnnouncement("");
  try {
    const { value, history } = await invoke<TaskWrite<Replay>>("replay_task_history", {
      direction,
      revision: businessHistory.revision,
      archive: archiveView,
    });
    const { projection } = value;
    const activeTasks = applyProjectionReceipt({ value: projection, history });
    const [freshTags, orderForDay] = await Promise.all([
      refreshTags(),
      view === "today"
        ? invoke<string[]>("get_today_order", { day: today }).catch(() => workspaceProjection.orderForDay)
        : workspaceProjection.orderForDay,
    ]);

    const replayedProjectView = value.projectId ? `project:${value.projectId}` as const : null;
    const projectIsActive = projection.projects.some(({ id }) => id === value.projectId);
    if (replayedProjectView === view && !projectIsActive) {
      openProjectLogbook();
      setAnnouncement(direction === "undo" ? t("Project action undone.") : t("Project action redone."));
      requestAnimationFrame(() => document.getElementById("logbook")?.focus());
      return;
    }
    const returnToProject = Boolean(replayedProjectView && projectIsActive && direction === "undo"
      && view === "logbook" && value.selection?.view === replayedProjectView);
    const nextView = returnToProject && replayedProjectView ? replayedProjectView : view;
    const tagId = nextView.startsWith("tag:") ? nextView.slice(4) : null;
    const { matchesTags } = createTagFilter(freshTags ?? tagCatalog, tagId, tagFiltersByView[nextView] ?? [],
      revealedTask?.view === nextView ? revealedTask.id : null);
    const after = replayedVisibleIds(nextView, activeTasks, projection, { ...workspaceProjection, orderForDay, matchesTags });
    const original = direction === "undo" && value.selection?.view === nextView
      ? { ...value.selection, ids: new Set(value.selection.ids) } : null;
    const next = selectionAfterReplay(selection, visibleIds, after, value.ids, original);
    setSelection(next);
    const subject = value.projectId ? t("Project") : t("Task");
    setAnnouncement(direction === "undo" ? format("{subject} action undone.", { subject }) : format("{subject} action redone.", { subject }));
    if (returnToProject) {
      openProjectView(nextView, next.active);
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
    setBusy(false);
  }
}
