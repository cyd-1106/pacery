import { format, t } from "./shared/i18n/locale";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { ActionDisclosure, closeActionDisclosure } from "./ActionDisclosure";

export type ChecklistItem = { id: string; text: string; done: boolean };
export type ChecklistHistory = { undo: ChecklistItem[][]; redo: ChecklistItem[][] };

type Props = {
  taskId: string;
  items: ChecklistItem[];
  history: Map<string, ChecklistHistory>;
  disabled: boolean;
  save: (expected: ChecklistItem[], next: ChecklistItem[]) => Promise<void>;
};

const emptyHistory: ChecklistHistory = { undo: [], redo: [] };

export function Checklist({ taskId, items, history, disabled, save }: Props) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<ChecklistItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const checklist = useRef<HTMLDetailsElement>(null);
  const pending = useRef(false);
  const pendingItem = useRef<ChecklistItem | null>(null);
  const composing = useRef(false);
  const lastComposition = useRef(-Infinity);
  const versions = history.get(taskId) ?? emptyHistory;

  async function apply(next: ChecklistItem[], action: "edit" | "undo" | "redo" = "edit") {
    if (pending.current || disabled) return false;
    const active = document.activeElement;
    pending.current = true;
    setBusy(true);
    setError(false);
    try {
      await save(items, next);
      if (action === "undo") {
        history.set(taskId, { undo: versions.undo.slice(0, -1), redo: [...versions.redo, items] });
      } else {
        history.set(taskId, {
          undo: [...versions.undo.slice(-99), items],
          redo: action === "redo" ? versions.redo.slice(0, -1) : [],
        });
      }
      return true;
    } catch {
      setError(true);
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const target = active instanceof HTMLElement && active.isConnected && !active.matches(":disabled") && active !== document.body
          ? active
          : document.getElementById(`checklist-text-${taskId}`);
        target?.focus();
      });
    }
  }

  function guardKeys(event: KeyboardEvent<HTMLInputElement>) {
    if ((event.key === "Enter" || event.key === "Escape") &&
      (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
        performance.now() - lastComposition.current < 35)) {
      lastComposition.current = performance.now();
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape" && editing && !pending.current) {
      event.preventDefault();
      setEditing(null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (composing.current || performance.now() - lastComposition.current < 35) return;
    const text = (editing?.text ?? draft).trim();
    if (!text) return;
    if (editing) {
      if (items.find((item) => item.id === editing.id)?.text === text) {
        setEditing(null);
        return;
      }
      const next = items.map((item) => item.id === editing.id ? { ...item, text } : item);
      if (await apply(next)) setEditing(null);
    } else {
      const item = pendingItem.current?.text === text
        ? pendingItem.current
        : { id: crypto.randomUUID(), text, done: false };
      pendingItem.current = item;
      if (await apply([...items, item])) {
        pendingItem.current = null;
        setDraft("");
      }
    }
  }

  function move(index: number, delta: number) {
    const next = items.slice();
    const target = index + delta;
    [next[index], next[target]] = [next[target], next[index]];
    void apply(next);
  }

  const unavailable = disabled || busy;
  const previous = versions.undo[versions.undo.length - 1];
  const following = versions.redo[versions.redo.length - 1];
  const onHistory = useEffectEvent((direction: "undo" | "redo") => {
    if (editing) return;
    const next = direction === "undo" ? previous : following;
    if (next) void apply(next, direction);
  });

  useEffect(() => {
    const control = checklist.current;
    const receive = (event: Event) => onHistory((event as CustomEvent<"undo" | "redo">).detail);
    control?.addEventListener("pacery-checklist-history", receive);
    return () => control?.removeEventListener("pacery-checklist-history", receive);
  }, []);

  return (
    <details className="checklist" ref={checklist}>
      <summary>{t("Checklist")}{items.length > 0 ? ` · ${items.filter((item) => item.done).length}/${items.length}` : ""}</summary>
      {items.length > 0 && (
        <ol className="checklist-items">
          {items.map((item, index) => (
            <li key={item.id}>
              <input type="checkbox" checked={item.done} aria-label={item.text} disabled={unavailable}
                onChange={(event) => {
                  const done = event.currentTarget.checked;
                  void apply(items.map((entry) => entry.id === item.id ? { ...entry, done } : entry));
                }} />
              <button type="button" className="checklist-text" aria-label={format("Edit {name}", { name: item.text })} disabled={unavailable}
                onClick={() => {
                  setEditing(item);
                  requestAnimationFrame(() => document.getElementById(`checklist-text-${taskId}`)?.focus());
                }}>{item.text}</button>
              <ActionDisclosure label={t("Actions")} name={format("{name} checklist item actions", { name: item.text })}>
                {items.length > 1 && <>
                  <button type="button" className="secondary" disabled={unavailable || index === 0}
                    onClick={() => move(index, -1)}>{t("Move up")}</button>
                  <button type="button" className="secondary" disabled={unavailable || index === items.length - 1}
                    onClick={() => move(index, 1)}>{t("Move down")}</button>
                </>}
                <button type="button" className="task-cancel" aria-label={format("Remove {name}", { name: item.text })} disabled={unavailable}
                  onClick={(event) => {
                    const row = event.currentTarget.closest("li");
                    const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
                    closeActionDisclosure(event.currentTarget);
                    const fallback = document.getElementById(`checklist-text-${taskId}`);
                    (neighbor?.querySelector("summary") ?? fallback)?.focus();
                    void apply(items.filter(({ id }) => id !== item.id)).then((saved) => {
                      if (saved && item.id === editing?.id) setEditing(null);
                    });
                  }}>{t("Remove")}</button>
              </ActionDisclosure>
            </li>
          ))}
        </ol>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <label htmlFor={`checklist-text-${taskId}`}>{editing ? t("Edit checklist item") : t("New checklist item")}</label>
        <div className="capture-controls">
          <input id={`checklist-text-${taskId}`} value={editing?.text ?? draft} readOnly={unavailable}
            onChange={(event) => {
              if (editing) setEditing({ ...editing, text: event.target.value });
              else setDraft(event.target.value);
            }}
            onKeyDown={guardKeys}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => {
              composing.current = false;
              lastComposition.current = performance.now();
            }} />
          <button className="secondary task-editor-save" type="submit" disabled={unavailable || !(editing?.text ?? draft).trim()}>{editing ? t("Save item") : t("Add item")}</button>
          {editing && <button className="secondary" type="button" disabled={unavailable} onClick={() => setEditing(null)}>{t("Cancel edit")}</button>}
        </div>
      </form>
      {error && <p className="error" role="alert">{t("Checklist changes couldn’t be saved. Try again.")}</p>}
      {(previous || following) && (
        <div className="edit-actions">
          <button type="button" className="secondary" disabled={unavailable || !!editing || !previous}
            onClick={() => { if (previous) void apply(previous, "undo"); }}>{t("Undo checklist")}</button>
          <button type="button" className="secondary" disabled={unavailable || !!editing || !following}
            onClick={() => { if (following) void apply(following, "redo"); }}>{t("Redo checklist")}</button>
        </div>
      )}
    </details>
  );
}
