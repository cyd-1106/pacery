import type { CSSProperties } from "react";
import type { Project } from "../features/organization/organization";
import { format } from "../shared/i18n/locale";

const paths = {
  find: "M13 8.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Zm-1.3 3.2 3.8 3.8",
  inbox: "M2.5 10.5 5.2 5h7.6l2.7 5.5v3.7a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8v-3.7Zm0 0h4l1.2 1.7h2.6l1.2-1.7h4",
  today: "m9 2.5 2 4.1 4.5.6-3.2 3.2.7 4.5-4-2.1-4 2.1.7-4.5-3.2-3.2 4.5-.6L9 2.5Z",
  upcoming: "M4 4.5h10a1.2 1.2 0 0 1 1.2 1.2v8.6a1.2 1.2 0 0 1-1.2 1.2H4a1.2 1.2 0 0 1-1.2-1.2V5.7A1.2 1.2 0 0 1 4 4.5ZM6 2.8v3.4m6-3.4v3.4M2.8 8h12.4",
  anytime: "M15 9a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM9 5.5V9l2.3 1.4",
  someday: "M14 12.5A5.8 5.8 0 0 1 6.2 4a5.9 5.9 0 1 0 7.8 8.5Z",
  logbook: "M5 3h8.5v12H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 0v12m2.1-6.2 1.4 1.4 2.7-2.8",
  archive: "M3.5 7v6.7a1.3 1.3 0 0 0 1.3 1.3h8.4a1.3 1.3 0 0 0 1.3-1.3V7M2.5 4h13v3h-13zM7 10h4",
  trash: "M3.5 5h11M6.5 5V3.2h5V5m2 0-.6 9.4a.8.8 0 0 1-.8.8H5.9a.8.8 0 0 1-.8-.8L4.5 5m3 2.7v4.5m3-4.5v4.5",
};

export function NavigationIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="nav-icon" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.35"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function ProjectProgressIcon({ progress: { completed, total } }: { progress: Project["progress"] }) {
  const label = format("{done} of {total} tasks complete", { done: completed, total });
  const percent = total > 0 ? completed / total * 100 : 0;
  return <span className="nav-icon project-progress-icon" role="img" aria-label={label} title={label}
    style={{ "--project-progress": `${percent}%` } as CSSProperties} />;
}
