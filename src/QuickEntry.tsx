import { format, localizeMessage, t } from "./locale";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Area } from "./AreaNameDialog";
import type { Heading } from "./HeadingDeleteDialog";
import type { Project } from "./ProjectDialog";
import { DateActions, ScheduleDialog } from "./ScheduleDialog";
import type { DateField, Schedule } from "./ScheduleDialog";
import type { Tag } from "./Tags";
import { destinationKey, moveChoices } from "./TaskMove";
import type { MoveOption } from "./TaskMove";
import { useLocalCalendar } from "./useLocalCalendar";

type Options = { areas: Area[]; projects: Project[]; headings: Heading[]; tags: Tag[] };
type ShortcutStatus = { accelerator: string; registered: boolean };
const noDates: Schedule = { startDate: null, deadline: null, tonightDate: null };
const inbox: MoveOption = { label: t("Inbox"), destination: { kind: "inbox" } };
const defaultShortcut = "Control+Shift+Space";

function ShortcutDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [status, setStatus] = useState<ShortcutStatus | null>(null);
  const [shortcut, setShortcut] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    let active = true;
    void invoke<ShortcutStatus>("quick_entry_shortcut").then((result) => {
      if (active) {
        setStatus(result);
        setShortcut(result.accelerator);
      }
    }).catch(() => {
      if (active) setError(t("Couldn’t read the shortcut settings."));
    });
    return () => { active = false; };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !shortcut.trim()) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await invoke("change_quick_entry_shortcut", { accelerator: shortcut });
      onClose();
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t change the shortcut."));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="quick-entry-shortcut-title" onCancel={(event) => {
    event.preventDefault();
    if (!pending.current) onClose();
  }}>
    <h2 id="quick-entry-shortcut-title">{t("Quick Entry Shortcut")}</h2>
    {status && !status.registered && <p role="status">{format("“{keys}” is unavailable. Open Quick Entry from the File menu or choose a different shortcut.", { keys: status.accelerator })}</p>}
    <form className="area-name-form" onSubmit={(event) => void save(event)}>
      <label htmlFor="entry-accelerator">{t("Global shortcut")}</label>
      <input id="entry-accelerator" value={shortcut} autoFocus autoComplete="off" spellCheck={false} disabled={busy}
        placeholder={defaultShortcut} aria-describedby="shortcut-format" onChange={(event) => setShortcut(event.target.value)} />
      <small id="shortcut-format">{t("Use + between keys, as in Control+Shift+Space. Use a letter, number, Space, or F1–F12 as the final key.")}</small>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="edit-actions">
        <button className="secondary" type="button" disabled={busy} onClick={() => setShortcut(defaultShortcut)}>{t("Use default")}</button>
        <button className="secondary" type="button" disabled={busy} onClick={onClose}>{t("Cancel")}</button>
        <button type="submit" disabled={busy || !shortcut.trim()}>{t("Save shortcut")}</button>
      </div>
    </form>
  </dialog>;
}

