import { format, localizeMessage, t } from "../../shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Project, Heading } from "./organization";

export type ContainerTarget = { id: string; name: string };
export type ArchivedContainers = { projects: { id: string; name: string }[] };
export type ContainerWorkspace<Task> = {
  projects: Project[];
  tasks: Task[];
  headings: Heading[];
  archived: ArchivedContainers;
};

type ArchiveDialogProps<Task> = {
  target: ContainerTarget;
  onClose: () => void;
  onArchived: (workspace: ContainerWorkspace<Task>) => void;
};

export function ContainerArchiveDialog<Task>({ target, onClose, onArchived }: ArchiveDialogProps<Task>) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  function dismiss() {
    if (pending.current) return;
    dialog.current?.close();
    onClose();
  }

  async function confirm() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const workspace = await invoke<ContainerWorkspace<Task>>("archive_container", { id: target.id });
      dialog.current?.close();
      onArchived(workspace);
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t archive this item. Try again."));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog className="archive-dialog" ref={dialog} aria-labelledby="container-archive-title"
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <h2 id="container-archive-title">{format("Archive {name}?", { name: target.name })}</h2>
      <p>{t("The project and its tasks will be hidden from the workspace.")} {t("You can restore it from Archive.")}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="edit-actions">
        <button className="secondary" type="button" autoFocus disabled={busy} onClick={dismiss}>{t("Cancel")}</button>
        <button className="danger-button" type="button" aria-disabled={busy}
          onClick={() => void confirm()}>{busy ? t("Archiving…") : t("Archive")}</button>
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
  if (!containers.projects.length) return <p className="empty">{t("Archive is empty.")}</p>;
  return (
    <section className="archive-section" aria-label={t("Projects")}>
      <h2>{t("Projects")}</h2>
      <ul className="task-list">
        {containers.projects.map(({ id, name }) => (
          <li className="archive-container-row" key={id}>
            <strong>{name}</strong>
            <button className="secondary" type="button" aria-label={format("Restore {name}", { name })}
              aria-disabled={restoring !== null} onClick={() => {
                if (restoring === null) onRestore({ id, name });
              }}>{restoring === id ? t("Restoring…") : t("Restore")}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
