import { useEffect, useEffectEvent, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { CaptureForm } from "../capture/CaptureForm";
import { localizeMessage, t } from "../../shared/i18n/locale";

export default function QuickEntry() {
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const request = useRef<{ id: string; title: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function finish(save: boolean, restoreFocus = true) {
    if (pending.current || (save && !title.trim())) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (save) {
        const taskTitle = title.trim();
        if (request.current?.title !== taskTitle) {
          request.current = { id: crypto.randomUUID(), title: taskTitle };
        }
        await invoke("save_quick_entry", { requestId: request.current.id, title: taskTitle });
      }
      await invoke("finish_quick_entry", { restoreFocus });
      setTitle("");
      request.current = null;
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Quick Entry couldn’t finish."));
      if (restoreFocus) input.current?.focus();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const cancel = useEffectEvent((restoreFocus: boolean) => { void finish(false, restoreFocus); });
  useEffect(() => {
    input.current?.focus();
    let active = true;
    const listeners = [
      listen<"undo" | "redo">("task-history-menu", ({ payload }) => {
        if (active && document.activeElement === input.current) document.execCommand(payload);
      }),
      listen("quick-entry-shown", () => { if (active) input.current?.focus(); }),
      listen<boolean>("quick-entry-cancel", ({ payload }) => { if (active) cancel(payload); }),
    ];
    for (const listener of listeners) {
      void listener.catch((reason) => console.error(t("Couldn’t connect the Quick Entry window events."), reason));
    }
    return () => {
      active = false;
      for (const listener of listeners) void listener.then((unlisten) => unlisten(), () => {});
    };
  }, []);

  return (
    <main className="quick-entry capture-surface" aria-label={t("Quick Entry")}>
      <CaptureForm input={input} destination={t("Inbox")} title={title} busy={busy}
        error={error && `${error} ${t("Your draft is still here.")}`}
        onTitleChange={setTitle} onSave={() => void finish(true)} onCancel={() => void finish(false)} />
    </main>
  );
}
