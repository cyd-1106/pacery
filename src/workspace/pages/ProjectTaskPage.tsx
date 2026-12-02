import type { ReactNode } from "react";
import type { Heading } from "../../features/organization/organization";
import { ActionDisclosure } from "../../shared/ui/ActionDisclosure";
import { destinationKey } from "../../features/tasks/taskDestinations";
import { format, t } from "../../shared/i18n/locale";
import type { Task } from "../../features/tasks/task";
import type { projectWorkspace } from "../workspaceProjection";

export function ProjectTaskPage({
  projectId, headingStatus, projectHeadings, projectGroups, blocked, focusSection, openHeadingDialog, moveHeading, taskList, onRetry,
}: {
  projectId: string; headingStatus: "loading" | "ready" | "error"; projectHeadings: Heading[];
  projectGroups: ReturnType<typeof projectWorkspace>["projectGroups"]; blocked: boolean;
  focusSection: (id: string) => void; openHeadingDialog: (mode: "edit" | "delete", heading: Heading, trigger: HTMLElement) => void;
  moveHeading: (heading: Heading, direction: "up" | "down", trigger: HTMLButtonElement) => void;
  taskList: (tasks: Task[], labels: { "aria-labelledby": string }) => ReactNode; onRetry: () => void;
}) {
  return (
    headingStatus === "ready" ? <>
      {projectHeadings.length > 0 && <label className="heading-jump" htmlFor="heading-jump">
        {t("Jump to heading")}
        <select id="heading-jump" defaultValue="" onChange={(event) => {
          const id = event.target.value;
          event.target.value = "";
          if (id) focusSection(id);
        }}>
          <option value="" disabled>{t("Choose a heading")}</option>
          <option value="project-ungrouped-title">{t("Ungrouped")}</option>
          {projectHeadings.map((heading) => <option key={heading.id} value={`heading-${heading.id}`}>{heading.title}</option>)}
        </select>
      </label>}
      {projectGroups.map(({ heading, tasks: members }, groupIndex) => {
      const labelId = heading ? `heading-${heading.id}` : "project-ungrouped-title";
      return <section className="project-heading" key={heading?.id ?? "ungrouped"} aria-labelledby={labelId}
        data-move-target={destinationKey({ kind: "project", id: projectId, headingId: heading?.id ?? null })}>
        <div className="project-heading-header">
          <h2 id={labelId} tabIndex={-1}>{heading?.title ?? t("Ungrouped")}</h2>
          {heading && <ActionDisclosure label={t("Actions")} name={format("{name} heading actions", { name: heading.title })}>
            <button className="secondary" type="button" disabled={blocked}
              onClick={(event) => void openHeadingDialog("edit", heading, event.currentTarget)}>{t("Rename")}</button>
            <button className="secondary" type="button" aria-disabled={blocked || groupIndex === 1}
              onClick={(event) => {
                if (!blocked) void moveHeading(heading, "up", event.currentTarget);
              }}>{t("Move up")}</button>
            <button className="secondary" type="button" aria-disabled={blocked || groupIndex === projectHeadings.length}
              onClick={(event) => {
                if (!blocked) void moveHeading(heading, "down", event.currentTarget);
              }}>{t("Move down")}</button>
            <button className="task-cancel" type="button" disabled={blocked}
              onClick={(event) => void openHeadingDialog("delete", heading, event.currentTarget)}>{t("Delete…")}</button>
          </ActionDisclosure>}
        </div>
        {members.length > 0
          ? taskList(members, { "aria-labelledby": labelId })
          : <p className="heading-empty">{t("No tasks")}</p>}
      </section>;
    })}
    </> : headingStatus === "loading" ? <p role="status">{t("Opening headings…")}</p> : <div role="alert">
      <p>{t("Headings couldn’t open.")}</p>
      <button type="button" onClick={onRetry}>{t("Try again")}</button>
    </div>
  );
}
