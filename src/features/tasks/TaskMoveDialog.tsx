import { format, localizeMessage, t } from "../../shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { destinationKey, recentDestinationKeys, rememberDestination } from "./taskDestinations";
import type { Destination, MoveOption } from "./taskDestinations";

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
