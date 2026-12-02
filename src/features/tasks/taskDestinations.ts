import { t } from "../../shared/i18n/locale";
import type { Task } from "./task";

export type Destination =
  | { kind: "inbox" }
  | { kind: "standalone" }
  | { kind: "project"; id: string; headingId: string | null };

export type MoveOption = { label: string; destination: Destination };

export function destinationKey(destination: Destination) {
  switch (destination.kind) {
    case "inbox": return "inbox";
    case "standalone": return "standalone";
    case "project": return `project:${destination.id}:${destination.headingId ?? ""}`;
  }
}

export function moveChoices(
  projects: { id: string; title: string }[],
  headings: { id: string; title: string; projectId: string }[],
): MoveOption[] {
  const headingsByProject = new Map<string, typeof headings>();
  for (const heading of headings) {
    const group = headingsByProject.get(heading.projectId);
    if (group) group.push(heading);
    else headingsByProject.set(heading.projectId, [heading]);
  }
  return [
    { label: t("Inbox"), destination: { kind: "inbox" } },
    { label: t("Standalone tasks"), destination: { kind: "standalone" } },
    ...projects.flatMap((item): MoveOption[] => {
      return [
        { label: `${item.title} / ${t("Ungrouped")}`, destination: { kind: "project", id: item.id, headingId: null } },
        ...(headingsByProject.get(item.id) ?? []).map((heading): MoveOption => ({
          label: `${item.title} / ${heading.title}`,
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
  return { kind: task.standalone ? "standalone" : "inbox" };
}
