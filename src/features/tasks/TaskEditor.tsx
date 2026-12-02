import type { ComponentProps, MouseEventHandler, ReactNode, Ref } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ActionDisclosure } from "../../shared/ui/ActionDisclosure";
import { Checklist } from "./Checklist";
import { noteLinks } from "./TaskReadPreview";
import { format, t } from "../../shared/i18n/locale";

type CompositionHandlers = Pick<ComponentProps<"textarea">, "onCompositionStart" | "onCompositionEnd">;

export function TaskTitleEditor({ title, readOnly, inputRef, onFocus, onTitleChange, ...composition }: CompositionHandlers & {
  title: string;
  readOnly: boolean;
  inputRef: Ref<HTMLTextAreaElement>;
  onFocus: () => void;
  onTitleChange: (title: string) => void;
}) {
  return <div className="task-title-editor">
    {/* Use the same wrapping as the task button to size the field. */}
    <span className="task-title" aria-hidden="true">{title}{"\u200b"}</span>
    <textarea className="task-title" id="edit-title" ref={inputRef} rows={1} form="task-edit-form"
      aria-label={t("Title")} value={title} readOnly={readOnly} onFocus={onFocus} {...composition}
      onChange={(event) => onTitleChange(event.target.value.replace(/[\r\n]/g, ""))} />
  </div>;
}

type Props = CompositionHandlers & {
  notes: string;
  error: string;
  readOnly: boolean;
  actionsDisabled: boolean;
  pauseDisabled: boolean;
  paused: boolean;
  checklist: ComponentProps<typeof Checklist>;
  scheduleActions: ReactNode;
  schedulePanel: ReactNode;
  onNotesChange: (notes: string) => void;
  onLinkError: (message: string) => void;
  onSave: () => void;
  onDiscard: () => void;
  onTogglePause: MouseEventHandler<HTMLButtonElement>;
  onCancelTask: MouseEventHandler<HTMLButtonElement>;
  onTrashTask: MouseEventHandler<HTMLButtonElement>;
};

export function TaskEditor({
  notes, error, readOnly, actionsDisabled, pauseDisabled, paused, checklist, scheduleActions, schedulePanel,
  onNotesChange, onLinkError, onSave, onDiscard, onTogglePause, onCancelTask, onTrashTask, ...composition
}: Props) {
  return <div className="task-expansion">
    <div className="task-editor">
      <form className="task-fields" id="task-edit-form"
        onSubmit={(event) => { event.preventDefault(); onSave(); }}>
        <label htmlFor="edit-notes">{t("Notes")}</label>
        <textarea id="edit-notes" rows={3} value={notes} readOnly={readOnly} {...composition}
          onChange={(event) => onNotesChange(event.target.value)} />
        {noteLinks(notes).map((link) => (
          <button className="note-link" key={link} type="button"
            onClick={() => void openUrl(link).catch(() => onLinkError(t("The link couldn’t be opened.")))}>
            {format("Open {link}", { link })}
          </button>
        ))}
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      <Checklist {...checklist} />
      <div className="task-editor-details">{scheduleActions}</div>
      {schedulePanel}
      <small className="task-editor-note">{t("Dates and checklist changes are saved separately.")}</small>
      <div className="edit-actions task-editor-actions">
        <button className="secondary task-editor-save" type="submit" form="task-edit-form" disabled={actionsDisabled}>{t("Save changes")}</button>
        <button className="secondary" type="button" disabled={actionsDisabled} onClick={onDiscard}>{t("Discard changes")}</button>
        <ActionDisclosure label={t("More actions")}>
          <button className="secondary" type="button" disabled={pauseDisabled} onClick={onTogglePause}>
            {paused ? t("Resume task") : t("Pause task…")}
          </button>
          <button className="task-cancel" type="button" disabled={actionsDisabled} onClick={onCancelTask}>{t("Cancel task")}</button>
          <button className="task-cancel" type="button" disabled={actionsDisabled} onClick={onTrashTask}>{t("Move to Trash")}</button>
        </ActionDisclosure>
      </div>
    </div>
  </div>;
}
