import type { ComponentProps, KeyboardEventHandler, MouseEventHandler, PointerEventHandler, ReactNode } from "react";
import { checklistProgress } from "../../TaskReadPreview";
import { format, t } from "../../shared/i18n/locale";
import { formatDay } from "../scheduling/calendar";
import type { Task } from "../../workspace/workspaceProjection";

export function Deadline({ day, today }: { day: string; today: string }) {
  return <time className="task-deadline" dateTime={day} data-overdue={day < today || undefined}>
    {day < today ? t("Overdue") : t("Due")} {formatDay(day)}
  </time>;
}

export type TaskSelectionControl = Pick<ComponentProps<"button">, "tabIndex" | "aria-keyshortcuts" | "aria-pressed" | "onClick" | "onKeyDown">;

type Props = Pick<ComponentProps<"li">, "aria-posinset" | "aria-setsize"> & {
  "data-virtual-id"?: string;
  task: Task;
  today: string;
  selected: boolean;
  secondaryDay?: string;
  occurrence: boolean;
  path?: string;
  showPaused: boolean;
  moveTarget?: string;
  completeDisabled: boolean;
  selection: TaskSelectionControl;
  controls?: ReactNode;
  editor?: { title: ReactNode; details: ReactNode; onKeyDown: KeyboardEventHandler<HTMLLIElement> };
  onFocusOccurrence: () => void;
  onEdit: () => void;
  onComplete: MouseEventHandler<HTMLButtonElement>;
  onRead: MouseEventHandler<HTMLButtonElement>;
  onContextMenu: MouseEventHandler<HTMLLIElement>;
  onDrag?: PointerEventHandler<HTMLButtonElement>;
};

export function TaskRow({
  task, today, selected, secondaryDay, occurrence, path, showPaused, moveTarget, completeDisabled,
  selection, controls, editor, onFocusOccurrence, onEdit, onComplete, onRead, onContextMenu, onDrag,
  ...virtualAttributes
}: Props) {
  const suffix = secondaryDay ? `-${secondaryDay}` : "";
  const progress = task.checklist.length ? checklistProgress(task.checklist) : "";
  const contentSummary = [Boolean(task.notes.trim()) && t("Notes"), progress].filter(Boolean).join(" · ");
  return (
    <li {...virtualAttributes} data-selected={selected} data-move-row={task.id} onContextMenu={onContextMenu}
      onKeyDown={editor?.onKeyDown} data-move-title={task.title} data-move-target={moveTarget}>
      <div className="task-row" onDoubleClick={(event) => {
        if (editor || event.shiftKey || event.metaKey || event.ctrlKey || !(event.target instanceof Element)) return;
        if (event.target.closest("button, a")?.matches(":not(.task-title)")) return;
        onFocusOccurrence();
        onEdit();
      }}>
        <button className="complete-task" id={`lifecycle-${task.id}${suffix}`} type="button"
          aria-label={format("Complete {name}", { name: task.title })} disabled={completeDisabled} onClick={onComplete} />
        {editor ? editor.title : (
          <button className="task-title" type="button" {...selection} id={`edit-${task.id}${suffix}`}
            tabIndex={secondaryDay ? 0 : selection.tabIndex}
            onFocus={onFocusOccurrence}
            onClick={(event) => {
              onFocusOccurrence();
              selection.onClick?.(event);
            }}
            onPointerDown={onDrag}>
            {task.title}
          </button>
        )}
        {path !== undefined && <span className="task-source">{path}</span>}
        {contentSummary && <button type="button" className="secondary task-summary" aria-haspopup="dialog"
          aria-label={format("{content} for {name}", { content: contentSummary, name: task.title })}
          onClick={onRead}>{contentSummary}</button>}
        {showPaused && <span className="task-status">{task.paused ? t("Paused") : t("Project paused")}</span>}
        {!occurrence && task.deadline && <Deadline day={task.deadline} today={today} />}
        {controls}
      </div>
      {editor?.details}
    </li>
  );
}
