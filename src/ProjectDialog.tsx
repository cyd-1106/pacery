import { localizeMessage, t } from "./shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Area } from "./AreaNameDialog";

import type { Schedule } from "./features/scheduling/ScheduleDialog";

type ProjectDetails = { title: string; notes: string; areaId: string | null };
export type Project = ProjectDetails & Schedule & {
  id: string;
  paused: boolean;
  progress: { completed: number; total: number };
};

type Props = {
  project: Project | null;
  defaultArea: string | null;
  areas: Area[];
  onClose: () => void;
  onSaved: (projects: Project[], id: string) => void;
};

export function ProjectDialog({ project, defaultArea, areas, onClose, onSaved }: Props) {
  const [details, setDetails] = useState<ProjectDetails>(() => ({
    title: project?.title ?? "",
    notes: project?.notes ?? "",
    areaId: project ? project.areaId : defaultArea,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const composition = useRef({ active: false, endedAt: -Infinity });
  const pending = useRef<{ id: string; details: ProjectDetails } | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    titleInput.current?.focus();
  }, []);

  function composing() {
    return composition.current.active || performance.now() - composition.current.endedAt < 35;
  }

  function dismiss() {
    if (busy.current) return;
    dialog.current?.close();
    onClose();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = { ...details, title: details.title.trim() };
    if (!values.title || busy.current || composing()) return;
    const previous = pending.current;
    const sameDraft = previous && previous.details.title === values.title
      && previous.details.notes === values.notes && previous.details.areaId === values.areaId;
    const id = project?.id ?? (sameDraft ? previous.id : crypto.randomUUID());
    pending.current = { id, details: values };
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const projects = project
        ? await invoke<Project[]>("edit_project", { id, details: values })
        : await invoke<Project[]>("create_project", { requestId: id, details: values });
      dialog.current?.close();
      onSaved(projects, id);
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t save the project. Try again."));
      titleInput.current?.focus();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="project-dialog-title" onCancel={(event) => {
      event.preventDefault();
      if (!composing()) dismiss();
    }}>
      <h2 id="project-dialog-title">{project ? t("Edit Project") : t("New Project")}</h2>
      <form className="area-name-form" onSubmit={(event) => void save(event)}
        onCompositionStart={() => { composition.current.active = true; }}
        onCompositionEnd={() => { composition.current = { active: false, endedAt: performance.now() }; }}
        onKeyDown={(event) => {
          if ((event.key === "Enter" || event.key === "Escape") &&
              (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing())) {
            composition.current.endedAt = performance.now();
            event.stopPropagation();
          }
        }}>
        <label htmlFor="project-title">{t("Title")}</label>
        <input id="project-title" ref={titleInput} autoComplete="off" value={details.title} readOnly={saving}
          onChange={(event) => setDetails({ ...details, title: event.target.value })} />
        <label htmlFor="project-notes">{t("Notes")}</label>
        <textarea id="project-notes" rows={3} value={details.notes} readOnly={saving}
          onChange={(event) => setDetails({ ...details, notes: event.target.value })} />
        <label htmlFor="project-area">{t("Area")}</label>
        <select id="project-area" value={details.areaId ?? ""} disabled={saving}
          onChange={(event) => setDetails({ ...details, areaId: event.target.value || null })}>
          <option value="">{t("No area")}</option>
          {areas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}
        </select>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="edit-actions">
          <button className="secondary" type="button" disabled={saving} onClick={dismiss}>{t("Cancel")}</button>
          <button type="submit" disabled={saving || !details.title.trim()}>{project ? t("Save project") : t("Create Project")}</button>
        </div>
      </form>
    </dialog>
  );
}
