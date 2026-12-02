import type { CompositionEventHandler, FormEventHandler, KeyboardEventHandler, RefObject } from "react";
import type { Heading } from "../organization/organization";
import { destinationKey } from "../tasks/taskDestinations";
import type { MoveOption } from "../tasks/taskDestinations";
import { format, t } from "../../shared/i18n/locale";
import { inboxCapture, standaloneCapture } from "./captureTarget";
import type { CaptureTarget } from "./captureTarget";

export function CaptureForm({
  input, title, saving, saveError, hasDraft, changingCaptureTarget, captureDayLabel, captureKey, captureHeading,
  captureTarget, captureTargetMissing, moveOptions, projectHeadings, projectId, retargetCapture,
  onTitleKeyDown, onCompositionStart, onCompositionEnd, onTitleChange, onToggleTarget, onHeadingChange, onSubmit,
}: {
  input: RefObject<HTMLInputElement | null>;
  title: string; saving: boolean; saveError: "write" | "destination" | null;
  hasDraft: boolean; changingCaptureTarget: boolean;
  captureDayLabel: string; captureKey: string; captureHeading: string | null | undefined;
  captureTarget: CaptureTarget; captureTargetMissing: boolean;
  moveOptions: MoveOption[]; projectHeadings: Heading[]; projectId: string | null;
  retargetCapture: (target: CaptureTarget) => void;
  onTitleKeyDown: KeyboardEventHandler<HTMLInputElement>;
  onCompositionStart: CompositionEventHandler<HTMLInputElement>;
  onCompositionEnd: CompositionEventHandler<HTMLInputElement>;
  onTitleChange: (title: string) => void;
  onToggleTarget: () => void;
  onHeadingChange: (heading: string | null) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
}) {
  return (
    <form className="capture" onSubmit={onSubmit}>
      <label className="sr-only" htmlFor="task-title">{t("New task")}</label>
      <div className="capture-controls">
        <input id="task-title" ref={input} value={title} readOnly={saving}
          aria-describedby={captureTargetMissing ? "capture-destination capture-destination-error" : "capture-destination"}
          onKeyDown={onTitleKeyDown}
          onCompositionStart={onCompositionStart}
          onCompositionEnd={onCompositionEnd}
          onChange={(event) => onTitleChange(event.target.value)}
          placeholder={t("What needs doing?")} autoComplete="off" />
        <button type="submit" disabled={saving || !title.trim() || captureTargetMissing}>
          {saving ? t("Adding…") : saveError === "write" ? t("Try again") : t("Add task")}
        </button>
      </div>
      <div className="capture-destination">
        <span id="capture-destination">{format("Save to {name}", { name: captureDayLabel })}</span>
        {hasDraft && <button className="secondary" type="button" disabled={saving}
          aria-expanded={changingCaptureTarget} aria-controls="capture-destination-picker"
          onClick={onToggleTarget}>{t("Change destination…")}</button>}
      </div>
      {hasDraft && <fieldset id="capture-destination-picker" className="capture-destination-picker"
        disabled={saving} hidden={!changingCaptureTarget}>
        <legend className="sr-only">{t("Change destination…")}</legend>
        <label>{t("Destination")}
          <select value={captureTargetMissing ? "" : captureKey} onChange={(event) => {
            const option = moveOptions.find(({ destination }) => destinationKey(destination) === event.target.value);
            if (option) retargetCapture({ ...option, day: option.destination.kind === "standalone" ? captureTarget.day : null });
          }}>
            {captureTargetMissing && <option value="" disabled>{t("Choose a destination")}</option>}
            {moveOptions.map((option) => <option key={destinationKey(option.destination)}
              value={destinationKey(option.destination)}>{option.label}</option>)}
          </select>
        </label>
        {captureTarget.destination.kind === "standalone" && <label>{t("Start date")}
          <input type="date" min="0001-01-01" max="9999-12-31" value={captureTarget.day ?? ""}
            onChange={(event) => retargetCapture(standaloneCapture(event.target.value || null))} />
        </label>}
      </fieldset>}
      {captureHeading !== undefined && projectHeadings.length > 0 && <div className="capture-heading">
        <label htmlFor="capture-heading">{t("Heading")}</label>
        <select id="capture-heading" value={captureTargetMissing ? "__unavailable" : captureHeading ?? ""} disabled={saving} onChange={(event) => {
          const next = event.target.value || null;
          onHeadingChange(next);
          const option = moveOptions.find(({ destination }) =>
            destination.kind === "project" && destination.id === projectId && destination.headingId === next);
          if (option) retargetCapture({ ...option, day: null });
        }}>
          {captureTargetMissing && <option value="__unavailable" disabled>{t("Choose a destination")}</option>}
          <option value="">{t("Ungrouped")}</option>
          {projectHeadings.map((heading) => <option key={heading.id} value={heading.id}>{heading.title}</option>)}
        </select>
      </div>}
      {captureTargetMissing && <div className="capture-destination-error">
        <p id="capture-destination-error" className="error" role="alert">{t("This capture destination is unavailable.")}</p>
        {hasDraft && <button className="secondary" type="button" onClick={() => {
          retargetCapture(inboxCapture);
          input.current?.focus();
        }}>{t("Use Inbox")}</button>}
      </div>}
      {saveError === "write" && <p className="error" role="alert">{t("Task couldn’t be saved. Your draft is still here.")}</p>}
    </form>
  );
}
