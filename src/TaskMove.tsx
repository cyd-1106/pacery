import { format, localizeMessage, t } from "./shared/i18n/locale";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";

export type Destination =
  | { kind: "inbox" }
  | { kind: "standalone" }
  | { kind: "area"; id: string }
  | { kind: "project"; id: string; headingId: string | null };

export type MoveOption = { label: string; destination: Destination };

export function destinationKey(destination: Destination) {
  switch (destination.kind) {
    case "inbox": return "inbox";
    case "standalone": return "standalone";
    case "area": return `area:${destination.id}`;
    case "project": return `project:${destination.id}:${destination.headingId ?? ""}`;
  }
}

export function moveChoices(
  areas: { id: string; name: string }[],
  projects: { id: string; title: string; areaId: string | null }[],
  headings: { id: string; title: string; projectId: string }[],
): MoveOption[] {
  const names = new Map(areas.map(({ id, name }) => [id, name]));
  const headingsByProject = new Map<string, typeof headings>();
  for (const heading of headings) {
    const group = headingsByProject.get(heading.projectId);
    if (group) group.push(heading);
    else headingsByProject.set(heading.projectId, [heading]);
  }
  return [
    { label: t("Inbox"), destination: { kind: "inbox" } },
    { label: t("Standalone tasks"), destination: { kind: "standalone" } },
    ...areas.map((item): MoveOption => ({ label: item.name, destination: { kind: "area", id: item.id } })),
    ...projects.flatMap((item): MoveOption[] => {
      const parent = item.areaId && names.get(item.areaId);
      const path = parent ? `${parent} / ${item.title}` : item.title;
      return [
        { label: `${path} / ${t("Ungrouped")}`, destination: { kind: "project", id: item.id, headingId: null } },
        ...(headingsByProject.get(item.id) ?? []).map((heading): MoveOption => ({
          label: `${path} / ${heading.title}`,
          destination: { kind: "project", id: item.id, headingId: heading.id },
        })),
      ];
    }),
  ];
}

const recentDestinationKey = "pacery.recentDestinations";

function recentDestinationKeys(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(recentDestinationKey) ?? "[]");
    return Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function rememberDestination(destination: Destination) {
  const key = destinationKey(destination);
  try {
    localStorage.setItem(recentDestinationKey, JSON.stringify([key, ...recentDestinationKeys().filter((item) => item !== key)].slice(0, 5)));
  } catch {
    // The choice is still usable if recents cannot be stored.
  }
}

function destinationType(destination: Destination) {
  switch (destination.kind) {
    case "inbox": return t("Inbox");
    case "standalone": return t("Standalone tasks");
    case "area": return t("Area");
    case "project": return destination.headingId ? t("Heading") : t("Project");
  }
}

function destinationName(option: MoveOption) {
  const parts = option.label.split(" / ");
  if (option.destination.kind === "project" && !option.destination.headingId) parts.pop();
  return parts.pop() ?? option.label;
}

