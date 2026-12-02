import { format, localizeMessage, t } from "../../shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./DataTools.css";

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
  { command: "export_tasks", label: t("Export tasks as JSON…"), working: t("Exporting…") },
  { command: "create_backup", label: t("Create full backup…"), working: t("Creating backup…") },
  { command: "preview_backup", label: t("Restore from backup…"), working: t("Checking backup…") },
];

type Props = {
  restoreBlocked: boolean;
  onRestored: () => void;
};

export function DataTools({ restoreBlocked, onRestored }: Props) {
  const pending = useRef(false);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const cancelPreview = useRef<HTMLButtonElement>(null);
  const [working, setWorking] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [safetyBackupBusy, setSafetyBackupBusy] = useState(false);
  const [safetyBackupMessage, setSafetyBackupMessage] = useState("");
  const safetyBackupTrigger = useRef<HTMLButtonElement>(null);
  const [restoreError, setRestoreError] = useState("");

  useEffect(() => {
    if (preview && !previewDialog.current?.open) {
      previewDialog.current?.showModal();
      cancelPreview.current?.focus();
    }
  }, [preview]);

  async function run(action: (typeof actions)[number], trigger: HTMLButtonElement) {
    if (pending.current || preview) return;
    pending.current = true;
    setWorking(action.working);
    setMessage("");
    setError("");
    let openingPreview = false;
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
        case "preview_backup": {
          const result = await invoke<BackupPreview | null>("preview_backup");
          openingPreview = Boolean(result);
          setSafetyBackupMessage("");
          setPreview(result);
          break;
        }
      }
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t finish the data operation. Try again."));
    } finally {
      pending.current = false;
      setWorking("");
      if (!openingPreview) trigger.focus();
    }
  }

  async function saveBeforeRestore() {
    if (!preview || pending.current) return;
    pending.current = true;
    setSafetyBackupBusy(true);
    setSafetyBackupMessage("");
    setRestoreError("");
    try {
      if (await invoke<boolean>("create_backup")) setSafetyBackupMessage(t("Backup saved. You can continue reviewing this restore."));
    } catch (reason) {
      setRestoreError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t finish the data operation. Try again."));
    } finally {
      pending.current = false;
      setSafetyBackupBusy(false);
      safetyBackupTrigger.current?.focus();
    }
  }

  async function restore() {
    if (!preview || pending.current || restoreBlocked) return;
    pending.current = true;
    setRestoring(true);
    setRestoreError("");
    try {
      await invoke("restore_backup", { restoreId: preview.restoreId });
      setMessage(t("Backup restored."));
      previewDialog.current?.close("restored");
      onRestored();
    } catch (reason) {
      setRestoreError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t restore the backup. Try again."));
    } finally {
      pending.current = false;
      setRestoring(false);
    }
  }

  return (
    <section className="data-tools" aria-labelledby="local-data-title">
      <h3 id="local-data-title">{t("Local data")}</h3>
      {actions.map((action) => (
        <button key={action.command} className="secondary" type="button" aria-disabled={Boolean(working)}
          ref={action.command === "preview_backup" ? previewTrigger : undefined} onClick={(event) => void run(action, event.currentTarget)}>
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
          <p className="backup-source"><span>{t("Backup source")}</span> <strong>{preview.fileName}</strong></p>
          <details>
            <summary>{t("Items in this backup")}</summary>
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
          </details>
          <p>{t("Restoring replaces your areas, projects and saved tasks, including Logbook and Trash, and clears undo history.")}</p>
          <p>{t("Pacery opens Inbox after the restore.")}</p>
          <button ref={safetyBackupTrigger} className="secondary" type="button" aria-disabled={safetyBackupBusy || restoring}
            onClick={() => void saveBeforeRestore()}>{safetyBackupBusy ? t("Creating backup…") : t("Back up current workspace first…")}</button>
          {safetyBackupMessage && <p role="status">{safetyBackupMessage}</p>}
          {restoreBlocked && <p>{t("Close the task editor or wait for the current save to finish.")}</p>}
          {restoreError && <p className="error" role="alert">{restoreError}</p>}
          <div className="backup-preview-actions">
            <button ref={cancelPreview} className="secondary" type="button" disabled={restoring || safetyBackupBusy} onClick={() => previewDialog.current?.close()}>
              {t("Cancel")}
            </button>
            <button className="danger-button" type="button" aria-disabled={restoring || safetyBackupBusy || restoreBlocked}
              onClick={() => void restore()}>
              {restoring ? t("Restoring…") : t("Restore Backup")}
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