export default function QuickEntry() {
  const { day: today } = useLocalCalendar();
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [destination, setDestination] = useState(inbox);
  const [destinationQuery, setDestinationQuery] = useState("");
  const [dates, setDates] = useState(noDates);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [options, setOptions] = useState<Options | null>(null);
  const [optionError, setOptionError] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [schedule, setSchedule] = useState<DateField | null>(null);
  const [shortcutOpen, setShortcutOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const captureRequest = useRef<{ id: string; signature: string } | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const notesInput = useRef<HTMLTextAreaElement>(null);
  const shortcutTrigger = useRef<HTMLButtonElement>(null);
  const dateTrigger = useRef<HTMLButtonElement | null>(null);
  const composing = useRef(false);
  const compositionEnded = useRef(-Infinity);
  const reads = useRef(0);
  const destinationKeyValue = destinationKey(destination.destination);
  const choices = optionsOpen && options ? moveChoices(options.areas, options.projects, options.headings) : [inbox];
  const needle = destinationQuery.trim().normalize("NFKC").toLowerCase();
  const filtered = choices.filter(({ label, destination }) => destinationKey(destination) === destinationKeyValue
    || label.normalize("NFKC").toLowerCase().includes(needle));
  const availableTags = new Set(options?.tags.map(({ id }) => id));
  const missingTags = options ? tagIds.filter((id) => !availableTags.has(id)) : [];

  async function loadOptions() {
    const read = ++reads.current;
    setOptionError(false);
    try {
      const data = await invoke<Options>("quick_entry_options");
      if (read === reads.current) setOptions(data);
    } catch {
      if (read === reads.current) setOptionError(true);
    }
  }

  function clear() {
    setTitle("");
    setNotes("");
    setNotesOpen(false);
    setOptionsOpen(false);
    setDestination(inbox);
    setDestinationQuery("");
    setDates(noDates);
    setTagIds([]);
    setShortcutOpen(false);
    setSchedule(null);
    setError("");
    captureRequest.current = null;
    composing.current = false;
    compositionEnded.current = -Infinity;
  }

  async function finish(save: boolean) {
    if (pending.current || composing.current || performance.now() - compositionEnded.current < 35
      || (save && !title.trim())) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (save) {
        const fields = { title: title.trim(), notes, destination: destination.destination, dates, tagIds };
        const signature = JSON.stringify(fields);
        if (captureRequest.current?.signature !== signature) {
          captureRequest.current = { id: crypto.randomUUID(), signature };
        }
        await invoke("save_quick_entry", { draft: { requestId: captureRequest.current.id, ...fields } });
      }
      await invoke("finish_quick_entry");
      clear();
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Quick Entry couldn’t finish."));
      if (optionsOpen) void loadOptions();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const cancelFromMenu = useEffectEvent(() => { void finish(false); });
  const shown = useEffectEvent(() => {
    titleInput.current?.focus();
    void loadOptions();
  });
  useEffect(() => {
    titleInput.current?.focus();
    let active = true;
    const connected = Promise.all([
      listen<"undo" | "redo">("task-history-menu", ({ payload }) => {
        if (active && !composing.current && performance.now() - compositionEnded.current >= 35
          && document.activeElement?.matches("input, textarea")) document.execCommand(payload);
      }),
      listen("quick-entry-shown", () => { if (active) shown(); }),
      listen("quick-entry-cancel", () => { if (active) cancelFromMenu(); }),
    ]).catch((reason) => {
      console.error(t("Couldn’t connect the Quick Entry window events."), reason);
      return [];
    });
    return () => {
      active = false;
      void connected.then((listeners) => listeners.forEach((unlisten) => unlisten()));
    };
  }, []);

  function keys(event: KeyboardEvent) {
    if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current
      || performance.now() - compositionEnded.current < 35) {
      if (event.key === "Enter" || event.key === "Escape") {
        compositionEnded.current = performance.now();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      void finish(false);
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void finish(true);
    }
  }

  return <main className="quick-entry" aria-label={t("Quick Entry")} onKeyDown={keys}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; compositionEnded.current = performance.now(); }}>
    <form className="entry-form" onSubmit={(event) => {
      event.preventDefault();
      void finish(true);
    }}>
      <label className="entry-title-label" htmlFor="entry-title">{t("New task")}</label>
      <input id="entry-title" ref={titleInput} autoFocus required autoComplete="off" value={title} readOnly={busy}
        placeholder={t("What needs doing?")} onChange={(event) => setTitle(event.target.value)} />
      <div className="entry-actions">
        <button className="secondary" type="button" disabled={busy} aria-expanded={notesOpen} aria-controls="entry-notes-area"
          onClick={() => {
            setNotesOpen(!notesOpen);
            if (!notesOpen) requestAnimationFrame(() => notesInput.current?.focus());
          }}>{t("Notes")}</button>
        <button className="secondary" type="button" disabled={busy} aria-expanded={optionsOpen} aria-controls="entry-options"
          onClick={() => {
            setOptionsOpen(!optionsOpen);
            if (!optionsOpen) void loadOptions();
          }}>{destination.destination.kind === "inbox" ? t("Options") : destination.label}</button>
        <button className="secondary entry-shortcut" type="button" ref={shortcutTrigger}
          disabled={busy} onClick={() => setShortcutOpen(true)}>{t("Shortcut…")}</button>
      </div>
      <div id="entry-notes-area" hidden={!notesOpen}>
        <label htmlFor="entry-notes">{t("Notes")}</label>
        <textarea id="entry-notes" ref={notesInput} rows={3} readOnly={busy} value={notes}
          onChange={(event) => setNotes(event.target.value)} />
      </div>
      <fieldset id="entry-options" className="tag-fields entry-options" hidden={!optionsOpen} disabled={busy}>
        <legend>{t("Capture options")}</legend>
        <label>{t("Find destination")}
          <input autoComplete="off" value={destinationQuery} onChange={(event) => setDestinationQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                document.getElementById("entry-destination")?.focus();
              }
            }} />
        </label>
        <label>{t("Destination")}
          <select id="entry-destination" value={destinationKeyValue} onChange={(event) => {
            const choice = filtered.find(({ destination }) => destinationKey(destination) === event.target.value);
            if (choice) setDestination(choice);
          }}>
            {!filtered.some(({ destination }) => destinationKey(destination) === destinationKeyValue)
              && <option value={destinationKeyValue}>{destination.label} {t("(unavailable)")}</option>}
            {filtered.map((option) => <option key={destinationKey(option.destination)} value={destinationKey(option.destination)}>{option.label}</option>)}
          </select>
        </label>
        {optionError && <p className="error" role="alert">{t("Destinations and tags couldn’t load.")} <button type="button"
          className="secondary" onClick={() => void loadOptions()}>{t("Try again")}</button></p>}
        <DateActions dates={dates} disabled={busy} onOpen={(field, trigger) => {
          dateTrigger.current = trigger;
          setSchedule(field);
        }} />
        {(!!options?.tags.length || !!missingTags.length) && <fieldset className="tag-fields">
          <legend>{t("Tags")}</legend>
          <ul className="tag-options">
            {options?.tags.map(({ id, name }) => <li key={id}><label>
              <input type="checkbox" checked={tagIds.includes(id)} onChange={(event) => {
                const checked = event.target.checked;
                setTagIds((current) => checked ? [...current, id] : current.filter((tag) => tag !== id));
              }} />{name}
            </label></li>)}
            {!!missingTags.length && <li><button type="button" className="secondary"
              onClick={() => setTagIds((current) => current.filter((id) => availableTags.has(id)))}>{format("Clear unavailable tags ({count})", { count: missingTags.length })}</button></li>}
          </ul>
        </fieldset>}
      </fieldset>
      {error && <p className="error" role="alert">{error} {t("Your draft is still here.")}</p>}
      <div className="edit-actions entry-submit">
        <button className="secondary" type="button" disabled={busy} onClick={() => void finish(false)}>{t("Cancel")}</button>
        <button type="submit" disabled={busy || !title.trim()} aria-keyshortcuts="Meta+Enter Control+Enter">
          {busy ? t("Working…") : error ? t("Try again") : t("Add task")}
        </button>
      </div>
    </form>
    {schedule && <ScheduleDialog target={{ kind: "task", id: "", title: title.trim() || t("New task"), dates }}
      field={schedule} today={today} onSave={async (_, next) => { setDates(next); return { status: "saved" }; }}
      onClose={() => {
        setSchedule(null);
        requestAnimationFrame(() => dateTrigger.current?.focus());
      }} />}
    {shortcutOpen && <ShortcutDialog onClose={() => {
      setShortcutOpen(false);
      requestAnimationFrame(() => shortcutTrigger.current?.focus());
    }} />}
  </main>;
}
