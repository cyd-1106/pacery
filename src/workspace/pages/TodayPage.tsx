import type { MouseEvent, ReactNode } from "react";
import type { Project } from "../../features/organization/organization";
import { format, t } from "../../shared/i18n/locale";
import type { Task } from "../../features/tasks/task";
import type { projectWorkspace } from "../workspaceProjection";
import { Deadline } from "../../features/tasks/TaskRow";
import type { TodaySection } from "../../features/scheduling/dateViews";
import type { View } from "../views";

const todaySectionTitles = {
  daytime: "Daytime",
  tonight: "Tonight",
  pausedDue: "Paused but due",
} as const satisfies Record<TodaySection, string>;

export function TodayPage({
  groupToday, todayOrderError, projectStatus, dayGroups, projects, today, taskWriteBusy, selectedProject,
  onGroupChange, onRetryOrder, onSelectProject, navigate, renderTask, projectLink,
}: {
  groupToday: boolean; todayOrderError: boolean; projectStatus: "loading" | "ready" | "error";
  dayGroups: ReturnType<typeof projectWorkspace>["dayGroups"]; projects: Project[]; today: string;
  taskWriteBusy: boolean; selectedProject: string | null;
  onGroupChange: (grouped: boolean) => void; onRetryOrder: () => void; onSelectProject: (id: string | null) => void;
  navigate: (event: MouseEvent<HTMLAnchorElement>, view: View) => void;
  renderTask: (task: Task) => ReactNode;
  projectLink: (project: Project, className: string) => ReactNode;
}) {
  return (
    <>
      <div className="date-view-actions today-view-actions">
        <label><input type="checkbox" checked={groupToday} onChange={(event) => onGroupChange(event.target.checked)} /> {t("Group by project")}</label>
      </div>
      {todayOrderError && <p role="alert">{t("Today order couldn’t load.")} <button type="button" className="secondary"
        onClick={onRetryOrder}>{t("Try again")}</button></p>}
      {projectStatus === "loading" && <p role="status">{t("Opening projects…")}</p>}
      {projectStatus === "ready" && dayGroups.map(({ id, groups }) => {
        const title = t(todaySectionTitles[id]);
        if (groups.size === 0 && id !== "daytime") return null;
        return <section className="date-section" key={id} aria-labelledby={`today-${id}`}>
          <h2 id={`today-${id}`}>{title}</h2>
          {groups.size === 0 && <p className="empty">{t("No tasks or projects planned for this section.")}</p>}
          {Array.from(groups, ([owner, rows]) => {
            const project = projects.find(({ id }) => id === owner);
            const label = project?.title ?? (groupToday ? t("Outside projects") : title);
            return <div key={owner ?? "outside"} className="today-group">
              {groupToday && <h3>{project
                ? <a href={`#project:${project.id}`} onClick={(event) => navigate(event, `project:${project.id}`)}>{label}</a>
                : label}</h3>}
              <ul className="task-list" aria-label={label}>
                {rows.map((row) => row.kind === "task"
                  ? renderTask(row.item)
                  : <li className="dated-project today-project" key={row.key}
                    data-selected={selectedProject === row.item.id}>
                    {rows.length > 1 && <input type="checkbox" className="today-project-selection"
                      aria-label={format("Select {name} for ordering", { name: row.item.title })}
                      disabled={taskWriteBusy}
                      checked={selectedProject === row.item.id}
                      onChange={(event) => onSelectProject(event.target.checked ? row.item.id : null)} />}
                    {projectLink(row.item, "project-link")}
                    {row.item.deadline && <Deadline day={row.item.deadline} today={today} />}
                  </li>)}
              </ul>
            </div>;
          })}
        </section>;
      })}
      {projectStatus === "error" && <p role="alert">{t("Projects couldn’t open. Retry from the sidebar.")}</p>}
    </>
  );
}
