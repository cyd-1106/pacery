import { invoke } from "@tauri-apps/api/core";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, KeyboardEvent, RefObject, SetStateAction } from "react";
import type { ChecklistHistory, ChecklistItem } from "../../Checklist";
import { t } from "../../shared/i18n/locale";
import { isTextControl } from "../../shared/ui/isTextControl";
import type { Task } from "../../workspace/workspaceProjection";
import type { BusinessHistory, SelectionContext, TaskWrite } from "../../workspace/workspaceTypes";
import type { View } from "../../workspace/views";

export function useTaskEditor({
  tasks, setTasks, view, upcomingFocusNode, lifecycleNow, selectionContext, inlineSchedule, clearInlineSchedule,
  clearProjectSelection, isComposing, guardComposition, rowControl, fallbackFocus, setAnnouncement, updateBusinessHistory,
}: {
  tasks: Task[];
  setTasks: Dispatch<SetStateAction<Task[]>>;
  view: View;
  upcomingFocusNode: RefObject<{ id: string; day: string } | null>;
  lifecycleNow: RefObject<boolean>;
  selectionContext: SelectionContext;
  inlineSchedule: boolean;
  clearInlineSchedule: () => void;
  clearProjectSelection: () => void;
  isComposing: () => boolean;
  guardComposition: (event: KeyboardEvent) => boolean;
  rowControl: (id: string) => HTMLElement | null;
  fallbackFocus: () => HTMLElement | null;
  setAnnouncement: (message: string) => void;
  updateBusinessHistory: (history: BusinessHistory) => void;
}) {
  const [editDraft, setEditDraft] = useState<Task | null>(null);
  const [editDay, setEditDay] = useState<string | null>(null);
  const focusEditTitle = useCallback((control: HTMLTextAreaElement | null) => {
    if (!control) return;
    const viewport = control.closest(".page")?.getBoundingClientRect();
    const bounds = control.getBoundingClientRect();
    const visible = viewport && bounds.bottom > viewport.top && bounds.top < viewport.bottom;
    control.focus({ preventScroll: Boolean(visible) });
  }, []);
  const [editError, setEditError] = useState("");
  const [editingBusy, setEditingBusy] = useState(false);
  const editorReturnFocus = useRef<string | null>(null);
  const [checklistBusy, setChecklistBusy] = useState(false);
  const editingNow = useRef(false);
  const checklistNow = useRef(false);
  const checklistHistory = useRef(new Map<string, ChecklistHistory>());

  useLayoutEffect(() => {
    if (editDraft || !editorReturnFocus.current) return;
    const control = rowControl(editorReturnFocus.current);
    editorReturnFocus.current = null;
    (control ?? fallbackFocus())?.focus();
  }, [editDraft, view]);

  function closeEditor(id: string) {
    if (inlineSchedule) clearInlineSchedule();
    editorReturnFocus.current = id;
    setEditDraft(null);
    setEditError("");
  }

  async function saveEdit(next?: Task, restoreFocus = true) {
    if (!editDraft || editingNow.current || checklistNow.current || isComposing()) {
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
      if (inlineSchedule && next?.id !== editDraft.id) clearInlineSchedule();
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

  function openEditor(task: Task) {
    if (lifecycleNow.current || checklistNow.current || editingNow.current || editDraft?.id === task.id) return;
    clearProjectSelection();
    const occurrence = view === "upcoming" ? upcomingFocusNode.current : null;
    if (editDraft) void saveEdit(task);
    else {
      setEditDay(occurrence?.id === task.id ? occurrence.day : null);
      setEditDraft(task);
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

  return {
    editDraft, setEditDraft, editDay, editError, setEditError, focusEditTitle,
    editingBusy, editingNow, checklistBusy, checklistNow, checklistHistory,
    openEditor, closeEditor, saveEdit, saveChecklist, editKeys,
  };
}
