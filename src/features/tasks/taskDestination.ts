import type { Destination } from "../../TaskMove";
import type { Task } from "../../workspace/workspaceProjection";

export function taskDestination(task: Task): Destination {
  if (task.projectId) return { kind: "project", id: task.projectId, headingId: task.headingId };
  if (task.areaId) return { kind: "area", id: task.areaId };
  return { kind: task.standalone ? "standalone" : "inbox" };
}
