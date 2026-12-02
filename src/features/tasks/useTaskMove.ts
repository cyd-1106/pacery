import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import type { RefObject } from "react";
import { format, t } from "../../shared/i18n/locale";
import { selectionAfterReplay } from "./selection";
import type { Selection } from "./selection";
import type { MoveOption } from "./taskDestinations";
import type { Placement } from "./taskDrag";
import { groupProjectTasks, matchesActiveView } from "../../workspace/workspaceProjection";
import type { Task } from "./task";
import type { SelectionContext, TaskProjection, TaskWrite } from "../../workspace/workspaceTypes";
import { taskDestination } from "./taskDestinations";

export function useTaskMove({
  lifecycleNow, editingTask, selectionContext, selection, visibleIds, activeViewContext, fallbackControl, canMoveTasks,
  saveOpenEditor, setLifecycleBusy, setLifecycleError, setAnnouncement, applyProjectionReceipt, setSelection, showOutcome,
}: {
  lifecycleNow: RefObject<boolean>;
  editingTask: boolean;
  selectionContext: SelectionContext;
  selection: Selection;
  visibleIds: string[];
  activeViewContext: Parameters<typeof matchesActiveView>[1];
  fallbackControl: RefObject<HTMLButtonElement | null>;
  canMoveTasks: () => boolean;
  saveOpenEditor: () => true | Promise<boolean>;
  setLifecycleBusy: (busy: boolean) => void;
  setLifecycleError: (error: string) => void;
  setAnnouncement: (message: string) => void;
  applyProjectionReceipt: (receipt: TaskWrite<TaskProjection>) => Task[];
  setSelection: (selection: Selection) => void;
  showOutcome: (message: string) => void;
}) {
  const { projectId } = activeViewContext;
  const [movingTasks, setMovingTasks] = useState<Task[] | null>(null);
  const taskMoveTrigger = useRef<HTMLElement | null>(null);

  async function openTaskMove(sources: Task[], trigger: HTMLElement | null) {
    if (!canMoveTasks() || !sources.length) return;
    const draftWrite = saveOpenEditor();
    if (draftWrite !== true && !await draftWrite) return;
    taskMoveTrigger.current = trigger;
    setMovingTasks(sources);
  }

  function closeTaskMove() {
    setMovingTasks(null);
    requestAnimationFrame(() => taskMoveTrigger.current?.focus());
  }

  async function moveTasks(sources: Task[], option: MoveOption, placement: Placement | null = null) {
    if (!canMoveTasks() || editingTask || !sources.length) return;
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
      const activeTasks = applyProjectionReceipt({ value: value.projection, history });
      setMovingTasks(null);
      const inView = activeTasks.filter((task) => matchesActiveView(task, activeViewContext));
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
        (control ?? fallbackControl.current)?.focus();
      });
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }
  return { movingTasks, openTaskMove, closeTaskMove, moveTasks };
}
