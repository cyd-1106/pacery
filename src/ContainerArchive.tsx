import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Area } from "./AreaNameDialog";
import type { Project } from "./ProjectDialog";
import type { Heading } from "./HeadingDeleteDialog";

export type ContainerTarget = { kind: "area" | "project"; id: string; name: string };
type ArchivedItem = { id: string; name: string; areaName: string | null; parentArchived: boolean };
export type ArchivedContainers = { areas: ArchivedItem[]; projects: ArchivedItem[] };
export type ContainerWorkspace<Task> = {
  areas: Area[];
  projects: Project[];
  tasks: Task[];
  headings: Heading[];
  archived: ArchivedContainers;
};
type AreaImpact = {
  areaName: string;
  projects: { id: string; title: string }[];
  directTaskIds: string[];
  projectTaskIds: string[];
};
type ArchiveResult<Task> =
  | { status: "applied"; workspace: ContainerWorkspace<Task> }
  | { status: "changed"; impact: AreaImpact };

type ArchiveDialogProps<Task> = {
  target: ContainerTarget;
  onClose: () => void;
  onArchived: (workspace: ContainerWorkspace<Task>) => void;
};

export function ContainerArchiveDialog<Task>({ target, onClose, onArchived }: ArchiveDialogProps<Task>) {
  const [impact, setImpact] = useState<AreaImpact | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const pending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    if (target.kind !== "area") return;
    let active = true;
    void invoke<AreaImpact>("preview_area_archive", { id: target.id }).then((result) => {
      if (active) setImpact(result);
    }).catch(() => {
      if (active) setError("Couldn’t check the area. Try again.");
    });
    return () => { active = false; };
  }, [target, loadAttempt]);

  async function confirm() {
    if (pending.current || (target.kind === "area" && !impact)) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<ArchiveResult<Task>>("archive_container", {
        kind: target.kind, id: target.id, expected: impact,
      });
      if (result.status === "changed") {
        setImpact(result.impact);
        setError("The area changed. Review the updated scope before archiving.");
      } else {
        onArchived(result.workspace);
      }
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "Couldn’t archive this item. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog className="archive-dialog" ref={dialog} aria-labelledby="container-archive-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending.current) onClose();
      }}>
      <h2 id="container-archive-title">Archive {impact?.areaName ?? target.name}?</h2>
      <p>{target.kind === "area"
        ? "The area and its contents will be hidden from the workspace."
        : "The project and its tasks will be hidden from the workspace."} You can restore it from Archive.</p>
      {target.kind === "area" && !impact && !error && <p role="status">Checking the area…</p>}
      {impact && <>
        <dl className="archive-impact">
          <dt>Projects</dt><dd>{impact.projects.length}</dd>
          <dt>Direct pending tasks</dt><dd>{impact.directTaskIds.length}</dd>
          <dt>Pending tasks in projects</dt><dd>{impact.projectTaskIds.length}</dd>
        </dl>
        {impact.projects.length > 0 && <ul className="archive-project-names" aria-label="Affected projects">
          {impact.projects.map(({ id, title }) => <li key={id}>{title}</li>)}
        </ul>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="edit-actions">
        <button className="secondary" type="button" autoFocus disabled={busy} onClick={onClose}>Cancel</button>
        {!impact && target.kind === "area" && error ? (
          <button type="button" onClick={() => { setError(""); setLoadAttempt((attempt) => attempt + 1); }}>Try again</button>
        ) : (
          <button className="danger-button" type="button" aria-disabled={busy || (target.kind === "area" && !impact)}
            onClick={() => void confirm()}>{busy ? "Archiving…" : "Archive"}</button>
        )}
      </div>
    </dialog>
  );
}

type ArchiveListProps = {
  containers: ArchivedContainers;
  restoring: string | null;
  onRestore: (target: ContainerTarget) => void;
};

export function ContainerArchiveList({ containers, restoring, onRestore }: ArchiveListProps) {
  const sections = [
    { kind: "area", title: "Areas", items: containers.areas },
    { kind: "project", title: "Projects", items: containers.projects },
  ] as const;
  if (!containers.areas.length && !containers.projects.length) {
    return <p className="empty">Archive is empty.</p>;
  }
  return sections.filter(({ items }) => items.length > 0).map(({ kind, title, items }) => (
    <section className="archive-section" key={kind} aria-label={title}>
      <h2>{title}</h2>
      <ul className="task-list">
        {items.map(({ id, name, areaName, parentArchived }) => (
          <li className="archive-container-row" key={id}>
            <div>
              <strong>{name}</strong>
              {areaName && <span className="task-status">{parentArchived ? `Restore ${areaName} first` : areaName}</span>}
            </div>
            <button className="secondary" type="button" aria-label={`Restore ${name}`}
              aria-disabled={restoring !== null || parentArchived} onClick={() => {
                if (restoring === null && !parentArchived) onRestore({ kind, id, name });
              }}>{restoring === id ? "Restoring…" : "Restore"}</button>
          </li>
        ))}
      </ul>
    </section>
  ));
}
