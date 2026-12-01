import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { dayOffset, formatDay, nextMonday } from "./calendar";

export type Schedule = { startDate: string | null; deadline: string | null; tonightDate: string | null };
export type DateField = "startDate" | "deadline";
export type ScheduleTarget = { kind: "task" | "project"; id: string; title: string; dates: Schedule };
export type ScheduleResult = { status: "saved" | "invalidDate" } | { status: "changed"; dates: Schedule };

export function readSchedule({ startDate, deadline, tonightDate }: Schedule): Schedule {
  return { startDate, deadline, tonightDate };
}

export function dateConflict({ startDate, deadline }: Schedule) {
  return Boolean(startDate && deadline && startDate > deadline);
}

export function DateActions({ dates, paused, disabled, onOpen }: {
  dates: Schedule; paused?: boolean; disabled: boolean; onOpen: (field: DateField, trigger: HTMLButtonElement) => void;
}) {
  return <div className="date-actions" role="group" aria-label="Schedule">
    {!paused && <button className="secondary" type="button" disabled={disabled}
      onClick={(event) => onOpen("startDate", event.currentTarget)}>
      {dates.startDate ? `Start ${formatDay(dates.startDate)}` : "Set start…"}
    </button>}
    <button className="secondary" type="button" disabled={disabled}
      onClick={(event) => onOpen("deadline", event.currentTarget)}>
      {dates.deadline ? `Due ${formatDay(dates.deadline)}` : "Set deadline…"}
    </button>
  </div>;
}

export function ScheduleDialog({ target, field, initialStart, moveStart, batch, today, onSave, onClose }: {
  target: ScheduleTarget; field: DateField; initialStart?: string; moveStart?: boolean; batch?: boolean; today: string;
  onSave: (expected: Schedule, dates: Schedule) => Promise<ScheduleResult>;
  onClose: () => void;
}) {
  const [original, setOriginal] = useState(target.dates);
  const [draft, setDraft] = useState<Schedule>(() => initialStart
    ? { ...target.dates, startDate: initialStart } : target.dates);
  const [selectedField, setSelectedField] = useState(field);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  const conflict = dateConflict(draft);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    dateInput.current?.focus();
  }, [selectedField]);

  function dismiss() {
    dialog.current?.close();
    onClose();
  }

  function setDate(day: string | null, tonight = false) {
    setDraft((state) => selectedField === "deadline" ? { ...state, deadline: day }
      : { ...state, startDate: day, tonightDate: moveStart ? state.tonightDate : tonight ? day : null });
    setError("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await onSave(original, draft);
      if (result.status === "saved") dismiss();
      else if (result.status === "changed") {
        setOriginal(result.dates);
        setDraft(result.dates);
        setError("The schedule changed. Review the current dates and try again.");
      } else {
        setError("Enter a valid calendar date.");
        dateInput.current?.focus();
      }
    } catch {
      setError("The schedule couldn’t be saved. Your changes are still here.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="schedule-title" onCancel={(event) => {
    event.preventDefault();
    if (!busy.current) dismiss();
  }}>
    <h2 id="schedule-title">{selectedField === "startDate" ? "Plan start" : "Set deadline"}</h2>
    <p>{target.title}</p>
    <form className="area-name-form" onSubmit={(event) => void save(event)}>
      <label htmlFor="schedule-date">{selectedField === "startDate" ? "Start date" : "Deadline"}</label>
      <input ref={dateInput} id="schedule-date" type="date" min="0001-01-01" max="9999-12-31"
        value={draft[selectedField] ?? ""} readOnly={saving}
        onChange={(event) => setDate(event.currentTarget.value || null)} />
      <div className="edit-actions">
        <button className="secondary" type="button" disabled={saving} onClick={() => setDate(today)}>Today</button>
        <button className="secondary" type="button" disabled={saving} onClick={() => setDate(dayOffset(today, 1))}>Tomorrow</button>
        <button className="secondary" type="button" disabled={saving} onClick={() => setDate(nextMonday(today))}>Next Monday</button>
        {selectedField === "startDate" && !moveStart && <button className="secondary" type="button" disabled={saving}
          aria-pressed={draft.tonightDate === today} onClick={() => setDate(today, true)}>Tonight</button>}
        <button className="secondary" type="button" disabled={saving} onClick={() => setDate(null)}>Clear date</button>
      </div>
      {initialStart && <p>Start moves from {target.dates.startDate ? formatDay(target.dates.startDate) : "no date"} to {draft.startDate ? formatDay(draft.startDate) : "no date"}.</p>}
      <p>{selectedField === "startDate" ? `${batch ? "Earliest deadline" : "Deadline"}: ${draft.deadline ? formatDay(draft.deadline) : "None"}`
        : `Start: ${draft.startDate ? formatDay(draft.startDate) : "None"}`}</p>
      {conflict && <div className="date-conflict" role="status">
        <p>{batch ? "The start date is later than at least one deadline." : "The start date is later than the deadline."}</p>
        <div className="edit-actions">
          <button className="secondary" type="button" disabled={saving} onClick={() => {
            if (selectedField === "startDate") dateInput.current?.focus();
            else setSelectedField("startDate");
          }}>Change start</button>
          {!batch && <button className="secondary" type="button" disabled={saving} onClick={() => {
            if (selectedField === "deadline") dateInput.current?.focus();
            else setSelectedField("deadline");
          }}>Change deadline</button>}
        </div>
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="edit-actions">
        <button className="secondary" type="button" disabled={saving} onClick={dismiss}>Cancel</button>
        <button type="submit" disabled={saving}>{saving ? "Saving…" : conflict ? batch ? "Keep deadlines" : "Keep both dates" : "Save date"}</button>
      </div>
    </form>
  </dialog>;
}
