import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent, PointerEvent as ReactPointerEvent } from "react";

export type Destination =
  | { kind: "inbox" }
  | { kind: "area"; id: string }
  | { kind: "project"; id: string; headingId: string | null };

export type MoveOption = { label: string; destination: Destination };

export function destinationKey(destination: Destination) {
  switch (destination.kind) {
    case "inbox": return "inbox";
    case "area": return `area:${destination.id}`;
    case "project": return `project:${destination.id}:${destination.headingId ?? ""}`;
  }
}

type DialogProps = {
  options: MoveOption[];
  count: number;
  onClose: () => void;
  onMove: (option: MoveOption) => Promise<void>;
};

export function TaskMoveDialog({ options, count, onClose, onMove }: DialogProps) {
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const pending = useRef(false);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const option = options.find(({ destination }) => destinationKey(destination) === selected);
    if (!option || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await onMove(option);
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "Couldn’t move the tasks. Try again.");
      requestAnimationFrame(() => select.current?.focus());
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="move-dialog-title" onCancel={(event) => {
      event.preventDefault();
      if (!pending.current) onClose();
    }}>
      <h2 id="move-dialog-title">Move {count === 1 ? "task" : `${count} tasks`}</h2>
      <form className="area-name-form" onSubmit={(event) => void submit(event)}>
        {options.length > 0 ? <>
          <label htmlFor="move-destination">Destination</label>
          <select id="move-destination" ref={select} value={selected} disabled={saving} autoFocus
            onChange={(event) => setSelected(event.target.value)}>
            <option value="">Choose a destination</option>
            {options.map(({ destination, label }) => (
              <option key={destinationKey(destination)} value={destinationKey(destination)}>{label}</option>
            ))}
          </select>
        </> : <p>No other destinations are available.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="edit-actions">
          <button className="secondary" type="button" disabled={saving} onClick={onClose}>Cancel</button>
          {options.length > 0 && <button type="submit" disabled={!selected || saving}>{saving ? "Moving…" : "Move"}</button>}
        </div>
      </form>
    </dialog>
  );
}

type Gesture<T> = {
  id: number;
  x: number;
  y: number;
  sources: T[];
  active: boolean;
};

export function useTaskDrag<T>(onDrop: (sources: T[], target: string) => void) {
  const gesture = useRef<Gesture<T> | null>(null);
  const canceledPointer = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const drop = useEffectEvent(onDrop);

  useEffect(() => {
    function clear() {
      gesture.current = null;
      setDragging(false);
    }

    function move(event: PointerEvent) {
      const current = gesture.current;
      if (!current || event.pointerId !== current.id) return;
      if (event.buttons === 0) {
        clear();
        return;
      }
      if (!current.active) {
        if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 7) return;
        current.active = true;
        setDragging(true);
      }
      event.preventDefault();
    }

    function release(event: PointerEvent) {
      const current = gesture.current;
      if (canceledPointer.current === event.pointerId) {
        canceledPointer.current = null;
      } else {
        if (!current || event.pointerId !== current.id) return;
        clear();
        if (!current.active) return;
      }
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 0);
      if (!current?.active) return;
      const target = document.elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-move-target]")?.dataset.moveTarget;
      if (target) drop(current.sources, target);
    }

    function cancel(event: PointerEvent) {
      if (event.pointerId === gesture.current?.id) clear();
    }

    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && gesture.current?.active) {
        event.preventDefault();
        event.stopPropagation();
        canceledPointer.current = gesture.current.id;
        clear();
      }
    }

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", clear);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", clear);
      window.removeEventListener("keydown", escape, true);
      gesture.current = null;
    };
  }, []);

  function start(event: ReactPointerEvent, sources: T[]) {
    if (gesture.current || event.button !== 0 || !event.isPrimary || event.pointerType === "touch"
        || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    canceledPointer.current = null;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, sources, active: false };
  }

  return { dragging, start, suppressClick };
}
