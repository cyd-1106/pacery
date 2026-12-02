import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { Project } from "../organization/organization";
import type { Task } from "../tasks/task";
import type { BusinessHistory, SelectionContext, TaskWrite } from "../../workspace/workspaceTypes";
import type { View } from "../../workspace/views";
import { format, localizeMessage, t } from "../../shared/i18n/locale";
import { formatDay } from "./calendar";
import { readSchedule } from "./schedule";
import type { DateField, Schedule, ScheduleResult, ScheduleTarget } from "./schedule";

type ScheduleOptions = { initialStart?: string; moveStart?: boolean; switchField?: boolean; inline?: boolean };
export type ScheduleEditor = { target: ScheduleTarget; field: DateField; tasks?: Task[] } & ScheduleOptions;

export function useWorkspaceSchedule({
  scheduleEditor, setScheduleEditor, today, view, upcomingFocusNode, selectionContext, controlsDisabled, hasPendingTaskWrite,
  lifecycleNow, setTaskWriteBusy, setLifecycleError, editDraft, setEditDraft, saveEdit, matchesView, removeFromSelection, setTasks, setProjects,
  updateBusinessHistory, showOutcome, rowControl, taskPath,
}: {
  scheduleEditor: ScheduleEditor | null;
  setScheduleEditor: (editor: ScheduleEditor | null) => void;
  today: string; view: View;
  upcomingFocusNode: RefObject<{ id: string; day: string } | null>;
  selectionContext: SelectionContext;
  controlsDisabled: boolean;
  hasPendingTaskWrite: () => boolean;
  lifecycleNow: RefObject<boolean>;
  setTaskWriteBusy: (busy: boolean) => void;
  setLifecycleError: (error: string) => void;
  editDraft: Task | null;
  setEditDraft: Dispatch<SetStateAction<Task | null>>;
  saveEdit: (next?: Task, restoreFocus?: boolean) => Promise<boolean>;
  matchesView: (task: Task) => boolean;
  removeFromSelection: (ids: ReadonlySet<string>) => void;
  setTasks: Dispatch<SetStateAction<Task[]>>;
  setProjects: Dispatch<SetStateAction<Project[]>>;
  updateBusinessHistory: (history: BusinessHistory) => void;
  showOutcome: (message: string) => void;
  rowControl: (id: string) => HTMLElement | null;
  taskPath: (task: Task) => string;
}) {
  const [pauseTargets, setPauseTargets] = useState<Task[] | null>(null);
  const [pauseError, setPauseError] = useState("");
  const scheduleTrigger = useRef<HTMLElement | null>(null);
  const scheduleReturn = useRef<{ trigger: HTMLElement | null; target?: ScheduleTarget } | null>(null);
  const pauseTaskDialog = useRef<HTMLDialogElement>(null);
  const pauseTaskTrigger = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = pauseTaskDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [pauseTargets]);

  function openSchedule(kind: ScheduleTarget["kind"], record: Pick<ScheduleTarget, "id" | "title"> & Schedule,
    field: DateField, trigger: HTMLElement | null, options?: ScheduleOptions) {
    if (controlsDisabled) return;
    scheduleTrigger.current = trigger;
    setScheduleEditor({ target: { kind, id: record.id, title: record.title, dates: readSchedule(record) }, field, ...options });
  }

  async function saveInlineSchedule(task: Task, expected: Schedule, dates: Schedule): Promise<ScheduleResult | { status: "blocked" }> {
    if (hasPendingTaskWrite()) {
      throw new Error("A task write is in progress");
    }
    const leavesView = !matchesView({ ...task, ...dates });
    setTaskWriteBusy(true);
    try {
      // Finish the text edit before removing its row from the current view.
      if (leavesView && editDraft && !await saveEdit(editDraft, false)) return { status: "blocked" };
      const result = await saveSchedule({ kind: "task", id: task.id, title: task.title, dates: readSchedule(task) }, expected, dates);
      if (result.status === "saved" && leavesView) {
        setEditDraft(null);
        removeFromSelection(new Set([task.id]));
      }
      return result;
    } finally {
      setTaskWriteBusy(false);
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
    if (controlsDisabled) return;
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
    if (lifecycleNow.current || controlsDisabled) return;
    if (trigger) pauseTaskTrigger.current = trigger;
    setTaskWriteBusy(true);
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
      const removed = new Set(result.value.filter((item) => !matchesView(item)).map(({ id }) => id));
      if (removed.size > 0) removeFromSelection(removed);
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
      setTaskWriteBusy(false);
    }
  }

  function openTaskPause(records: Task[], trigger: HTMLButtonElement) {
    if (controlsDisabled) return;
    pauseTaskTrigger.current = trigger;
    setPauseError("");
    setPauseTargets(records);
  }

  return { openSchedule, closeSchedule, saveInlineSchedule, openBatchStart, saveSchedule,
    pauseTargets, pauseError, pauseTaskDialog, closeTaskPause, setTasksPaused, openTaskPause };
}
