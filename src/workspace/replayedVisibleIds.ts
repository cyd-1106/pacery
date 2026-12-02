import { projectWorkspace } from "./workspaceProjection.ts";
import type { Task } from "../features/tasks/task";
import type { View } from "./views";
import type { TaskProjection } from "./workspaceTypes";

export function replayedVisibleIds(
  view: View, tasks: Task[], projection: TaskProjection, context: Parameters<typeof projectWorkspace>[0],
) {
  const projectId = view.startsWith("project:") ? view.slice(8) : null;
  return projectWorkspace({
    ...context,
    view,
    tasks,
    projects: projection.projects,
    projectId,
    hasProject: projection.projects.some(({ id }) => id === projectId),
    projectHeadings: projection.headings.filter(({ projectId: owner }) => owner === projectId),
    areaId: view.startsWith("area:") ? view.slice(5) : null,
    tagId: view.startsWith("tag:") ? view.slice(4) : null,
    activeView: view !== "logbook" && view !== "trash" && view !== "archive",
    history: projection.archive ?? [],
    projectHistory: projection.projectHistory ?? [],
  }).visibleIds;
}
