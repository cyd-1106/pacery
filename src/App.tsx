import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Checklist } from "./Checklist";
import type { ChecklistHistory, ChecklistItem } from "./Checklist";
import "./App.css";

type Task = {
  id: string;
  title: string;
  notes: string;
  status: "pending" | "completed" | "canceled";
  endedAt: string | null;
  trashedAt: string | null;
  checklist: ChecklistItem[];
};
type LoadStatus = "loading" | "ready" | "error";
type ArchiveView = "logbook" | "trash";
type View = "inbox" | ArchiveView;
type TaskAction = "complete" | "cancel" | "restore" | "trash" | "restoreFromTrash";
type HistoryFilter = "completed" | "canceled" | "all";
type PurgeTarget = { id: string; trashedAt: string };
const viewTitle = { inbox: "Inbox", logbook: "Logbook", trash: "Trash" };

function noteLinks(notes: string) {
  const links = notes.match(/https?:\/\/[^\s<>"“”。，、；！？]+/gi) ?? [];
  return Array.from(new Set(links.map((link) => link.replace(/[),.;!?]+$/, ""))));
}

function historyByDay(tasks: Task[], filter: HistoryFilter) {
  const days = new Map<string, Task[]>();
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
  for (const task of tasks) {
    if (!task.endedAt || (filter !== "all" && task.status !== filter)) continue;
    const day = format.format(new Date(task.endedAt));
    const group = days.get(day);
    if (group) group.push(task);
    else days.set(day, [task]);
  }
  return days;
}

function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [view, setView] = useState<View>("inbox");
  const [history, setHistory] = useState<Task[]>([]);
  const [historyStatus, setHistoryStatus] = useState<LoadStatus>("loading");
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("completed");
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleError, setLifecycleError] = useState("");
  const [purgeTargets, setPurgeTargets] = useState<PurgeTarget[] | null>(null);
  const [purgeError, setPurgeError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [editDraft, setEditDraft] = useState<Task | null>(null);
  const [editError, setEditError] = useState("");
  const [editingBusy, setEditingBusy] = useState(false);
  const [checklistBusy, setChecklistBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const purgeDialog = useRef<HTMLDialogElement>(null);
  const purgeTrigger = useRef<HTMLButtonElement>(null);
  const pendingCapture = useRef<{ id: string; title: string } | null>(null);
  const savingNow = useRef(false);
  const editingNow = useRef(false);
  const checklistNow = useRef(false);
  const checklistHistory = useRef(new Map<string, ChecklistHistory>());
  const lifecycleNow = useRef(false);
  const historyRead = useRef(0);
  const composing = useRef(false);
  const compositionEndAt = useRef(-Infinity);

  useEffect(() => {
    let active = true;
    invoke<Task[]>("list_inbox")
      .then((result) => {
        if (active) {
          setTasks(result);
          setStatus("ready");
        }
      })
      .catch(() => {
        if (active) setStatus("error");
      });
    return () => {
      active = false;
    };
  }, [loadAttempt]);

  useEffect(() => {
    if (status === "ready" && view === "inbox") input.current?.focus();
  }, [status, view]);

  useEffect(() => {
    const dialog = purgeDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [purgeTargets]);

  useEffect(() => {
    if (view !== "inbox" || status !== "ready") return;

    function focusCapture(event: globalThis.KeyboardEvent) {
      if (
        event.key.toLowerCase() === "n" &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !event.isComposing
      ) {
        event.preventDefault();
        input.current?.focus();
      }
    }

    window.addEventListener("keydown", focusCapture);
    return () => window.removeEventListener("keydown", focusCapture);
  }, [status, view]);

  function guardComposition(event: KeyboardEvent) {
    if (
      (event.key === "Enter" || event.key === "Escape") &&
      (composing.current ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        performance.now() - compositionEndAt.current < 35)
    ) {
      // Native composition owns this Enter. A same-frame form submit is guarded below.
      compositionEndAt.current = performance.now();
      event.stopPropagation();
      return true;
    }
    return false;
  }

  function compositionEnded() {
    composing.current = false;
    compositionEndAt.current = performance.now();
  }

  function closeEditor(id: string) {
    setEditDraft(null);
    setEditError("");
    requestAnimationFrame(() => document.getElementById(`edit-${id}`)?.focus());
  }

  async function saveEdit(next?: Task, restoreFocus = true) {
    if (!editDraft || editingNow.current || checklistNow.current || composing.current || performance.now() - compositionEndAt.current < 35) {
      return false;
    }
    const title = editDraft.title.trim();
    if (!title) {
      setEditError("Enter a task title.");
      document.getElementById("edit-title")?.focus();
      return false;
    }

    const original = tasks.find(({ id }) => id === editDraft.id);
    editingNow.current = true;
    setEditingBusy(true);
    setEditError("");
    try {
      if (original?.title !== title || original?.notes !== editDraft.notes) {
        const updated = await invoke<Task>("edit_task", { ...editDraft, title });
        setTasks((current) => current.map((task) => updated.id === task.id ? updated : task));
        setAnnouncement("Task updated.");
      }
      if (next) setEditDraft(next);
      else if (restoreFocus) closeEditor(editDraft.id);
      else setEditDraft(null);
      return true;
    } catch {
      setEditError("Changes couldn’t be saved. Your draft is still here.");
      return false;
    } finally {
      editingNow.current = false;
      setEditingBusy(false);
    }
  }

  async function saveChecklist(id: string, expected: ChecklistItem[], items: ChecklistItem[]) {
    if (editingNow.current || checklistNow.current || lifecycleNow.current) {
      throw new Error("A task write is in progress");
    }
    checklistNow.current = true;
    setChecklistBusy(true);
    try {
      const updated = await invoke<Task>("save_task_checklist", { id, expected, items });
      setTasks((current) => current.map((task) => task.id === id ? updated : task));
      setEditDraft((current) => current?.id === id ? { ...current, checklist: updated.checklist } : current);
    } finally {
      checklistNow.current = false;
      setChecklistBusy(false);
    }
  }

  async function loadArchive(target: ArchiveView) {
    const read = ++historyRead.current;
    setHistoryStatus("loading");
    try {
      const result = await invoke<Task[]>(target === "logbook" ? "list_task_history" : "list_trash");
      if (historyRead.current === read) {
        setHistory(result);
        setHistoryStatus("ready");
      }
    } catch {
      if (historyRead.current === read) setHistoryStatus("error");
    }
  }

  async function navigate(event: MouseEvent<HTMLAnchorElement>, next: View) {
    event.preventDefault();
    if (view === next || lifecycleNow.current || editingNow.current || checklistNow.current || savingNow.current) return;
    if (editDraft && !await saveEdit(undefined, false)) return;
    setLifecycleError("");
    setView(next);
    if (next !== "inbox") {
      void loadArchive(next);
      requestAnimationFrame(() => document.getElementById(next)?.focus());
    } else historyRead.current++;
  }

  async function changeLifecycle(task: Task, action: TaskAction) {
    if (lifecycleNow.current || editingNow.current || checklistNow.current || savingNow.current) return;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setLifecycleError("");
    setAnnouncement("");
    try {
      if (editDraft && !await saveEdit(undefined, false)) return;
      if (action === "trash" || action === "restoreFromTrash") {
        await invoke("change_task_trash", { id: task.id, trashed: action === "trash" });
      } else {
        await invoke("change_task_lifecycle", { id: task.id, action });
      }
      const clearTask = (current: Task[]) => current.filter(({ id }) => id !== task.id);
      if (view === "inbox") setTasks(clearTask);
      else setHistory(clearTask);
      if (action === "restore" || (action === "restoreFromTrash" && task.status === "pending")) {
        setStatus("loading");
        setLoadAttempt((attempt) => attempt + 1);
      }
      const messages: Record<TaskAction, string> = {
        complete: "Task completed.",
        cancel: "Task canceled.",
        restore: "Task restored to Inbox.",
        trash: "Task moved to Trash.",
        restoreFromTrash: task.status === "pending" ? "Task restored to Inbox." : "Task restored to Logbook.",
      };
      setAnnouncement(messages[action]);
      const visible = view === "logbook"
        ? history.filter(({ status }) => historyFilter === "all" || status === historyFilter)
        : view === "trash" ? history : tasks;
      const index = visible.findIndex(({ id }) => id === task.id);
      const neighbor = visible[index + 1] ?? visible[index - 1];
      requestAnimationFrame(() => {
        const target = neighbor && document.getElementById(`lifecycle-${neighbor.id}`);
        const fallback = view === "inbox" ? input.current : document.getElementById(view === "logbook" ? "history-filter" : "trash");
        (target || fallback)?.focus();
      });
    } catch {
      setLifecycleError("The task status couldn’t be changed. Try again.");
      requestAnimationFrame(() => document.getElementById(`lifecycle-${task.id}`)?.focus());
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function confirmPurge(tasks: Task[], trigger: HTMLButtonElement) {
    const targets = tasks.flatMap(({ id, trashedAt }) => trashedAt ? [{ id, trashedAt }] : []);
    if (lifecycleNow.current || targets.length === 0) return;
    purgeTrigger.current = trigger;
    setPurgeError("");
    setPurgeTargets(targets);
  }

  function cancelPurge() {
    if (lifecycleNow.current) return;
    setPurgeTargets(null);
    requestAnimationFrame(() => purgeTrigger.current?.focus());
  }

  async function purgeConfirmed() {
    if (!purgeTargets || lifecycleNow.current) return;
    lifecycleNow.current = true;
    setLifecycleBusy(true);
    setPurgeError("");
    setAnnouncement("");
    try {
      await invoke("purge_trashed_tasks", { targets: purgeTargets });
      const removed = new Set(purgeTargets.map(({ id }) => id));
      for (const id of removed) checklistHistory.current.delete(id);
      setHistory((current) => current.filter(({ id }) => !removed.has(id)));
      setPurgeTargets(null);
      setAnnouncement(purgeTargets.length === 1 ? "Task permanently deleted." : `${purgeTargets.length} tasks permanently deleted.`);
      requestAnimationFrame(() => document.getElementById("trash")?.focus());
    } catch {
      setPurgeError("Couldn’t confirm deletion. Try again or reopen Trash to refresh the list.");
    } finally {
      lifecycleNow.current = false;
      setLifecycleBusy(false);
    }
  }

  function editKeys(event: KeyboardEvent<HTMLElement>) {
    if (guardComposition(event)) return;
    if (event.key === "Escape" && editDraft && !editingNow.current && !checklistNow.current) {
      event.preventDefault();
      closeEditor(editDraft.id);
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void saveEdit();
    }
  }

  async function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = title.trim();
    if (
      !trimmed ||
      savingNow.current ||
      lifecycleNow.current ||
      composing.current ||
      performance.now() - compositionEndAt.current < 35
    ) {
      return;
    }

    const previous = pendingCapture.current;
    const request =
      previous?.title === trimmed
        ? previous
        : { id: crypto.randomUUID(), title: trimmed };
    pendingCapture.current = request;
    savingNow.current = true;
    setSaving(true);
    setSaveError(false);
    setAnnouncement("");

    try {
      const task = await invoke<Task>("capture_task", {
        requestId: request.id,
        title: request.title,
      });
      setTasks((current) => {
        const remaining = current.filter(({ id }) => id !== task.id);
        return task.status === "pending" && !task.trashedAt ? [task, ...remaining] : remaining;
      });
      setTitle("");
      setAnnouncement(task.status === "pending" && !task.trashedAt ? "Task added to Inbox." : "Task already saved.");
      pendingCapture.current = null;
    } catch {
      setSaveError(true);
    } finally {
      savingNow.current = false;
      setSaving(false);
      input.current?.focus();
    }
  }

  const historyDays = view === "logbook" ? historyByDay(history, historyFilter) : new Map<string, Task[]>();

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="wordmark">
          <span className="brand-mark" aria-hidden="true" />
          Pacery
        </div>
        <nav aria-label="Workspace">
          <a className="nav-item" href="#inbox" aria-current={view === "inbox" ? "page" : undefined} onClick={(event) => void navigate(event, "inbox")}>
            <span className="nav-mark" aria-hidden="true" />
            Inbox
            {tasks.length > 0 && <span className="nav-count">{tasks.length}</span>}
          </a>
          <a className="nav-item" href="#logbook" aria-current={view === "logbook" ? "page" : undefined} onClick={(event) => void navigate(event, "logbook")}>
            <span className="nav-mark logbook-mark" aria-hidden="true" />
            Logbook
          </a>
          <a className="nav-item" href="#trash" aria-current={view === "trash" ? "page" : undefined} onClick={(event) => void navigate(event, "trash")}>
            <span className="nav-mark trash-mark" aria-hidden="true" />
            Trash
          </a>
        </nav>
      </aside>

      <main className="page">
        <div className="content">
          <h1 id={view} tabIndex={-1}>{viewTitle[view]}</h1>
          <div className="sr-only" role="status">{announcement}</div>
          {lifecycleError && <p className="error" role="alert">{lifecycleError}</p>}
          {view !== "inbox" && historyStatus === "loading" && <p role="status">Opening {viewTitle[view]}…</p>}
          {view !== "inbox" && historyStatus === "error" && (
            <div role="alert">
              <p>{viewTitle[view]} couldn’t open.</p>
              <button type="button" onClick={() => void loadArchive(view)}>Try again</button>
            </div>
          )}
          {view === "logbook" && historyStatus === "ready" && (
            <>
              <label className="history-filter" htmlFor="history-filter">Show
                <select id="history-filter" value={historyFilter} onChange={(event) => setHistoryFilter(event.target.value as HistoryFilter)}>
                  <option value="completed">Completed</option>
                  <option value="canceled">Canceled</option>
                  <option value="all">All activity</option>
                </select>
              </label>
              {historyDays.size === 0 && <p className="empty">No matching activity.</p>}
              {Array.from(historyDays, ([day, entries]) => (
                <section className="history-day" key={day}>
                  <h2>{day}</h2>
                  <ul className="task-list" aria-label={day}>
                    {entries.map((task) => (
                      <li className="history-row" key={task.id}>
                        <div><div>{task.title}</div><span className="task-status">{task.status === "completed" ? "Completed" : "Canceled"}</span></div>
                        <div className="row-actions">
                          <button className="secondary" id={`lifecycle-${task.id}`} type="button" aria-label={`Restore ${task.title} to Inbox`} disabled={lifecycleBusy} onClick={() => void changeLifecycle(task, "restore")}>
                            Restore
                          </button>
                          <button className="task-cancel" type="button" aria-label={`Move ${task.title} to Trash`} disabled={lifecycleBusy} onClick={() => void changeLifecycle(task, "trash")}>
                            Move to Trash
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </>
          )}
          {view === "trash" && historyStatus === "ready" && (
            history.length === 0 ? <p className="empty">Trash is empty.</p> : (
              <>
                <button className="secondary" type="button" disabled={lifecycleBusy} onClick={(event) => confirmPurge(history, event.currentTarget)}>
                  Empty Trash
                </button>
                <ul className="task-list" aria-label="Trashed tasks">
                  {history.map((task) => {
                    const destination = task.status === "pending" ? "Inbox" : "Logbook";
                    return (
                      <li className="history-row" key={task.id}>
                        <div><div>{task.title}</div><span className="task-status">Restores to {destination}</span></div>
                        <div className="row-actions">
                          <button className="secondary" id={`lifecycle-${task.id}`} type="button" aria-label={`Restore ${task.title} to ${destination}`} disabled={lifecycleBusy} onClick={() => void changeLifecycle(task, "restoreFromTrash")}>
                            Restore
                          </button>
                          <button className="task-cancel" type="button" aria-label={`Permanently delete ${task.title}`} disabled={lifecycleBusy} onClick={(event) => confirmPurge([task], event.currentTarget)}>
                            Delete permanently
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )
          )}
          {purgeTargets && (
            <dialog ref={purgeDialog} aria-labelledby="purge-title" aria-describedby="purge-description" onCancel={(event) => {
              event.preventDefault();
              cancelPurge();
            }}>
              <h2 id="purge-title">{purgeTargets.length === 1 ? "Permanently delete 1 task?" : `Permanently delete ${purgeTargets.length} tasks?`}</h2>
              <p id="purge-description">Deleted tasks can no longer be restored.</p>
              {purgeError && <p className="error" role="alert">{purgeError}</p>}
              <div className="edit-actions">
                <button className="secondary" type="button" autoFocus disabled={lifecycleBusy} onClick={cancelPurge}>Cancel</button>
                <button className="danger-button" type="button" disabled={lifecycleBusy} onClick={() => void purgeConfirmed()}>
                  {lifecycleBusy ? "Deleting…" : "Delete permanently"}
                </button>
              </div>
            </dialog>
          )}
          {view === "inbox" && status === "loading" && <p role="status">Opening Inbox…</p>}
          {view === "inbox" && status === "error" && (
            <div role="alert">
              <p>Inbox couldn’t open.</p>
              <button type="button" onClick={() => {
                setStatus("loading");
                setLoadAttempt((attempt) => attempt + 1);
              }}>
                Try again
              </button>
            </div>
          )}
          {view === "inbox" && status === "ready" && (
            <>
              <form className="capture" onSubmit={addTask}>
                <label htmlFor="task-title">New task</label>
                <div className="capture-controls">
                  <input
                    id="task-title"
                    ref={input}
                    value={title}
                    readOnly={saving}
                    onKeyDown={(event) => { guardComposition(event); }}
                    onCompositionStart={() => { composing.current = true; }}
                    onCompositionEnd={compositionEnded}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="What needs doing?"
                    autoComplete="off"
                  />
                  <button type="submit" disabled={saving || !title.trim()}>
                    {saving ? "Adding…" : saveError ? "Try again" : "Add task"}
                  </button>
                </div>
                {saveError && <p className="error" role="alert">Task couldn’t be saved. Your draft is still here.</p>}
              </form>
              {tasks.length === 0 ? (
                <div className="empty">
                  <p>Your inbox is clear.</p>
                  <details>
                    <summary>See capture examples</summary>
                    <ul>
                      <li>Send the revised estimate</li>
                      <li>Book a bike service</li>
                    </ul>
                  </details>
                </div>
              ) : (
                <ul className="task-list" aria-label="Inbox tasks">
                  {tasks.map((task) => (
                    <li key={task.id}>
                      {task.id === editDraft?.id ? (
                        <div className="task-editor">
                          <form
                            className="task-fields"
                            id="task-edit-form"
                            onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}
                            onKeyDown={editKeys}
                            onCompositionStart={() => { composing.current = true; }}
                            onCompositionEnd={compositionEnded}
                          >
                            <label htmlFor="edit-title">Title</label>
                            <input
                              id="edit-title"
                              autoFocus
                              value={editDraft.title}
                              readOnly={editingBusy}
                              onChange={(event) => {
                                const title = event.target.value;
                                setEditDraft((current) => current && { ...current, title });
                              }}
                            />
                            <label htmlFor="edit-notes">Notes</label>
                            <textarea
                              id="edit-notes"
                              rows={3}
                              value={editDraft.notes}
                              readOnly={editingBusy}
                              onChange={(event) => {
                                const notes = event.target.value;
                                setEditDraft((current) => current && { ...current, notes });
                              }}
                            />
                            {noteLinks(editDraft.notes).map((link) => (
                              <button className="note-link" key={link} type="button" onClick={() => {
                                void openUrl(link).catch(() => setEditError("The link couldn’t be opened."));
                              }}>
                                Open {link}
                              </button>
                            ))}
                            {editError && <p className="error" role="alert">{editError}</p>}
                          </form>
                          <Checklist
                            taskId={task.id}
                            items={task.checklist}
                            history={checklistHistory.current}
                            disabled={editingBusy || lifecycleBusy}
                            save={(expected, next) => saveChecklist(task.id, expected, next)}
                          />
                          <div className="edit-actions task-editor-actions" onKeyDown={editKeys}>
                            <button type="submit" form="task-edit-form" disabled={editingBusy || lifecycleBusy || checklistBusy}>Save changes</button>
                            <button className="secondary" type="button" disabled={editingBusy || lifecycleBusy || checklistBusy} onClick={() => closeEditor(task.id)}>
                              Discard changes
                            </button>
                            <button className="task-cancel" type="button" disabled={editingBusy || lifecycleBusy || checklistBusy} onClick={() => void changeLifecycle(task, "cancel")}>
                              Cancel task
                            </button>
                            <button className="task-cancel" type="button" disabled={editingBusy || lifecycleBusy || checklistBusy} onClick={() => void changeLifecycle(task, "trash")}>
                              Move to Trash
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="task-row">
                          <button className="complete-task" id={`lifecycle-${task.id}`} type="button" aria-label={`Complete ${task.title}`} disabled={lifecycleBusy || checklistBusy} onClick={() => void changeLifecycle(task, "complete")} />
                          <button className="task-title" type="button" id={`edit-${task.id}`} onClick={() => {
                            if (lifecycleNow.current || checklistNow.current) return;
                            if (editDraft) void saveEdit(task);
                            else setEditDraft(task);
                          }}>
                            {task.title}
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
