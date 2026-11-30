import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./App.css";

type Task = {
  id: string;
  title: string;
  notes: string;
  status: "pending" | "completed" | "canceled";
  endedAt: string | null;
};
type InboxStatus = "loading" | "ready" | "error";

function noteLinks(notes: string) {
  const links = notes.match(/https?:\/\/[^\s<>"“”。，、；！？]+/gi) ?? [];
  return Array.from(new Set(links.map((link) => link.replace(/[),.;!?]+$/, ""))));
}

function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [status, setStatus] = useState<InboxStatus>("loading");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [editDraft, setEditDraft] = useState<Task | null>(null);
  const [editError, setEditError] = useState("");
  const [editingBusy, setEditingBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const pendingCapture = useRef<{ id: string; title: string } | null>(null);
  const savingNow = useRef(false);
  const editingNow = useRef(false);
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
    if (status !== "ready") return;
    input.current?.focus();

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
  }, [status]);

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

  async function saveEdit(next?: Task) {
    if (!editDraft || editingNow.current || composing.current || performance.now() - compositionEndAt.current < 35) {
      return;
    }
    const title = editDraft.title.trim();
    if (!title) {
      setEditError("Enter a task title.");
      document.getElementById("edit-title")?.focus();
      return;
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
      else closeEditor(editDraft.id);
    } catch {
      setEditError("Changes couldn’t be saved. Your draft is still here.");
    } finally {
      editingNow.current = false;
      setEditingBusy(false);
    }
  }

  function editKeys(event: KeyboardEvent<HTMLFormElement>) {
    if (guardComposition(event)) return;
    if (event.key === "Escape" && editDraft && !editingNow.current) {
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
        return task.status === "pending" ? [task, ...remaining] : remaining;
      });
      setTitle("");
      setAnnouncement(task.status === "pending" ? "Task added to Inbox." : "Task already saved.");
      pendingCapture.current = null;
    } catch {
      setSaveError(true);
    } finally {
      savingNow.current = false;
      setSaving(false);
      input.current?.focus();
    }
  }

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="wordmark">
          <span className="brand-mark" aria-hidden="true" />
          Pacery
        </div>
        <nav aria-label="Workspace">
          <a className="nav-item" href="#inbox" aria-current="page">
            <span className="nav-mark" aria-hidden="true" />
            Inbox
            {tasks.length > 0 && <span className="nav-count">{tasks.length}</span>}
          </a>
        </nav>
      </aside>

      <main className="page">
        <div className="content">
          <h1 id="inbox" tabIndex={-1}>Inbox</h1>
          {status === "loading" && <p role="status">Opening Inbox…</p>}
          {status === "error" && (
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
          {status === "ready" && (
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
              <div className="sr-only" role="status">{announcement}</div>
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
                        <form
                          className="task-editor"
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
                            onChange={(event) => setEditDraft({ ...editDraft, title: event.target.value })}
                          />
                          <label htmlFor="edit-notes">Notes</label>
                          <textarea
                            id="edit-notes"
                            rows={3}
                            value={editDraft.notes}
                            readOnly={editingBusy}
                            onChange={(event) => setEditDraft({ ...editDraft, notes: event.target.value })}
                          />
                          {noteLinks(editDraft.notes).map((link) => (
                            <button className="note-link" key={link} type="button" onClick={() => {
                              void openUrl(link).catch(() => setEditError("The link couldn’t be opened."));
                            }}>
                              Open {link}
                            </button>
                          ))}
                          {editError && <p className="error" role="alert">{editError}</p>}
                          <div className="edit-actions">
                            <button type="submit" disabled={editingBusy}>Save changes</button>
                            <button className="secondary" type="button" disabled={editingBusy} onClick={() => closeEditor(task.id)}>
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <button className="task-title" type="button" id={`edit-${task.id}`} onClick={() => {
                          if (editDraft) void saveEdit(task);
                          else setEditDraft(task);
                        }}>
                          {task.title}
                        </button>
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
