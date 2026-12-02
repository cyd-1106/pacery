import { format, localizeMessage, t } from "../../shared/i18n/locale";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Area } from "../../AreaNameDialog";
import type { Heading } from "../../HeadingDeleteDialog";
import type { Project } from "../../ProjectDialog";
import { formatDay } from "../scheduling/calendar";
import { DateActions, ScheduleDialog } from "../scheduling/ScheduleDialog";
import type { DateField, Schedule } from "../scheduling/ScheduleDialog";
import type { Tag } from "../tags/catalog";
import { DestinationPicker, destinationKey, moveChoices, rememberDestination } from "../../TaskMove";
import type { MoveOption } from "../../TaskMove";
import { useLocalCalendar } from "../scheduling/useLocalCalendar";
import { useQuickEntryShortcut } from "./QuickEntryShortcut";

type Options = { areas: Area[]; projects: Project[]; headings: Heading[]; tags: Tag[] };
const noDates: Schedule = { startDate: null, deadline: null, tonightDate: null };
const inbox: MoveOption = { label: t("Inbox"), destination: { kind: "inbox" } };

export default function QuickEntry() {
  const { day: today } = useLocalCalendar();
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [destination, setDestination] = useState(inbox);
  const [pickingDestination, setPickingDestination] = useState(false);
  const destinationTrigger = useRef<HTMLButtonElement>(null);
  const optionsTrigger = useRef<HTMLButtonElement>(null);
  const [dates, setDates] = useState(noDates);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [options, setOptions] = useState<Options | null>(null);
  const [optionError, setOptionError] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [schedule, setSchedule] = useState<DateField | null>(null);
  const [shortcutStatus] = useQuickEntryShortcut();
  const [shortcutError, setShortcutError] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const captureRequest = useRef<{ id: string; signature: string } | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const notesInput = useRef<HTMLTextAreaElement>(null);
  const dateTrigger = useRef<HTMLButtonElement | null>(null);
  const composing = useRef(false);
  const compositionEnded = useRef(-Infinity);
  const reads = useRef(0);
  const destinationKeyValue = destinationKey(destination.destination);
  const choices = options ? moveChoices(options.areas, options.projects, options.headings) : [inbox];
  const chosenDestination = choices.find(({ destination }) => destinationKey(destination) === destinationKeyValue);
  const destinationMissing = !!options && !chosenDestination;
  const review = [
    chosenDestination?.label ?? destination.label,
    dates.startDate && format("Start {date}", { date: formatDay(dates.startDate) }),
    dates.deadline && format("Due {date}", { date: formatDay(dates.deadline) }),
    dates.tonightDate === today && t("Tonight"),
    tagIds.length > 0 && format("{count} tags", { count: tagIds.length }),
  ].filter(Boolean).join(" · ");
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
    setPickingDestination(false);
    setDates(noDates);
    setTagIds([]);
    setSchedule(null);
    setShortcutError(false);
    setError("");
    captureRequest.current = null;
    composing.current = false;
    compositionEnded.current = -Infinity;
  }

  async function finish(save: boolean) {
    if (pending.current || composing.current || performance.now() - compositionEnded.current < 35
      || (save && (!title.trim() || destinationMissing))) return;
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
        rememberDestination(destination.destination);
      }
      await invoke("finish_quick_entry");
      clear();
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Quick Entry couldn’t finish."));
      void loadOptions();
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
      if (pickingDestination) closePicker();
      else if (optionsOpen) {
        setOptionsOpen(false);
        optionsTrigger.current?.focus();
      } else void finish(false);
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void finish(true);
    }
  }

  function closePicker() {
    setPickingDestination(false);
    destinationTrigger.current?.focus();
  }

  return <main className="quick-entry" aria-label={t("Quick Entry")} onKeyDown={keys}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; compositionEnded.current = performance.now(); }}>
    <form className="entry-form" onSubmit={(event) => {
      event.preventDefault();
      void finish(true);
    }}>
      <div className="entry-fields">
      <label className="entry-title-label" htmlFor="entry-title">{t("New task")}</label>
      <input id="entry-title" ref={titleInput} autoFocus required autoComplete="off" value={title} readOnly={busy}
        placeholder={t("What needs doing?")} onChange={(event) => setTitle(event.target.value)} />
      <div className="entry-actions">
        <button className="secondary" type="button" disabled={busy} aria-expanded={notesOpen} aria-controls="entry-notes-area"
          onClick={() => {
            setNotesOpen(!notesOpen);
            if (!notesOpen) requestAnimationFrame(() => notesInput.current?.focus());
          }}>{t("Notes")}</button>
        <button className="secondary" type="button" disabled={busy} ref={optionsTrigger}
          aria-expanded={optionsOpen} aria-controls="entry-options" onClick={() => {
            setOptionsOpen(!optionsOpen);
            if (!optionsOpen) void loadOptions();
            else setPickingDestination(false);
          }}>{t("Options")}</button>
      </div>
      <div id="entry-notes-area" hidden={!notesOpen}>
        <label htmlFor="entry-notes">{t("Notes")}</label>
        <textarea id="entry-notes" ref={notesInput} rows={3} readOnly={busy} value={notes}
          onChange={(event) => setNotes(event.target.value)} />
      </div>
      <fieldset id="entry-options" className="tag-fields entry-options" hidden={!optionsOpen} disabled={busy}>
        <legend>{t("Capture options")}</legend>
        <button ref={destinationTrigger} className="secondary" type="button" disabled={busy}
          aria-expanded={pickingDestination} onClick={() => setPickingDestination((open) => !open)}>{t("Change destination…")}</button>
        {pickingDestination && <DestinationPicker id="entry-destination-query" options={choices}
          selected={destinationKeyValue} disabled={busy} onCancel={closePicker} onChoose={(option) => {
            setDestination(option);
            setError("");
            closePicker();
          }} />}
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
      {shortcutStatus && !shortcutStatus.registered && <div className="shortcut-conflict">
        <p role="status">{format("“{keys}” is unavailable.", { keys: shortcutStatus.accelerator })}</p>
        <button className="secondary" type="button" disabled={busy} onClick={() => {
          setShortcutError(false);
          void invoke("open_quick_entry_shortcut_settings").catch(() => setShortcutError(true));
        }}>{t("Change Quick Entry Shortcut…")}</button>
        {shortcutError && <p className="error" role="alert">{t("Couldn’t open the shortcut settings.")}</p>}
      </div>}
      {error && <p className="error" role="alert">{error} {t("Your draft is still here.")}</p>}
      {destinationMissing && <div className="capture-destination-error">
        <p className="error" role="alert">{t("This capture destination is unavailable.")}</p>
        <button className="secondary" type="button" onClick={() => { setDestination(inbox); setError(""); }}>
          {t("Use Inbox")}
        </button>
      </div>}
      </div>
      <div className="entry-footer">
      <p className="destination-summary" id="entry-save-to" title={review}>{format("Save to {name}", { name: review })}</p>
      <div className="edit-actions entry-submit">
        <button className="secondary" type="button" disabled={busy} onClick={() => void finish(false)}>{t("Cancel")}</button>
        <button type="submit" disabled={busy || !title.trim() || destinationMissing} aria-describedby="entry-save-to" aria-keyshortcuts="Meta+Enter Control+Enter">
          {busy ? t("Working…") : error ? t("Try again") : t("Add task")}
        </button>
      </div>
      </div>
    </form>
    {schedule && <ScheduleDialog target={{ kind: "task", id: "", title: title.trim() || t("New task"), dates }}
      field={schedule} today={today} onSave={async (_, next) => { setDates(next); return { status: "saved" }; }}
      onClose={() => {
        setSchedule(null);
        requestAnimationFrame(() => dateTrigger.current?.focus());
      }} />}
  </main>;
}
