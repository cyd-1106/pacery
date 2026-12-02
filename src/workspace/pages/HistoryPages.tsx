import type { MouseEvent } from "react";
import { ActionDisclosure, closeActionDisclosure } from "../../shared/ui/ActionDisclosure";
import { formatDay } from "../../features/scheduling/calendar";
import type { TaskSelectionControl } from "../../features/tasks/TaskRow";
import { format, t } from "../../shared/i18n/locale";
import type { HistoryFilter, ProjectLog } from "../workspaceProjection";
import type { Task } from "../../features/tasks/task";

type HistoryTaskActions = {
  lifecycleBusy: boolean;
  selected: ReadonlySet<string>;
  selectionControl: (task: Task) => TaskSelectionControl;
  rowContextMenu: (event: MouseEvent<HTMLLIElement>, task: Task) => void;
};

export function LogbookPage({
  historyFilter, historyDays, lifecycleBusy, selected, selectionControl, onFilter, reopenProject, rowContextMenu, activeDestination,
}: HistoryTaskActions & {
  historyFilter: HistoryFilter;
  historyDays: Map<string, (Task | ProjectLog)[]>;
  onFilter: (filter: HistoryFilter) => void;
  reopenProject: (item: ProjectLog, trigger: HTMLButtonElement) => void;
  activeDestination: (task: Task) => string;
}) {
  return (
    <>
      <label className="history-filter" htmlFor="history-filter">{t("Show")}
        <select id="history-filter" value={historyFilter} disabled={lifecycleBusy} onChange={(event) => onFilter(event.target.value as HistoryFilter)}>
          <option value="completed">{t("Completed")}</option>
          <option value="canceled">{t("Canceled")}</option>
          <option value="all">{t("All activity")}</option>
        </select>
      </label>
      {historyDays.size === 0 && <p className="empty">{t("No matching activity.")}</p>}
      {Array.from(historyDays, ([day, entries]) => (
        <section className="history-day" key={day}>
          <h2>{formatDay(day, "full")}</h2>
          <ul className="task-list" aria-label={formatDay(day, "full")}>
            {entries.map((task) => "canReopen" in task ? (
              <li className="history-row project-history-row" key={`project:${task.id}`}
                id={`log-project-${task.id}`} tabIndex={-1}>
                <div>
                  <strong>{task.title}</strong>
                  <span className="task-status">{t("Project ·")} {task.status === "completed" ? t("Completed") : t("Canceled")}</span>
                </div>
                <button className="secondary" type="button" aria-label={format("Reopen {name}", { name: task.title })}
                  disabled={lifecycleBusy || !task.canReopen} onClick={(event) => void reopenProject(task, event.currentTarget)}>
                  {t("Reopen project")}
                </button>
                {!task.canReopen && <span className="task-status">{t("Restore from Archive first.")}</span>}
              </li>
            ) : (
              <li className="history-row" key={`task:${task.id}`} data-selected={selected.has(task.id)} onContextMenu={(event) => rowContextMenu(event, task)}>
                <div>
                  <button className="task-title" type="button" {...selectionControl(task)} id={`log-task-${task.id}`}>{task.title}</button>
                  <span className="task-status">{task.status === "completed" ? t("Completed") : t("Canceled")} · {activeDestination(task)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export function TrashPage({ history, lifecycleBusy, selected, selectionControl, confirmPurge, rowContextMenu, trashLocation }: HistoryTaskActions & {
  history: Task[];
  confirmPurge: (tasks: Task[], trigger: HTMLElement) => void;
  trashLocation: (task: Task) => { original: string; destination: string; unavailable: boolean };
}) {
  return (
    history.length === 0 ? <p className="empty">{t("Trash is empty.")}</p> : (
      <>
        <ActionDisclosure label={t("Trash actions")}>
          <button className="task-cancel" type="button" disabled={lifecycleBusy}
            onClick={(event) => confirmPurge(history, closeActionDisclosure(event.currentTarget))}>{t("Empty Trash")}</button>
        </ActionDisclosure>
        <ul className="task-list" aria-label={t("Trashed tasks")}>
          {history.map((task) => {
            const location = trashLocation(task);
            return <li className="history-row" key={task.id} data-selected={selected.has(task.id)} onContextMenu={(event) => rowContextMenu(event, task)}>
              <div>
                <button className="task-title" type="button" {...selectionControl(task)} id={`log-task-${task.id}`}>{task.title}</button>
                <div className="task-status">
                  {task.status !== "pending" && <>{task.status === "completed" ? t("Completed") : t("Canceled")} · </>}
                  {format("Originally in {name}", { name: location.original })}
                </div>
                <div className="task-status">
                  {format("Restores to {name}", { name: location.destination })}
                  {location.unavailable && <> · {t("Original location is unavailable")}</>}
                </div>
              </div>
            </li>;
          })}
        </ul>
      </>
    )
  );
}