export function DestinationPicker({ id, options, selected, disabled, onChoose, onCancel }: {
  id: string; options: MoveOption[]; selected?: string; disabled?: boolean;
  onChoose: (option: MoveOption) => void; onCancel?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState<string | null>(selected ?? null);
  const [recent] = useState(recentDestinationKeys);
  const input = useRef<HTMLInputElement>(null);
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean);
  const matches = options.filter((option) => terms.every((term) => normalize(option.label).includes(term)));
  const recentOptions = terms.length ? [] : recent.flatMap((key) => options.find((option) => destinationKey(option.destination) === key) ?? []);
  const groups = [
    ...(recentOptions.length ? [{ label: t("Recent destinations"), items: recentOptions }] : []),
    ...[t("Inbox"), t("Standalone tasks"), t("Area"), t("Project"), t("Heading")].map((label) => ({
      label, items: matches.filter((item) => destinationType(item.destination) === label && !recentOptions.includes(item)),
    })).filter(({ items }) => items.length > 0),
  ];
  const ordered = groups.flatMap(({ items }) => items);
  const activeIndex = Math.max(0, ordered.findIndex((item) => destinationKey(item.destination) === activeKey));
  const active = ordered[activeIndex];
  const optionId = (item: MoveOption) => `${id}-${destinationKey(item.destination)}`;

  useEffect(() => { input.current?.focus(); }, []);

  return <div className="destination-picker">
    <label htmlFor={id}>{t("Find destination")}</label>
    <input id={id} ref={input} value={query} readOnly={disabled} autoComplete="off"
      role="combobox" aria-autocomplete="list" aria-expanded={true} aria-controls={`${id}-results`}
      aria-activedescendant={active ? optionId(active) : undefined}
      onChange={(event) => { setQuery(event.target.value); setActiveKey(null); }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.metaKey || event.ctrlKey || disabled) return;
        if (event.key === "Escape" && onCancel) {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        } else if (event.key === "Enter") {
          event.preventDefault();
          if (active) onChoose(active);
        } else if (ordered.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          const index = Math.max(0, Math.min(ordered.length - 1, activeIndex + (event.key === "ArrowDown" ? 1 : -1)));
          const next = ordered[index];
          setActiveKey(destinationKey(next.destination));
          document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
        }
      }} />
    <div id={`${id}-results`} className="destination-results" role="listbox" aria-label={t("Destination")}>
      {groups.map(({ label, items }) => <div key={label} role="group" aria-label={label}>
        <p aria-hidden="true">{label}</p>
        {items.map((option) => <button id={optionId(option)} key={destinationKey(option.destination)}
          type="button" role="option" tabIndex={-1} aria-selected={active === option} disabled={disabled}
          onClick={() => onChoose(option)}>
          <strong>{destinationName(option)}</strong>
          <small>{destinationType(option.destination)} · {option.label}</small>
        </button>)}
      </div>)}
    </div>
    {!ordered.length && <p role="status">{t("No matching destinations.")}</p>}
  </div>;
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
  const confirm = useRef<HTMLButtonElement>(null);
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
      rememberDestination(option.destination);
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t move the tasks. Try again."));
      requestAnimationFrame(() => document.getElementById("move-destination-query")?.focus());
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
      <h2 id="move-dialog-title">{format("Move {items}", { items: count === 1 ? t("task") : format("{count} tasks", { count }) })}</h2>
      {options.length ? <DestinationPicker id="move-destination-query" options={options} disabled={saving}
        selected={selected} onChoose={(option) => {
          setSelected(destinationKey(option.destination));
          setError("");
          requestAnimationFrame(() => confirm.current?.focus());
        }} /> : <p>{t("No other destinations are available.")}</p>}
      <form className="area-name-form" onSubmit={(event) => void submit(event)}>
        {selected && <p className="destination-summary">{format("Move {count} to {name}", {
          count, name: options.find((option) => destinationKey(option.destination) === selected)?.label ?? t("(unavailable)"),
        })}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="edit-actions">
          <button className="secondary" type="button" disabled={saving} onClick={onClose}>{t("Cancel")}</button>
          {options.length > 0 && <button ref={confirm} type="submit" disabled={!selected || saving}>
            {saving ? t("Moving…") : t("Move")}
          </button>}
        </div>
      </form>
    </dialog>
  );
}

export type Placement = { taskId: string; side: "before" | "after" };
export const todayOrderDestination = "today-order";

type DropTarget = {
  element: HTMLElement;
  key: string;
  placement: Placement | null;
  title: string | undefined;
  reason: string | null;
};

export type DragPreview<T> = { x: number; y: number; count: number; source: T; target: DropTarget | null };
type DragTask = { id: string };

type Gesture<T> = {
  id: number;
  x: number;
  y: number;
  sources: T[];
  ids: Set<string>;
  destinations: Set<string>;
  blockedReason: string | null;
  active: boolean;
};

function hitTest(under: Element | null, y: number, current: Gesture<DragTask>, targetKind: "move" | "date"): DropTarget | null {
  if (targetKind === "date") {
    const element = under?.closest<HTMLElement>("[data-upcoming-day]");
    const key = element?.dataset.upcomingDay;
    if (!element || !key) return null;
    return {
      element, key, placement: null, title: undefined,
      reason: current.blockedReason ?? (current.destinations.has(key) ? t("Already on this date") : null),
    };
  }
  const element = under?.closest<HTMLElement>("[data-move-target]");
  const key = element?.dataset.moveTarget;
  if (!element || !key) return null;
  const taskId = element.dataset.moveRow;
  if (!taskId) return {
    element, key, placement: null, title: undefined,
    reason: current.destinations.size === 1 && current.destinations.has(key) ? t("Already in this destination") : null,
  };
  const bounds = element.getBoundingClientRect();
  const side = y < bounds.top + bounds.height / 2 ? "before" : "after";
  return {
    element, key, placement: { taskId, side }, title: element.dataset.moveTitle,
    reason: current.ids.has(taskId) ? t("This task is part of the drag") : null,
  };
}

