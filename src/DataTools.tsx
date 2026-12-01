import { format, localizeMessage, t } from "./locale";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type DataAction = "export_tasks" | "create_backup" | "preview_backup";
type BackupPreview = {
  restoreId: string;
  fileName: string;
  inbox: number;
  standalone: number;
  areaTasks: number;
  areas: number;
  projects: number;
  headings: number;
  projectTasks: number;
  completed: number;
  canceled: number;
  trash: number;
};

const actions: { command: DataAction; label: string; working: string }[] = [
  { command: "export_tasks", label: t("Export JSON…"), working: t("Exporting…") },
  { command: "create_backup", label: t("Create Backup…"), working: t("Creating backup…") },
  { command: "preview_backup", label: t("Preview Backup…"), working: t("Checking backup…") },
];

type Props = {
  restoreBlocked: boolean;
  onRestored: () => void;
};

export function DataTools({ restoreBlocked, onRestored }: Props) {
  const pending = useRef(false);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const [working, setWorking] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");

  useEffect(() => {
    if (preview && !previewDialog.current?.open) previewDialog.current?.showModal();
  }, [preview]);

  async function run(action: (typeof actions)[number]) {
    if (pending.current || preview) return;
    pending.current = true;
    setWorking(action.working);
    setMessage("");
    setError("");
    try {
      switch (action.command) {
        case "export_tasks": {
          const count = await invoke<number | null>("export_tasks");
          if (count !== null) setMessage(format("{count} {items} exported.", { count, items: count === 1 ? "task" : "tasks" }));
          break;
        }
        case "create_backup":
          if (await invoke<boolean>("create_backup")) setMessage(t("Backup saved."));
          break;
        case "preview_backup":
          setPreview(await invoke<BackupPreview | null>("preview_backup"));
          break;
      }
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t finish the data operation. Try again."));
    } finally {
      pending.current = false;
      setWorking("");
    }
  }

  async function restore() {
    if (!preview || pending.current || restoreBlocked) return;
    pending.current = true;
    setRestoring(true);
    setRestoreError("");
    try {
      await invoke("restore_backup", { restoreId: preview.restoreId });
      onRestored();
      setMessage(t("Backup restored."));
      previewDialog.current?.close("restored");
    } catch (reason) {
      setRestoreError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t restore the backup. Try again."));
    } finally {
      pending.current = false;
      setRestoring(false);
    }
  }

  return (
    <div className="data-tools">
      {actions.map((action) => (
        <button key={action.command} className="nav-item" type="button" aria-disabled={Boolean(working)}
          ref={action.command === "preview_backup" ? previewTrigger : undefined} onClick={() => void run(action)}>
          {action.label}
        </button>
      ))}
      <div className="data-message" role="status">{working || message}</div>
      {error && <p className="data-message data-error" role="alert">{error}</p>}
      {preview && (
        <dialog className="backup-preview" ref={previewDialog} aria-labelledby="backup-preview-title"
          onCancel={(event) => {
            if (pending.current) event.preventDefault();
          }}
          onClose={(event) => {
            setPreview(null);
            setRestoreError("");
            if (event.currentTarget.returnValue !== "restored") previewTrigger.current?.focus();
            void invoke("discard_backup_preview", { restoreId: preview.restoreId }).catch(() => {});
          }}>
          <h2 id="backup-preview-title">{t("Backup Preview")}</h2>
          <p>{preview.fileName}</p>
          <dl>
            <dt>{t("Areas")}</dt><dd>{preview.areas}</dd>
            <dt>{t("Projects")}</dt><dd>{preview.projects}</dd>
            <dt>{t("Headings")}</dt><dd>{preview.headings}</dd>
            <dt>{t("Inbox")}</dt><dd>{preview.inbox}</dd>
            <dt>{t("Standalone tasks")}</dt><dd>{preview.standalone}</dd>
            <dt>{t("Area tasks")}</dt><dd>{preview.areaTasks}</dd>
            <dt>{t("Project tasks")}</dt><dd>{preview.projectTasks}</dd>
            <dt>{t("Completed")}</dt><dd>{preview.completed}</dd>
            <dt>{t("Canceled")}</dt><dd>{preview.canceled}</dd>
            <dt>{t("Trash")}</dt><dd>{preview.trash}</dd>
          </dl>
          <p>{t("Restoring replaces your areas, projects and saved tasks, including Logbook and Trash, and clears undo history.")}</p>
          {restoreBlocked && <p>{t("Close the task editor or wait for the current save to finish.")}</p>}
          {restoreError && <p className="error" role="alert">{restoreError}</p>}
          <div className="backup-preview-actions">
            <button className="secondary" type="button" disabled={restoring} onClick={() => previewDialog.current?.close()}>
              {t("Cancel")}
            </button>
            <button className="danger-button" type="button" aria-disabled={restoring || restoreBlocked}
              onClick={() => void restore()}>
              {restoring ? t("Restoring…") : t("Restore Backup")}
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}
