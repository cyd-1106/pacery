import { format, localizeMessage, t } from "../../shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Impact = { title: string; tasks: { id: string; title: string }[] };
type Result<T> = { status: "applied"; projection: T } | { status: "changed"; impact: Impact };

export type ProjectEndTarget = { id: string; title: string; action: "complete" | "cancel" };

type Props<T, S, H> = {
  target: ProjectEndTarget;
  selection: S;
  onClose: () => void;
  onFinished: (projection: T, history: H) => void;
};

export function ProjectEndDialog<T, S, H>({ target, selection, onClose, onFinished }: Props<T, S, H>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    let active = true;
    void invoke<Impact>("preview_project_end", { id: target.id }).then((result) => {
      if (active) setImpact(result);
    }).catch(() => {
      if (active) setError(t("Couldn’t check the project. Try again."));
    });
    return () => { active = false; };
  }, [target.id, loadAttempt]);

  async function confirm() {
    if (pending.current || !impact) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const { value, history } = await invoke<{ value: Result<T>; history: H }>("end_project", {
        id: target.id, action: target.action, expected: impact, selection,
      });
      if (value.status === "changed") {
        setImpact(value.impact);
        setError(t("The pending tasks changed. Review the updated list before confirming."));
      } else {
        onFinished(value.projection, history);
      }
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t update the project. Try again."));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const completing = target.action === "complete";
  const verb = completing ? t("Complete") : t("Cancel");
  const count = impact?.tasks.length ?? 0;
  return (
    <dialog className="archive-dialog" ref={dialog} aria-labelledby="project-end-title" onCancel={(event) => {
      event.preventDefault();
      if (!pending.current) onClose();
    }}>
      <h2 id="project-end-title">{format("{action} {name}?", { action: verb, name: impact?.title ?? target.title })}</h2>
      {!impact && !error && <p role="status">{t("Checking pending tasks…")}</p>}
      {impact && (
        count > 0 ? <>
          <p>{format("{action} this project and {count} pending {items}.", { action: verb, count, items: count === 1 ? "task" : "tasks" })}</p>
          <ul className="archive-project-names" aria-label={t("Pending tasks")}>
            {impact.tasks.map(({ id, title }) => <li key={id}>{title}</li>)}
          </ul>
        </> : <p>{t("This project has no pending tasks.")}</p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="edit-actions">
        <button className="secondary" type="button" autoFocus disabled={busy} onClick={onClose}>{t("Keep open")}</button>
        {!impact && error ? (
          <button type="button" onClick={() => { setError(""); setLoadAttempt((attempt) => attempt + 1); }}>{t("Try again")}</button>
        ) : (
          <button className={completing ? undefined : "danger-button"} type="button" aria-disabled={busy || !impact}
            onClick={() => void confirm()}>{busy ? t("Saving…") : format("{action} project", { action: verb })}</button>
        )}
      </div>
    </dialog>
  );
}
