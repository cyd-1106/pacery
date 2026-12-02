import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ChecklistHistory } from "../../Checklist";
import { format, t } from "../../shared/i18n/locale";
import type { Task } from "../../workspace/workspaceProjection";
import type { BusinessHistory, PurgeTarget, SelectionContext, TaskWriteWithProjects } from "../../workspace/workspaceTypes";

export type TaskAction = "complete" | "cancel" | "restore" | "trash" | "restoreFromTrash";

export function useTaskLifecycle({
  page, lifecycleNow, setLifecycleBusy, setLifecycleError, activeView, hasSelection, selectionContext, isBlocked,
  saveOpenEditor, applyLifecycleReceipt, updateBusinessHistory, setHistory, checklistHistory, taskPath,
  setAnnouncement, showOutcome, focusAfterRemoval,
}: {
  page: RefObject<HTMLElement | null>;
  lifecycleNow: RefObject<boolean>;
  setLifecycleBusy: (busy: boolean) => void;
  setLifecycleError: (error: string) => void;
  activeView: boolean;
  hasSelection: boolean;
  selectionContext: SelectionContext;
  isBlocked: () => boolean;
  saveOpenEditor: () => true | Promise<boolean>;
  applyLifecycleReceipt: (
    receipt: TaskWriteWithProjects<Task[]>, removed: ReadonlySet<string>, activeView: boolean, restoring: boolean,
  ) => void;
  updateBusinessHistory: (history: BusinessHistory) => void;
  setHistory: Dispatch<SetStateAction<Task[]>>;
  checklistHistory: RefObject<Map<string, ChecklistHistory>>;
  taskPath: (task: Task) => string;
  setAnnouncement: (message: string) => void;
  showOutcome: (message: string) => void;
  focusAfterRemoval: (removed: ReadonlySet<string>, alwaysFocusRow?: boolean, completing?: boolean) => void;
}) {
  const [purgeTargets, setPurgeTargets] = useState<PurgeTarget[] | null>(null);
  const [purgeError, setPurgeError] = useState("");
  const purgeDialog = useRef<HTMLDialogElement>(null);
  const purgeTrigger = useRef<HTMLElement>(null);

  useEffect(() => {
    const dialog = purgeDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [purgeTargets]);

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
    if (!targets.length || isBlocked()) return;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setLifecycleError("");
    if (action !== "complete") setAnnouncement("");
    const ids = targets.map(({ id }) => id);
    try {
      const draftWrite = saveOpenEditor();
      if (draftWrite !== true && !await draftWrite) return;
      const { value: updated, history, projects } = await invoke<TaskWriteWithProjects<Task[]>>("change_tasks", {
        ids, action, selection: selectionContext,
      });
      const removed = new Set(updated.map(({ id }) => id));
      if (action === "complete") await animateCompletedRows(removed);
      const restoring = action === "restore" || action === "restoreFromTrash";
      applyLifecycleReceipt({ value: updated, history, projects }, removed, activeView, restoring);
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
      if (hasSelection) focusAfterRemoval(removed);
      else requestAnimationFrame(() => document.getElementById("trash")?.focus());
    } catch {
      setPurgeError(t("Couldn’t confirm deletion. Try again or reopen Trash to refresh the list."));
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }
  return { changeLifecycle, confirmPurge, cancelPurge, purgeConfirmed, purgeTargets, purgeDialog, purgeError };
}
