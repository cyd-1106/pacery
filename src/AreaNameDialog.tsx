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
  const [name, setName] = useState(area?.name ?? "");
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
      const id = area?.id ?? request.id;
      const areas = await (area
        ? invoke<Area[]>("rename_area", { id, name: value })
        : invoke<Area[]>("create_area", { requestId: id, name: value }));
      onSaved(areas, id);
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "Couldn’t save the area. Try again.");
      input.current?.focus();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="area-name-title" onCancel={(event) => {
      event.preventDefault();
      if (!busy.current && !composing()) onClose();
    }}>
      <h2 id="area-name-title">{area ? "Rename Area" : "New Area"}</h2>
      <form className="area-name-form" onSubmit={(event) => void save(event)}>
        <label htmlFor="area-name">Name</label>
        <input ref={input} id="area-name" value={name} readOnly={saving} autoComplete="off"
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
          <button className="secondary" type="button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" disabled={saving || !name.trim()}>{area ? "Save name" : "Create Area"}</button>
        </div>
      </form>
    </dialog>
  );
}
