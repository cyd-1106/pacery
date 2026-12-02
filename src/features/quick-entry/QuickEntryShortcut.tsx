import { format, localizeMessage, t } from "../../shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";

export type ShortcutStatus = { accelerator: string; registered: boolean };
const defaultShortcut = "Control+Shift+Space";

export function useQuickEntryShortcut(enabled = true) {
  const [status, setStatus] = useState<ShortcutStatus | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let revision = 0;
    function refresh() {
      const read = ++revision;
      void invoke<ShortcutStatus>("quick_entry_shortcut").then((result) => {
        if (read === revision) setStatus(result);
      }).catch(() => {
        // The settings dialog can report a read error and accept a replacement.
      });
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      revision++;
      window.removeEventListener("focus", refresh);
    };
  }, [enabled]);
  return [status, setStatus] as const;
}

export function QuickEntryShortcutDialog({ onClose }: { onClose: (status?: ShortcutStatus) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [status, setStatus] = useState<ShortcutStatus | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const shortcut = draft ?? status?.accelerator ?? "";
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    let active = true;
    void invoke<ShortcutStatus>("quick_entry_shortcut").then((result) => {
      if (active) setStatus(result);
    }).catch(() => {
      if (active) setError(t("Couldn’t read the shortcut settings."));
    });
    return () => { active = false; };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !shortcut.trim()) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<ShortcutStatus>("change_quick_entry_shortcut", { accelerator: shortcut });
      dialog.current?.close();
      onClose(result);
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t change the shortcut."));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="quick-entry-shortcut-title" onCancel={(event) => {
    event.preventDefault();
    if (!pending.current) onClose();
  }}>
    <h2 id="quick-entry-shortcut-title">{t("Quick Entry Shortcut")}</h2>
    {status && !status.registered && <p role="status">{format("“{keys}” is unavailable.", { keys: status.accelerator })}</p>}
    <form className="area-name-form" onSubmit={(event) => void save(event)}>
      <label htmlFor="entry-accelerator">{t("Global shortcut")}</label>
      <input id="entry-accelerator" value={shortcut} autoFocus autoComplete="off" spellCheck={false} readOnly={busy}
        placeholder={defaultShortcut} aria-describedby="shortcut-format" onChange={(event) => setDraft(event.target.value)} />
      <small id="shortcut-format">{t("Use + between keys, as in Control+Shift+Space. Use a letter, number, Space, or F1–F12 as the final key.")}</small>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="edit-actions">
        <button className="secondary" type="button" disabled={busy} onClick={() => setDraft(defaultShortcut)}>{t("Use default")}</button>
        <button className="secondary" type="button" disabled={busy} onClick={() => onClose()}>{t("Cancel")}</button>
        <button type="submit" disabled={busy || !shortcut.trim()}>{t("Save shortcut")}</button>
      </div>
    </form>
  </dialog>;
}
