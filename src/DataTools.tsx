import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type DataAction = "export_tasks" | "create_backup" | "preview_backup";
type BackupPreview = {
  fileName: string;
  inbox: number;
  completed: number;
  canceled: number;
  trash: number;
};

const actions: { command: DataAction; label: string; working: string }[] = [
  { command: "export_tasks", label: "Export JSON…", working: "Exporting…" },
  { command: "create_backup", label: "Create Backup…", working: "Creating backup…" },
  { command: "preview_backup", label: "Preview Backup…", working: "Checking backup…" },
];

export function DataTools() {
  const pending = useRef(false);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const [working, setWorking] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<BackupPreview | null>(null);

  useEffect(() => {
    if (preview && !previewDialog.current?.open) previewDialog.current?.showModal();
  }, [preview]);

  async function run(action: (typeof actions)[number]) {
    if (pending.current) return;
    pending.current = true;
    setWorking(action.working);
    setMessage("");
    setError("");
    try {
      switch (action.command) {
        case "export_tasks": {
          const count = await invoke<number | null>("export_tasks");
          if (count !== null) setMessage(`${count} ${count === 1 ? "task" : "tasks"} exported.`);
          break;
        }
        case "create_backup":
          if (await invoke<boolean>("create_backup")) setMessage("Backup saved.");
          break;
        case "preview_backup":
          setPreview(await invoke<BackupPreview | null>("preview_backup"));
          break;
      }
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "Couldn’t finish the data operation. Try again.");
    } finally {
      pending.current = false;
      setWorking("");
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
          onClose={() => {
            setPreview(null);
            previewTrigger.current?.focus();
          }}>
          <h2 id="backup-preview-title">Backup Preview</h2>
          <p>{preview.fileName}</p>
          <dl>
            <dt>Inbox</dt><dd>{preview.inbox}</dd>
            <dt>Completed</dt><dd>{preview.completed}</dd>
            <dt>Canceled</dt><dd>{preview.canceled}</dd>
            <dt>Trash</dt><dd>{preview.trash}</dd>
          </dl>
          <form method="dialog">
            <button className="secondary" type="submit">Close</button>
          </form>
        </dialog>
      )}
    </div>
  );
}
