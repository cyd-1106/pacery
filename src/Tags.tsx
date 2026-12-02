import { format, localizeMessage, t } from "./shared/i18n/locale";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

export type Tag = { id: string; name: string };
export type TagTarget = { kind: "task" | "project"; id: string };
export type TagCatalog = { tags: Tag[]; memberships: (TagTarget & { tagId: string })[] };
export type TagEdit =
  | { action: "save"; id: string; name: string; create: boolean }
  | { action: "delete"; id: string }
  | { action: "assign"; id: string; targets: TagTarget[]; present: boolean };

export const tagTargetKey = ({ kind, id }: TagTarget) => `${kind}:${id}`;

export function TagDialog({ mode, catalog, tasks, projects, selectedProjects, onEdit, onClose }: {
  mode: "manage" | "assign";
  catalog: TagCatalog;
  tasks: TagTarget[];
  projects: { id: string; title: string; path: string }[];
  selectedProjects: string[];
  onEdit: (edit: TagEdit) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [projectIds, setProjectIds] = useState(selectedProjects);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const createId = useRef<string | null>(null);
  const [isComposing, setIsComposing] = useState(false);
  const targets: TagTarget[] = [...tasks, ...projectIds.map((id): TagTarget => ({ kind: "project", id }))];
  const tagId = mode === "assign" ? id || catalog.tags[0]?.id || "" : id;
  const tag = catalog.tags.find((item) => item.id === tagId);
  const assigned = new Set(catalog.memberships.filter((link) => link.tagId === tagId).map(tagTargetKey));
  const count = targets.filter((target) => assigned.has(tagTargetKey(target))).length;

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  async function edit(change: TagEdit) {
    if (pending.current) return;
    pending.current = true;
    setWorking(true);
    setError("");
    try {
      await onEdit(change);
      if (change.action === "delete") {
        setId("");
        setName("");
        setConfirmDelete(false);
        dialog.current?.querySelector("select")?.focus();
      } else if (change.action === "save") {
        setId(change.id);
        createId.current = null;
      }
    } catch (reason) {
      setError(typeof reason === "string" ? localizeMessage(reason) : t("Couldn’t save the tag changes. Try again."));
    } finally {
      pending.current = false;
      setWorking(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || isComposing) return;
    const requestId = tag?.id ?? (createId.current ??= crypto.randomUUID());
    void edit({ action: "save", id: requestId, name, create: !tag });
  }

  function dismiss() {
    if (pending.current) return;
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} aria-labelledby="tag-dialog-title" onCancel={(event) => {
    event.preventDefault();
    dismiss();
  }}>
    <h2 id="tag-dialog-title">{mode === "manage" ? t("Manage Tags") : t("Apply or remove tags")}</h2>
    <fieldset disabled={working} className="tag-fields">
      <label>{t("Tag")}
        <select autoFocus value={tagId} onChange={(event) => {
          setId(event.target.value);
          setName(catalog.tags.find(({ id }) => id === event.target.value)?.name ?? "");
          createId.current = null;
          setConfirmDelete(false);
          setError("");
        }}>
          {mode === "manage" && <option value="">{t("New tag")}</option>}
          {mode === "assign" && !tag && <option value="">{t("No tags available")}</option>}
          {catalog.tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
        </select>
      </label>
      {mode === "manage" ? <>
        <form onSubmit={save}>
          <label>{t("Name")}
            <input value={name} required onChange={(event) => setName(event.target.value)}
              onCompositionStart={() => setIsComposing(true)} onCompositionEnd={() => setIsComposing(false)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault();
              }} />
          </label>
          <div className="edit-actions">
            <button type="submit" disabled={!name.trim() || name === tag?.name}>{tag ? t("Save name") : t("Create tag")}</button>
            {tag && !confirmDelete && <button type="button" className="secondary" onClick={() => {
              setConfirmDelete(true);
              requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("[data-delete-tag]")?.focus());
            }}>{t("Delete tag…")}</button>}
          </div>
        </form>
        {tag && confirmDelete && <div className="tag-delete">
          <p>{format("Remove “{name}” from every task and project?", { name: tag.name })}</p>
          <div className="edit-actions">
            <button type="button" data-delete-tag className="danger-button" onClick={() => void edit({ action: "delete", id: tag.id })}>{t("Delete tag")}</button>
            <button type="button" className="secondary" onClick={() => {
              setConfirmDelete(false);
              dialog.current?.querySelector("select")?.focus();
            }}>{t("Keep tag")}</button>
          </div>
        </div>}
      </> : <>
        {!!tasks.length && <p>{format("{count} selected {items}", { count: tasks.length, items: tasks.length === 1 ? "task" : "tasks" })}</p>}
        {!!projects.length && <details open={tasks.length === 0 || undefined}>
          <summary>{t("Projects")}{projectIds.length ? format(" ({count} selected)", { count: projectIds.length }) : ""}</summary>
          <ul className="tag-options">
            {projects.map((item) => <li key={item.id}><label>
              <input type="checkbox" checked={projectIds.includes(item.id)} onChange={(event) =>
                setProjectIds((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} />
              {item.path}
            </label></li>)}
          </ul>
        </details>}
        {tag && <p role="status">{format("{count} of {total} selected items tagged “{name}”.", { count, total: targets.length, name: tag.name })}</p>}
        <div className="edit-actions">
          <button type="button" disabled={!tag || count === targets.length}
            onClick={() => void edit({ action: "assign", id: tagId, targets, present: true })}>{t("Apply tag")}</button>
          <button className="secondary" type="button" disabled={!tag || !count}
            onClick={() => void edit({ action: "assign", id: tagId, targets, present: false })}>{t("Remove tag")}</button>
        </div>
      </>}
    </fieldset>
    {error && <p className="error" role="alert">{error}</p>}
    <button className="secondary" type="button" disabled={working} onClick={dismiss}>{t("Done")}</button>
  </dialog>;
}
