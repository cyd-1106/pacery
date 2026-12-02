import { useEffect, useEffectEvent, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { CaptureForm } from "../capture/CaptureForm";
import { capturePlacement, defaultCaptureOptions } from "../capture/captureOptions";
import type { Project } from "../organization/organization";
import { localizeMessage, t } from "../../shared/i18n/locale";

export default function QuickEntry() {
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [options, setOptions] = useState(defaultCaptureOptions);
  const [expanded, setExpanded] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectStatus, setProjectStatus] = useState<"loading" | "ready" | "error">("loading");
  const projectRead = useRef(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const request = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const destinationUnavailable = error === "This capture destination is unavailable." || Boolean(
    options.projectId && projectStatus === "ready" && !projects.some(({ id }) => id === options.projectId),
  );

  async function loadProjects() {
    const read = ++projectRead.current;
    setProjectStatus("loading");
    try {
      const next = await invoke<Project[]>("list_projects");
      if (read !== projectRead.current) return;
      setProjects(next);
      setProjectStatus("ready");
    } catch {
      if (read === projectRead.current) setProjectStatus("error");
    }
  }

  function toggleOptions(open: boolean) {
    setExpanded(open);
    if (open) void loadProjects();
    void invoke("set_quick_entry_expanded", { expanded: open, viewportWidth: window.innerWidth })
      .catch(() => setError("Couldn’t resize Quick Entry."));
  }

  async function finish(save: boolean, restoreFocus = true) {
    if (pending.current || (save && (!title.trim() || destinationUnavailable))) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (save) {
        request.current ??= crypto.randomUUID();
        await invoke("save_quick_entry", { requestId: request.current, title: title.trim(), ...capturePlacement(options) });
      }
      await invoke("finish_quick_entry", { restoreFocus });
      setTitle("");
      setOptions(defaultCaptureOptions);
      setExpanded(false);
      request.current = null;
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "Quick Entry couldn’t finish.");
      if (restoreFocus) input.current?.focus();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const cancel = useEffectEvent((restoreFocus: boolean) => { void finish(false, restoreFocus); });
  useEffect(() => {
    input.current?.focus();
    let active = true;
    const listeners = [
      listen<"undo" | "redo">("task-history-menu", ({ payload }) => {
        if (active && document.activeElement === input.current) document.execCommand(payload);
      }),
      listen("quick-entry-shown", () => { if (active) input.current?.focus(); }),
      listen<boolean>("quick-entry-cancel", ({ payload }) => { if (active) cancel(payload); }),
    ];
    for (const listener of listeners) {
      void listener.catch((reason) => console.error(t("Couldn’t connect the Quick Entry window events."), reason));
    }
    return () => {
      active = false;
      for (const listener of listeners) void listener.then((unlisten) => unlisten(), () => {});
    };
  }, []);

  return (
    <main className="quick-entry capture-surface" aria-label={t("Quick Entry")}>
      <CaptureForm input={input} title={title} busy={busy} blocked={destinationUnavailable}
        options={options} projects={projects} projectStatus={projectStatus} expanded={expanded}
        error={error && `${localizeMessage(error)} ${t("Your draft is still here.")}`}
        onTitleChange={setTitle}
        onOptionsChange={(next) => {
          setOptions(next);
          if (next.projectId !== options.projectId || !destinationUnavailable) setError("");
        }}
        onExpandedChange={toggleOptions} onRetryProjects={() => void loadProjects()}
        onSave={() => void finish(true)} onCancel={() => void finish(false)} />
    </main>
  );
}
