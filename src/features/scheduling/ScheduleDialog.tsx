import { format, t } from "../../shared/i18n/locale";
import { useLayoutEffect, useRef, useState } from "react";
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

export function DateActions({ dates, paused, disabled, inline, expanded, onOpen }: {
  dates: Schedule; paused?: boolean; disabled: boolean; inline?: boolean; expanded?: DateField;
  onOpen: (field: DateField, trigger: HTMLButtonElement) => void;
}) {
  return <div className="date-actions" role="group" aria-label={t("Schedule")}>
    {!paused && <button className="secondary" type="button" disabled={disabled}
      aria-expanded={inline ? expanded === "startDate" : undefined}
      aria-controls={expanded === "startDate" ? "inline-schedule" : undefined}
      onClick={(event) => onOpen("startDate", event.currentTarget)}>
      {dates.startDate ? format("Start {date}", { date: formatDay(dates.startDate) }) : t("Set start…")}
    </button>}
    <button className="secondary" type="button" disabled={disabled}
      aria-expanded={inline ? expanded === "deadline" : undefined}
      aria-controls={expanded === "deadline" ? "inline-schedule" : undefined}
      onClick={(event) => onOpen("deadline", event.currentTarget)}>
      {dates.deadline ? format("Due {date}", { date: formatDay(dates.deadline) }) : t("Set deadline…")}
    </button>
  </div>;
}

export function ScheduleDialog({ target, field, initialStart, moveStart, batch, switchField, inline, today, onSave, onClose }: {
  target: ScheduleTarget; field: DateField; initialStart?: string; moveStart?: boolean; batch?: boolean; switchField?: boolean; inline?: boolean; today: string;
  onSave: (expected: Schedule, dates: Schedule) => Promise<ScheduleResult | { status: "blocked" }>;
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

  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    const control = dateInput.current;
    const openingInline = Boolean(control?.closest(".inline-schedule")?.getAnimations().length);
    control?.focus({ preventScroll: openingInline });
  }, [inline, selectedField]);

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
        setError(t("The schedule changed. Review the current dates and try again."));
      } else if (result.status === "invalidDate") {
        setError(t("Enter a valid calendar date."));
        dateInput.current?.focus();
      }
    } catch {
      setError(t("The schedule couldn’t be saved. Your changes are still here."));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const title = selectedField === "startDate" ? t("Plan start") : t("Set deadline");
  const form = (
    <form className="area-name-form" onSubmit={(event) => void save(event)}>
      {switchField && <div className="date-actions" role="group" aria-label={t("Schedule")}>
        <button className="secondary" type="button" aria-pressed={selectedField === "startDate"} disabled={saving}
          onClick={() => setSelectedField("startDate")}>{t("Plan start")}</button>
        <button className="secondary" type="button" aria-pressed={selectedField === "deadline"} disabled={saving}
          onClick={() => setSelectedField("deadline")}>{t("Set deadline")}</button>
      </div>}
      {batch && <small>{t("Only start dates change. Existing deadlines are kept.")}</small>}
      <label htmlFor="schedule-date">{selectedField === "startDate" ? t("Start date") : t("Deadline")}</label>
      <input ref={dateInput} id="schedule-date" type="date" min="0001-01-01" max="9999-12-31"
        value={draft[selectedField] ?? ""} readOnly={saving}
        onChange={(event) => setDate(event.currentTarget.value || null)} />
      <div className="edit-actions">
        <button className="secondary" type="button" disabled={saving} onClick={() => setDate(today)}>{t("Today")}</button>
        <button className="secondary" type="button" disabled={saving} onClick={() => setDate(dayOffset(today, 1))}>{t("Tomorrow")}</button>
        <button className="secondary" type="button" disabled={saving} onClick={() => setDate(nextMonday(today))}>{t("Next Monday")}</button>
        {selectedField === "startDate" && !moveStart && <button className="secondary" type="button" disabled={saving}
          aria-pressed={draft.tonightDate === today} onClick={() => setDate(today, true)}>{t("Tonight")}</button>}
        <button className="secondary" type="button" disabled={saving} onClick={() => setDate(null)}>{t("Clear date")}</button>
      </div>
      {initialStart && <p>{format("Start moves from {before} to {after}.", { before: target.dates.startDate ? formatDay(target.dates.startDate) : t("no date"), after: draft.startDate ? formatDay(draft.startDate) : t("no date") })}</p>}
      {!inline && <p>{selectedField === "startDate" ? format("{field}: {date}", { field: batch ? t("Earliest deadline") : t("Deadline"), date: draft.deadline ? formatDay(draft.deadline) : t("None") })
        : format("{field}: {date}", { field: t("Start"), date: draft.startDate ? formatDay(draft.startDate) : t("None") })}</p>}
      {conflict && <div className="date-conflict" role="status">
        <p>{batch ? t("The start date is later than at least one deadline.") : t("The start date is later than the deadline.")}</p>
        <div className="edit-actions">
          <button className="secondary" type="button" disabled={saving} onClick={() => {
            if (selectedField === "startDate") dateInput.current?.focus();
            else setSelectedField("startDate");
          }}>{t("Change start")}</button>
          {!batch && <button className="secondary" type="button" disabled={saving} onClick={() => {
            if (selectedField === "deadline") dateInput.current?.focus();
            else setSelectedField("deadline");
          }}>{t("Change deadline")}</button>}
        </div>
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="edit-actions">
        <button className="secondary" type="button" disabled={saving} onClick={dismiss}>{t("Cancel")}</button>
        <button className={inline ? "secondary task-editor-save" : undefined} type="submit" disabled={saving}>{saving ? t("Saving…") : conflict ? batch ? t("Keep deadlines") : t("Keep both dates") : t("Save date")}</button>
      </div>
    </form>
  );
  if (inline) {
    return <section id="inline-schedule" className="inline-schedule" aria-label={title} onAnimationEnd={(event) => {
      if (event.target === event.currentTarget && document.activeElement === dateInput.current) {
        dateInput.current?.scrollIntoView({ block: "nearest" });
      }
    }} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy.current) dismiss();
    }}>
      <div>{form}</div>
    </section>;
  }
  return <dialog ref={dialog} aria-labelledby="schedule-title" onCancel={(event) => {
    event.preventDefault();
    if (!busy.current) dismiss();
  }}>
    <h2 id="schedule-title">{title}</h2>
    <p>{target.title}</p>
    {form}
  </dialog>;
}
