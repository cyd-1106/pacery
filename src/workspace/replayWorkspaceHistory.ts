import { invoke } from "@tauri-apps/api/core";
import { historyByDay } from "../features/scheduling/dateViews";
import { format, t } from "../shared/i18n/locale";
import { selectionAfterReplay } from "../selection";
import type { Selection } from "../selection";
import { groupProjectTasks, matchesActiveView } from "./workspaceProjection";
import type { HistoryFilter, Task } from "./workspaceProjection";
import type { ArchiveView, BusinessHistory, HistoryDirection, Replay, TaskProjection, TaskWrite } from "./workspaceTypes";
import type { View } from "./views";

export async function replayWorkspaceHistory(direction: HistoryDirection, {
  businessHistory, archiveView, activeView, activeViewContext, historyFilter, timeZone, selection, visibleIds,
  isBlocked, setBusy, setLifecycleError, setAnnouncement, applyProjectionReceipt, refreshTags,
  setSelection, openProjectLogbook, openProjectView, rowControl,
}: {
  businessHistory: BusinessHistory;
  archiveView: ArchiveView | null;
  activeView: boolean;
  activeViewContext: Parameters<typeof matchesActiveView>[1];
  historyFilter: HistoryFilter;
  timeZone: string;
  selection: Selection;
  visibleIds: string[];
  isBlocked: () => boolean;
  setBusy: (busy: boolean) => void;
  setLifecycleError: (error: string) => void;
  setAnnouncement: (message: string) => void;
  applyProjectionReceipt: (receipt: TaskWrite<TaskProjection>) => Task[];
  refreshTags: () => Promise<void>;
  setSelection: (selection: Selection) => void;
  openProjectLogbook: () => void;
  openProjectView: (view: View, activeId: string | null) => void;
  rowControl: (id: string) => HTMLElement | null;
}) {
  const { view, projectId } = activeViewContext;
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
    await refreshTags();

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
    const replayViewContext = { ...activeViewContext, projects: projection.projects };
    const visible = returnToProject ? activeTasks.filter((task) => task.projectId === value.projectId)
      : activeView ? activeTasks.filter((task) => matchesActiveView(task, replayViewContext)) : projection.archive ?? [];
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
