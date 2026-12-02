import { localizeMessage, t } from "./shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";

export type Area = { id: string; name: string };

type Props = {
  area: Area | null;
  onClose: () => void;
  onSaved: (areas: Area[], id: string) => void;
};

export function AreaNameDialog({ area, onClose, onSaved }: Props) {
  return <NameDialog controlId="area-name" name={area?.name ?? ""} existingId={area?.id}
    title={area ? t("Rename Area") : t("New Area")} label="Name" submitLabel={area ? t("Save name") : t("Create Area")}
    onClose={onClose} onSave={async (id, name) => {
      const areas = area
        ? await invoke<Area[]>("rename_area", { id, name })
        : await invoke<Area[]>("create_area", { requestId: id, name });
      onSaved(areas, id);
    }} />;
}

type NameDialogProps = {
  controlId: string; name: string; existingId?: string; title: string; label: string; submitLabel: string;
  onClose: () => void; onSave: (id: string, value: string) => Promise<void>;
};

export function NameDialog({ controlId, name: initialName, existingId, title, label, submitLabel, onClose, onSave }: NameDialogProps) {
  const [name, setName] = useState(initialName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const composition = useRef({ active: false, endedAt: -Infinity });
  const pending = useRef<{ id: string; name: string } | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    input.current?.focus();
  }, []);

  function composing() {
    return composition.current.active || performance.now() - composition.current.endedAt < 35;
  }

  function dismiss() {
    if (busy.current) return;
    dialog.current?.close();
    onClose();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = name.trim();
    if (!value || busy.current || composing()) return;
    const request = pending.current?.name === value ? pending.current : { id: crypto.randomUUID(), name: value };
    pending.current = request;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      await onSave(existingId ?? request.id, value);
      dialog.current?.close();
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t save the name. Try again."));
      input.current?.focus();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={`${controlId}-title`} onCancel={(event) => {
      event.preventDefault();
      if (!composing()) dismiss();
    }}>
      <h2 id={`${controlId}-title`}>{title}</h2>
      <form className="area-name-form" onSubmit={(event) => void save(event)}>
        <label htmlFor={controlId}>{label}</label>
        <input ref={input} id={controlId} value={name} readOnly={saving} autoComplete="off"
          onChange={(event) => setName(event.target.value)}
          onCompositionStart={() => { composition.current.active = true; }}
          onCompositionEnd={() => { composition.current = { active: false, endedAt: performance.now() }; }}
          onKeyDown={(event) => {
            if ((event.key === "Enter" || event.key === "Escape") &&
                (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing())) {
              composition.current.endedAt = performance.now();
              event.stopPropagation();
            }
          }} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="edit-actions">
          <button className="secondary" type="button" disabled={saving} onClick={dismiss}>{t("Cancel")}</button>
          <button type="submit" disabled={saving || !name.trim()}>{submitLabel}</button>
        </div>
      </form>
    </dialog>
  );
}