function scrollAtEdge(under: Element | null, y: number) {
  const pane = under?.closest<HTMLElement>(".page, .sidebar");
  if (!pane) return;
  const { top, bottom } = pane.getBoundingClientRect();
  const edge = Math.min(48, (bottom - top) / 2);
  const distance = y < top + edge ? y - top - edge : Math.max(0, y - bottom + edge);
  if (distance) pane.scrollTop += Math.sign(distance) * Math.ceil(Math.abs(distance) / 4);
}

export function PointerDropPreview<T>({ preview, reason, children }: {
  preview: DragPreview<T>; reason: string | null; children: ReactNode;
}) {
  const { x, y, target } = preview;
  useEffect(() => {
    if (!target || reason) return;
    target.element.dataset.dropActive = target.placement?.side ?? "destination";
    return () => { delete target.element.dataset.dropActive; };
  }, [target, reason]);

  return <div className="task-drag-preview" data-invalid={Boolean(reason)} aria-hidden="true"
    style={{ left: Math.max(8, Math.min(x + 14, window.innerWidth - 272)),
      top: y > window.innerHeight - 140 ? Math.max(8, y - 12) : Math.max(8, y + 14),
      transform: y > window.innerHeight - 140 ? "translateY(-100%)" : undefined }}>
    {children}
    {reason && <span>{reason}</span>}
  </div>;
}

export function TaskDragPreview({ preview, options }: { preview: DragPreview<DragTask>; options: MoveOption[] }) {
  const { count, target } = preview;
  const option = target && options.find(({ destination }) => destinationKey(destination) === target.key);
  const label = target?.key === todayOrderDestination ? t("Today") : option?.label;
  const reason = target?.reason ?? (label ? null : t("Drop on a task or destination"));

  return <PointerDropPreview preview={preview} reason={reason}>
    <strong>{count === 1 ? t("1 task") : format("{count} tasks", { count })}</strong>
    {label && <span>{label}</span>}
    {!reason && target?.placement && <span>
      {target.placement.side === "before" ? t("Before") : t("After")} {target.title}
    </span>}
  </PointerDropPreview>;
}

export function useTaskDrag<T extends DragTask>(
  onDrop: (sources: T[], target: string, placement: Placement | null) => void, targetKind: "move" | "date" = "move",
  validate?: (sources: T[], key: string, placement: Placement | null) => string | null,
) {
  const gesture = useRef<Gesture<T> | null>(null);
  const canceledPointer = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const [preview, setPreview] = useState<DragPreview<T> | null>(null);
  const drop = useEffectEvent(onDrop);
  const validateDrop = useEffectEvent((current: Gesture<T>, target: DropTarget) => {
    if (!target.reason) target.reason = validate?.(current.sources, target.key, target.placement) ?? null;
  });

  useEffect(() => {
    let frame = 0;
    function clear() {
      cancelAnimationFrame(frame);
      gesture.current = null;
      setPreview(null);
    }

    function updatePreview() {
      const current = gesture.current;
      if (!current?.active) return;
      const { x, y } = current;
      const under = document.elementFromPoint(x, y);
      scrollAtEdge(under, y);
      const target = hitTest(document.elementFromPoint(x, y), y, current, targetKind);
      if (target) validateDrop(current, target);
      setPreview((previous) => {
        if (previous?.x === x && previous.y === y && previous.target?.element === target?.element
            && previous.target?.key === target?.key && previous.target?.title === target?.title
            && previous.target?.placement?.side === target?.placement?.side
            && previous.target?.reason === target?.reason) return previous;
        return { x, y, target, count: current.sources.length, source: current.sources[0] };
      });
      frame = requestAnimationFrame(updatePreview);
    }

    function move(event: PointerEvent) {
      const current = gesture.current;
      if (!current || event.pointerId !== current.id) return;
      if (event.buttons === 0) {
        clear();
        return;
      }
      if (!current.active && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 7) return;
      current.x = event.clientX;
      current.y = event.clientY;
      if (!current.active) {
        current.active = true;
        updatePreview();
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
      const target = hitTest(document.elementFromPoint(event.clientX, event.clientY), event.clientY, current, targetKind);
      if (target) validateDrop(current, target);
      if (target && !target.reason) drop(current.sources, target.key, target.placement);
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
      cancelAnimationFrame(frame);
      gesture.current = null;
    };
  }, [targetKind]);

  function start(event: ReactPointerEvent, sources: T[], destinations: Set<string>, blockedReason: string | null = null) {
    if (!sources.length || gesture.current || event.button !== 0 || !event.isPrimary || event.pointerType === "touch"
        || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    canceledPointer.current = null;
    gesture.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, sources, destinations,
      ids: new Set(sources.map(({ id }) => id)), active: false, blockedReason,
    };
  }

  return { dragging: preview !== null, preview, start, suppressClick };
}
