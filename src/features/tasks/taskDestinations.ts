import { t } from "../../shared/i18n/locale";
import type { Task } from "./task";

export type Destination =
  | { kind: "inbox" }
  | { kind: "standalone" }
  | { kind: "area"; id: string }
  | { kind: "project"; id: string; headingId: string | null };

export type MoveOption = { label: string; destination: Destination };

export function destinationKey(destination: Destination) {
  switch (destination.kind) {
    case "inbox": return "inbox";
    case "standalone": return "standalone";
    case "area": return `area:${destination.id}`;
    case "project": return `project:${destination.id}:${destination.headingId ?? ""}`;
  }
}

export function moveChoices(
  areas: { id: string; name: string }[],
  projects: { id: string; title: string; areaId: string | null }[],
  headings: { id: string; title: string; projectId: string }[],
): MoveOption[] {
  const names = new Map(areas.map(({ id, name }) => [id, name]));
  const headingsByProject = new Map<string, typeof headings>();
  for (const heading of headings) {
    const group = headingsByProject.get(heading.projectId);
    if (group) group.push(heading);
    else headingsByProject.set(heading.projectId, [heading]);
  }
  return [
    { label: t("Inbox"), destination: { kind: "inbox" } },
    { label: t("Standalone tasks"), destination: { kind: "standalone" } },
    ...areas.map((item): MoveOption => ({ label: item.name, destination: { kind: "area", id: item.id } })),
    ...projects.flatMap((item): MoveOption[] => {
      const parent = item.areaId && names.get(item.areaId);
      const path = parent ? `${parent} / ${item.title}` : item.title;
      return [
        { label: `${path} / ${t("Ungrouped")}`, destination: { kind: "project", id: item.id, headingId: null } },
        ...(headingsByProject.get(item.id) ?? []).map((heading): MoveOption => ({
          label: `${path} / ${heading.title}`,
          destination: { kind: "project", id: item.id, headingId: heading.id },
        })),
      ];
    }),
  ];
}

const recentDestinationKey = "pacery.recentDestinations";

export function recentDestinationKeys(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(recentDestinationKey) ?? "[]");
    return Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function rememberDestination(destination: Destination) {
  const key = destinationKey(destination);
  try {
    localStorage.setItem(recentDestinationKey, JSON.stringify([key, ...recentDestinationKeys().filter((item) => item !== key)].slice(0, 5)));
  } catch {
    // The choice is still usable if recents cannot be stored.
  }
}

export function taskDestination(task: Task): Destination {
  if (task.projectId) return { kind: "project", id: task.projectId, headingId: task.headingId };
  if (task.areaId) return { kind: "area", id: task.areaId };
  return { kind: task.standalone ? "standalone" : "inbox" };
}
