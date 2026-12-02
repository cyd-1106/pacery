import { useLayoutEffect, useRef } from "react";
import type { ComponentProps } from "react";
import { t } from "../../shared/i18n/locale";
import { CaptureForm } from "./CaptureForm";

export function CaptureDialog(props: Omit<ComponentProps<typeof CaptureForm>, "input">) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pressedBackdrop = useRef(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
    return () => element?.close();
  }, []);

  return (
    <dialog className="capture-dialog" aria-label={t("New task")} ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!props.busy && document.activeElement === event.currentTarget) props.onCancel();
      }}
      onPointerDown={(event) => {
        pressedBackdrop.current = event.button === 0 && event.target === event.currentTarget;
      }}
      onPointerCancel={() => { pressedBackdrop.current = false; }}
      onPointerUp={(event) => {
        const dismiss = pressedBackdrop.current && event.target === event.currentTarget && !props.busy;
        pressedBackdrop.current = false;
        if (dismiss) props.onCancel();
      }}>
      <div className="capture-panel capture-surface">
        <CaptureForm {...props} input={input} />
      </div>
    </dialog>
  );
}
