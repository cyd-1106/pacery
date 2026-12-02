import { format, t } from "./shared/i18n/locale";
import { useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ChecklistItem } from "./Checklist";

export type TaskContentSection = "notes" | "checklist";

export function noteLinks(notes: string) {
  const links = notes.match(/https?:\/\/[^\s<>"“”。，、；！？]+/gi) ?? [];
  return Array.from(new Set(links.map((link) => link.replace(/[),.;!?]+$/, ""))));
}

export function checklistProgress(checklist: ChecklistItem[]) {
  return format("Checklist {done}/{total}", {
    done: checklist.filter((item) => item.done).length,
    total: checklist.length,
  });
}

export function TaskReadPreview({ title, notes, checklist, section, onClose }: {
  title: string; notes: string; checklist: ChecklistItem[]; section?: TaskContentSection; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [linkError, setLinkError] = useState(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    (element.querySelector<HTMLElement>(section ? `#read-${section}` : "#read-task-title")
      ?? element.querySelector<HTMLElement>("#read-task-title"))?.focus();
  }, [section]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog className="task-read-dialog" ref={dialog} aria-labelledby="read-task-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <h2 id="read-task-title" tabIndex={-1}>{title}</h2>
    {notes.trim() && <section aria-labelledby="read-notes">
      <h3 id="read-notes" tabIndex={-1}>{t("Notes")}</h3>
      <p className="task-read-notes">{notes}</p>
      {noteLinks(notes).map((link) => <button className="note-link" key={link} type="button" onClick={() => {
        setLinkError(false);
        void openUrl(link).catch(() => setLinkError(true));
      }}>{format("Open {link}", { link })}</button>)}
      {linkError && <p className="error" role="alert">{t("The link couldn’t be opened.")}</p>}
    </section>}
    {checklist.length > 0 && <section aria-labelledby="read-checklist">
      <h3 id="read-checklist" tabIndex={-1}>{checklistProgress(checklist)}</h3>
      <ul>{checklist.map((item) => <li key={item.id}>
        <span className="sr-only">{item.done ? t("Completed") : t("Pending")} </span>
        <span aria-hidden="true">{item.done ? "✓" : "○"} </span>{item.text}
      </li>)}</ul>
    </section>}
    <button className="secondary" type="button" onClick={close}>{t("Close")}</button>
  </dialog>;
}
