import { t } from "../shared/i18n/locale";

export const viewTitle = {
  inbox: t("Inbox"), today: t("Today"), anytime: t("Anytime"), someday: t("Someday"), upcoming: t("Upcoming"),
  tomorrow: t("Tomorrow"), deadlines: t("Deadlines"), "all-projects": t("All Projects"),
  logbook: t("Logbook"), trash: t("Trash"), archive: t("Archive"),
};
export const viewChoices = (Object.keys(viewTitle) as (keyof typeof viewTitle)[]).map((id) => ({ id, title: viewTitle[id] }));

export function isBuiltIn(view: string): view is keyof typeof viewTitle {
  return Object.prototype.hasOwnProperty.call(viewTitle, view);
}

export type View = keyof typeof viewTitle | `area:${string}` | `project:${string}` | `tag:${string}`;
