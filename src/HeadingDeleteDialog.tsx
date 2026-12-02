import { format, localizeMessage, t } from "./shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type Heading = { id: string; title: string; projectId: string };
type Impact = { title: string; taskIds: string[] };
type Result<T> = { status: "applied"; projection: T } | { status: "changed"; impact: Impact };

type Props<T, S, H> = {
  heading: Heading;
  selection: S;
  onClose: () => void;
  onDeleted: (projection: T, history: H) => void;
};

export function HeadingDeleteDialog<T, S, H>({ heading, selection, onClose, onDeleted }: Props<T, S, H>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    let active = true;
    void invoke<Impact>("preview_heading_delete", { id: heading.id }).then((result) => {
      if (active) setImpact(result);
    }).catch(() => {
      if (active) setError(t("Couldn’t check the heading. Try again."));
    });
    return () => { active = false; };
  }, [heading.id, loadAttempt]);

  async function remove() {
    if (pending.current || !impact) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const { value, history } = await invoke<{ value: Result<T>; history: H }>("delete_heading", {
        id: heading.id, expected: impact, selection,
      });
      if (value.status === "changed") {
        setImpact(value.impact);
        setError(t("The heading changed. Review the updated scope before deleting."));
      } else {
        onDeleted(value.projection, history);
      }
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t delete the heading. Try again."));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const count = impact?.taskIds.length ?? 0;
  return (
    <dialog className="archive-dialog" ref={dialog} aria-labelledby="heading-delete-title" onCancel={(event) => {
      event.preventDefault();
      if (!pending.current) onClose();
    }}>
      <h2 id="heading-delete-title">{format("Delete {name}?", { name: impact?.title ?? heading.title })}</h2>
      {!impact && !error && <p role="status">{t("Checking tasks…")}</p>}
      {impact && <p>{count
        ? format("{count} {items} become ungrouped in this project.", { count, items: count === 1 ? "task will" : "tasks will" })
        : t("This heading is empty.")}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="edit-actions">
        <button className="secondary" type="button" autoFocus disabled={busy} onClick={onClose}>{t("Cancel")}</button>
        {!impact && error ? (
          <button type="button" onClick={() => { setError(""); setLoadAttempt((attempt) => attempt + 1); }}>{t("Try again")}</button>
        ) : (
          <button className="danger-button" type="button" aria-disabled={busy || !impact} onClick={() => void remove()}>
            {busy ? t("Deleting…") : t("Delete heading")}
          </button>
        )}
      </div>
    </dialog>
  );
}
