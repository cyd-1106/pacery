import type { ReactNode } from "react";
import type { Project } from "../../features/organization/organization";
import { t } from "../../shared/i18n/locale";
import type { Task } from "../../features/tasks/task";
import type { UpcomingRow } from "../workspaceProjection";
import type { UpcomingNode } from "../../features/scheduling/dateViews";
import { formatDay } from "../../features/scheduling/calendar";

export function UpcomingPage({
  jumpDate, upcomingSelectedDay, tomorrow, projectStatus, upcomingDates, upcomingGroups,
  setJumpDate, goToUpcomingDay, renderTask, upcomingActions, projectLink,
}: {
  jumpDate: string | null; upcomingSelectedDay: string; tomorrow: string;
  projectStatus: "loading" | "ready" | "error"; upcomingDates: string[];
  upcomingGroups: Map<string, UpcomingRow[]>;
  setJumpDate: (date: string) => void; goToUpcomingDay: (day: string) => void;
  renderTask: (task: Task, controls?: ReactNode, occurrence?: UpcomingNode) => ReactNode;
  upcomingActions: (row: UpcomingRow) => ReactNode;
  projectLink: (project: Project, className: string) => ReactNode;
}) {
  return (
    <>
      <form className="jump-date" onSubmit={(event) => {
        event.preventDefault();
        goToUpcomingDay(jumpDate || upcomingSelectedDay);
      }}>
        <label htmlFor="upcoming-jump">{t("Jump to date")}</label>
        <input id="upcoming-jump" type="date" min={tomorrow} max="9999-12-31"
          value={jumpDate === "" || (jumpDate && jumpDate >= tomorrow) ? jumpDate : upcomingSelectedDay} onChange={(event) => setJumpDate(event.target.value)} required />
        <button className="secondary" type="submit">{t("Go")}</button>
      </form>
      {projectStatus === "loading" && <p role="status">{t("Opening projects…")}</p>}
      {projectStatus === "error" && <p role="alert">{t("Projects couldn’t open. Retry from the sidebar.")}</p>}
      {projectStatus === "ready" && upcomingDates.map((day) => {
        const rows = upcomingGroups.get(day) ?? [];
        return <section className="date-section upcoming-day" key={day} aria-labelledby={`upcoming-${day}`}
          data-upcoming-day={day}>
          <div className="date-view-actions">
            <h2 id={`upcoming-${day}`} tabIndex={-1}>{formatDay(day, "full")}</h2>
          </div>
          {!rows.length ? <p className="empty">{t("No tasks or projects scheduled for this date.")}</p>
            : <ul className="task-list" aria-labelledby={`upcoming-${day}`}>
              {rows.map((row) => row.kind === "task" ? renderTask(row.item, upcomingActions(row), row)
                : <li className="dated-project" key={row.key}>
                  {projectLink(row.item, "project-link")}
                  {upcomingActions(row)}
                </li>)}
            </ul>}
        </section>;
      })}
    </>
  );
}
