import { t } from "../shared/i18n/locale";

const viewLabels = {
  inbox: "Inbox", today: "Today", anytime: "Anytime", someday: "Someday", upcoming: "Upcoming",
  tomorrow: "Tomorrow", deadlines: "Deadlines", "all-projects": "All Projects",
  logbook: "Logbook", trash: "Trash", archive: "Archive",
} as const;
export function viewTitle(id: keyof typeof viewLabels) {
  return t(viewLabels[id]);
}

export function viewChoices() {
  return Object.keys(viewLabels).filter(isBuiltIn).map((id) => ({ id, title: viewTitle(id) }));
}

export function isBuiltIn(view: string): view is keyof typeof viewLabels {
  return Object.prototype.hasOwnProperty.call(viewLabels, view);
}

export type View = keyof typeof viewLabels | `project:${string}` | `tag:${string}`;
