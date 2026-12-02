import { useLayoutEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import type { Project } from "../organization/organization";
import { dateConflict } from "../scheduling/schedule";
import { format, t } from "../../shared/i18n/locale";
import type { CaptureOptions } from "./captureOptions";

export function CaptureForm({
  input, options, projects, projectStatus, title, busy, blocked, error, expanded,
  onTitleChange, onOptionsChange, onExpandedChange, onRetryProjects, onSave, onCancel,
}: {
  input: RefObject<HTMLInputElement | null>;
  options: CaptureOptions;
  projects: Project[];
  projectStatus: "loading" | "ready" | "error";
  title: string;
  busy: boolean;
  blocked?: boolean;
  error?: ReactNode;
  expanded: boolean;
  onTitleChange: (title: string) => void;
  onOptionsChange: (options: CaptureOptions) => void;
  onExpandedChange: (expanded: boolean) => void;
  onRetryProjects: () => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const composition = useRef({ active: false, endedAt: -Infinity });
  const more = useRef<HTMLButtonElement>(null);
  const destinationInput = useRef<HTMLSelectElement>(null);
  const composing = () => composition.current.active || performance.now() - composition.current.endedAt < 35;
  const project = projects.find(({ id }) => id === options.projectId);
  const conflict = dateConflict({ ...options, tonightDate: null });

  useLayoutEffect(() => {
    if (expanded) destinationInput.current?.focus();
  }, [expanded]);

  function toggleOptions(next: boolean) {
    if (!next) more.current?.focus();
    onExpandedChange(next);
  }

  return (
    <form className="capture-form" onSubmit={(event) => {
      event.preventDefault();
      if (!busy && !blocked && !composing() && title.trim()) onSave();
    }} onKeyDown={(event) => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing()) {
        composition.current.endedAt = performance.now();
        event.stopPropagation();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (busy) return;
        if (expanded) toggleOptions(false);
        else onCancel();
      }
    }} onCompositionStart={() => { composition.current.active = true; }}
      onCompositionEnd={() => { composition.current = { active: false, endedAt: performance.now() }; }}>
      <div className="capture-line">
        <label className="sr-only" htmlFor="task-title">{t("New task")}</label>
        <input id="task-title" ref={input} value={title} readOnly={busy} aria-describedby="capture-destination"
          onChange={(event) => onTitleChange(event.target.value)} placeholder={t("What needs doing?")} autoComplete="off" />
        <button ref={more} className="capture-more secondary" type="button" aria-label={t("Capture options")}
          aria-expanded={expanded} aria-controls="capture-options" disabled={busy}
          onClick={() => toggleOptions(!expanded)}><span aria-hidden="true">···</span></button>
        <button className="capture-submit" type="submit" disabled={busy || blocked || !title.trim()}>
          {busy ? t("Adding…") : t("Add task")}
        </button>
      </div>
      <p className="capture-location" id="capture-destination" aria-live="polite">{project
        ? format("New tasks are quickly saved to {name}", { name: project.title })
        : options.projectId ? t("This capture destination is unavailable.")
          : t("New tasks are quickly saved to Inbox")}</p>
      {conflict && <p className="capture-warning" role="status">{t("Start is later than the deadline.")}</p>}
      {error && <p className="capture-error error" role="alert">{error}</p>}
      <fieldset className="capture-options" id="capture-options" hidden={!expanded} disabled={busy}>
        <legend className="sr-only">{t("Capture options")}</legend>
        <div className="capture-project">
          <label htmlFor="capture-project">{t("Destination")}</label>
          <select ref={destinationInput} id="capture-project" value={options.projectId ?? ""}
            onChange={(event) => onOptionsChange({ ...options, projectId: event.target.value || null })}>
            <option value="">{t("Inbox")}</option>
            {options.projectId && !project && <option value={options.projectId} disabled>{t("Unavailable project")}</option>}
            {projects.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
          {projectStatus === "loading" && <small role="status">{t("Opening projects…")}</small>}
          {projectStatus === "error" && (
            <button className="secondary capture-reset" type="button" onClick={onRetryProjects}>{t("Retry loading projects")}</button>
          )}
        </div>
        {(["startDate", "deadline"] as const).map((field) => {
          const label = t(field === "startDate" ? "Start date" : "Deadline");
          return <div className="capture-date" key={field}>
            <label htmlFor={`capture-${field}`}>{label}</label>
            <div className="capture-date-field" data-empty={!options[field] || undefined}>
              <input id={`capture-${field}`} type="date" min="0001-01-01" max="9999-12-31"
                value={options[field] ?? ""} onChange={(event) => onOptionsChange({ ...options, [field]: event.target.value || null })} />
              {!options[field] && <span className="capture-date-placeholder" aria-hidden="true">{t("No date set")}</span>}
            </div>
            {options[field] && <button className="secondary capture-reset" type="button"
              aria-label={format("Clear {name}", { name: label })}
              onClick={(event) => {
                event.currentTarget.parentElement?.querySelector("input")?.focus();
                onOptionsChange({ ...options, [field]: null });
              }}>{t("Clear date")}</button>}
          </div>;
        })}
      </fieldset>
    </form>
  );
}
