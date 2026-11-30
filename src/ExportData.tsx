import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export function ExportData() {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function exportData() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const count = await invoke<number | null>("export_tasks");
      if (count !== null) setMessage(`${count} ${count === 1 ? "task" : "tasks"} exported.`);
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "Couldn’t export Pacery data. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="data-export">
      <button className="nav-item" type="button" aria-disabled={busy} onClick={() => void exportData()}>
        Export JSON…
      </button>
      <div className="export-message" role="status">{busy ? "Exporting…" : message}</div>
      {error && <p className="export-message export-error" role="alert">{error}</p>}
    </div>
  );
}
