import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./App.css";

type Task = { id: string; title: string };
type InboxStatus = "loading" | "ready" | "error";

function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [status, setStatus] = useState<InboxStatus>("loading");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const pendingCapture = useRef<{ id: string; title: string } | null>(null);
  const savingNow = useRef(false);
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

  function guardComposition(event: KeyboardEvent<HTMLInputElement>) {
    if (
      event.key === "Enter" &&
      (composing.current ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        performance.now() - compositionEndAt.current < 35)
    ) {
      // Native composition owns this Enter. A same-frame form submit is guarded below.
      compositionEndAt.current = performance.now();
      event.stopPropagation();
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
      setTasks((current) => [task, ...current.filter(({ id }) => id !== task.id)]);
      setTitle("");
      setAnnouncement("Task added to Inbox.");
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
                    onKeyDown={guardComposition}
                    onCompositionStart={() => { composing.current = true; }}
                    onCompositionEnd={() => {
                      composing.current = false;
                      compositionEndAt.current = performance.now();
                    }}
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
                  {tasks.map((task) => <li key={task.id}>{task.title}</li>)}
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
