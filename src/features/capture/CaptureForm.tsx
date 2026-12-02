import { useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { format, t } from "../../shared/i18n/locale";

export function CaptureForm({ input, destination, title, busy, blocked, error, onTitleChange, onSave, onCancel }: {
  input: RefObject<HTMLInputElement | null>;
  destination: string | null;
  title: string;
  busy: boolean;
  blocked?: boolean;
  error?: ReactNode;
  onTitleChange: (title: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const composition = useRef({ active: false, endedAt: -Infinity });
  const composing = () => composition.current.active || performance.now() - composition.current.endedAt < 35;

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
        if (!busy) onCancel();
      }
    }} onCompositionStart={() => { composition.current.active = true; }}
      onCompositionEnd={() => { composition.current = { active: false, endedAt: performance.now() }; }}>
      <div className="capture-line">
        <label className="sr-only" htmlFor="task-title">{t("New task")}</label>
        <input id="task-title" ref={input} value={title} readOnly={busy} aria-describedby="capture-destination"
          onChange={(event) => onTitleChange(event.target.value)} placeholder={t("What needs doing?")} autoComplete="off" />
        <button type="submit" disabled={busy || blocked || !title.trim()}>
          {busy ? t("Adding…") : t("Add task")}
        </button>
      </div>
      <p className="capture-location" id="capture-destination">{destination === null
        ? t("New tasks are quickly saved to Inbox")
        : format("New tasks are quickly saved to {name}", { name: destination })}</p>
      {error && <p className="capture-error error" role="alert">{error}</p>}
    </form>
  );
}
