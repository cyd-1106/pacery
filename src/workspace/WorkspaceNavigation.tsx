import type { Dispatch, MouseEvent, ReactNode, RefObject, SetStateAction } from "react";
import type { Area, Project } from "../features/organization/organization";
import { destinationKey } from "../features/tasks/taskDestinations";
import type { MoveOption } from "../features/tasks/taskDestinations";
import type { ShortcutStatus } from "../features/quick-entry/QuickEntryShortcut";
import { format, shortcut, t } from "../shared/i18n/locale";
import type { View } from "./views";
import type { LoadStatus } from "./workspaceTypes";

export function WorkspaceNavigation({
  compactNav, compactNavToggle, compactNavOpen, setCompactNavOpen, draggingOverNavigation, draggingTask, pageTitle,
  view, inboxCount, areas, areaStatus, areaId, expandedAreas, projects, projectStatus, moveOptions,
  findDisabled, quickEntryAvailable, quickEntryShortcut, navigate, openViewMenu, openQuickEntry, openShortcutSettings,
  toggleAreaProjects, projectLink, retryAreas, retryProjects,
}: {
  compactNav: RefObject<HTMLDivElement | null>; compactNavToggle: RefObject<HTMLButtonElement | null>;
  compactNavOpen: boolean; setCompactNavOpen: Dispatch<SetStateAction<boolean>>;
  draggingOverNavigation: boolean; draggingTask: boolean; pageTitle: string;
  view: View; inboxCount: number; areas: Area[]; areaStatus: LoadStatus; areaId: string | null;
  expandedAreas: Set<string>; projects: Project[]; projectStatus: LoadStatus; moveOptions: MoveOption[];
  findDisabled: boolean; quickEntryAvailable: boolean; quickEntryShortcut: ShortcutStatus | null;
  navigate: (event: MouseEvent<HTMLAnchorElement>, view: View) => void;
  openViewMenu: (trigger: HTMLButtonElement) => void; openQuickEntry: () => void;
  openShortcutSettings: (trigger: HTMLButtonElement) => void;
  toggleAreaProjects: (id: string) => void; projectLink: (project: Project, className: string) => ReactNode;
  retryAreas: () => void; retryProjects: () => void;
}) {
  return (
    <div ref={compactNav} className="workspace-nav" data-open={compactNavOpen || draggingOverNavigation || undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape" && compactNavOpen && compactNavToggle.current?.offsetWidth) {
          event.preventDefault();
          setCompactNavOpen(false);
          compactNavToggle.current.focus();
        }
      }}>
      <div className="compact-navigation">
        <span className="compact-view-title">{pageTitle}</span>
        <button type="button" id="compact-nav-toggle" ref={compactNavToggle}
          aria-expanded={Boolean(compactNavOpen || draggingOverNavigation)} aria-controls="workspace-sidebar" onClick={() => setCompactNavOpen((open) => !open)}>
          {compactNavOpen ? t("Close views") : t("Switch view")}
        </button>
      </div>
      <aside className="sidebar" id="workspace-sidebar">
        <div className="sidebar-shortcuts">
          <button type="button" className="nav-item view-menu-trigger" aria-keyshortcuts={shortcut("Shift+F")}
            disabled={findDisabled} onClick={(event) => openViewMenu(event.currentTarget)}>
            <span className="search-mark" aria-hidden="true" />
            <span>{t("Quick Find…")}</span>
            <kbd aria-hidden="true">{shortcut("Shift+F").startsWith("Meta") ? "⇧⌘F" : "Ctrl+⇧+F"}</kbd>
          </button>
          {quickEntryAvailable && <button type="button" className="nav-item sidebar-action"
            onClick={openQuickEntry}><span className="add-mark" aria-hidden="true" />{t("Quick Entry…")}</button>}
          {quickEntryShortcut && !quickEntryShortcut.registered && <div className="shortcut-conflict sidebar-conflict">
            <p role="status">{format("“{keys}” is unavailable.", { keys: quickEntryShortcut.accelerator })}</p>
            <button className="nav-item" type="button" onClick={(event) => openShortcutSettings(event.currentTarget)}>
              {t("Change Quick Entry Shortcut…")}
            </button>
          </div>}
        </div>
        <nav className="workspace-navigation" aria-label={t("Workspace")}>
          <a className="nav-item" href="#inbox" data-move-target="inbox"
            aria-current={view === "inbox" ? "page" : undefined} onClick={(event) => void navigate(event, "inbox")}>
            {t("Inbox")}
            {inboxCount > 0 && <span className="nav-count">{inboxCount}</span>}
          </a>
          <a className="nav-item" href="#today" aria-current={view === "today" ? "page" : undefined}
            onClick={(event) => void navigate(event, "today")}>{t("Today")}</a>
          <a className="nav-item" href="#upcoming" aria-current={view === "upcoming" ? "page" : undefined}
            onClick={(event) => void navigate(event, "upcoming")}>{t("Upcoming")}</a>
          <a className="nav-item" href="#anytime" data-move-target="standalone" aria-current={view === "anytime" ? "page" : undefined}
            onClick={(event) => void navigate(event, "anytime")}>{t("Anytime")}</a>
          <a className="nav-item" href="#someday" aria-current={view === "someday" ? "page" : undefined}
            onClick={(event) => void navigate(event, "someday")}>{t("Someday")}</a>
        </nav>
        <nav className="areas-navigation" aria-label={t("Areas")}>
          <h2>{t("Areas")}</h2>
          {areas.map((item) => {
            const children = projects.filter((project) => project.areaId === item.id);
            const expanded = expandedAreas.has(item.id);
            return <div className="sidebar-area" key={item.id}>
              <a className="nav-item" href={`#area:${item.id}`} data-move-target={destinationKey({ kind: "area", id: item.id })}
                aria-current={item.id === areaId ? "page" : undefined}
                onClick={(event) => navigate(event, `area:${item.id}`)}><span className="area-mark" aria-hidden="true" />{item.name}</a>
              {children.length > 0 && <button className="nav-item area-expander" type="button" aria-expanded={expanded}
                aria-controls={`area-project-nav-${item.id}`} aria-label={format("Projects in {name}", { name: item.name })}
                onClick={() => toggleAreaProjects(item.id)} />}
              {children.length > 0 && <div className="sidebar-area-projects" id={`area-project-nav-${item.id}`} hidden={!expanded}>
                {children.map((project) => projectLink(project, "nav-item"))}
              </div>}
            </div>;
          })}
          {areaStatus === "error" && (
            <button type="button" className="nav-item" onClick={retryAreas}>{t("Retry loading areas")}</button>
          )}
        </nav>
        <nav className="areas-navigation" aria-label={t("Unassigned projects")}>
          <h2>{t("Projects")}</h2>
          {projects.filter((item) => item.areaId === null).map((item) => projectLink(item, "nav-item"))}
          {projectStatus === "error" && (
            <button type="button" className="nav-item" onClick={retryProjects}>{t("Retry loading projects")}</button>
          )}
        </nav>
        {draggingTask && projects.length > 0 && <div className="drag-destinations" aria-label={t("Project drop destinations")}>
          <h2>{t("Drop on a project or heading")}</h2>
          {moveOptions.filter(({ destination }) => destination.kind === "project").map(({ destination, label }) => (
            <div className="nav-item" key={destinationKey(destination)} data-move-target={destinationKey(destination)}>{label}</div>
          ))}
        </div>}
        <nav className="history-navigation" aria-label={t("History")}>
          <a className="nav-item" href="#logbook" aria-current={view === "logbook" ? "page" : undefined} onClick={(event) => void navigate(event, "logbook")}>
            {t("Logbook")}
          </a>
          <a className="nav-item" href="#archive" aria-current={view === "archive" ? "page" : undefined}
            onClick={(event) => navigate(event, "archive")}>
            {t("Archive")}
          </a>
          <a className="nav-item" href="#trash" aria-current={view === "trash" ? "page" : undefined} onClick={(event) => void navigate(event, "trash")}>
            {t("Trash")}
          </a>
        </nav>
      </aside>
    </div>
  );
}
