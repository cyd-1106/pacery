use rusqlite::{Connection, TransactionBehavior};
use serde::Serialize;
use tauri::State;

use crate::headings::{self, Heading};
use crate::inbox::{self, InboxStore, Task, with_connection};
use crate::projects::{self, Project};

#[derive(Serialize)]
struct ArchivedProject {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub(crate) struct ArchivedContainers {
    projects: Vec<ArchivedProject>,
}

fn list(connection: &Connection) -> rusqlite::Result<ArchivedContainers> {
    let mut projects = connection.prepare(
        "SELECT id, title FROM projects WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, id",
    )?;
    let projects = projects
        .query_map([], |row| {
            Ok(ArchivedProject {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ArchivedContainers { projects })
}

#[derive(Serialize)]
pub(crate) struct Workspace {
    projects: Vec<Project>,
    tasks: Vec<Task>,
    headings: Vec<Heading>,
    archived: ArchivedContainers,
}

impl Workspace {
    fn read(connection: &Connection) -> rusqlite::Result<Self> {
        Ok(Self {
            projects: projects::read(connection, false)?,
            tasks: inbox::read_active_tasks(connection, false)?,
            headings: headings::read(connection, false)?,
            archived: list(connection)?,
        })
    }
}

fn set_archived(connection: &Connection, id: &str, archived: bool) -> rusqlite::Result<Workspace> {
    let sql = if archived {
        "UPDATE projects SET archived_at = coalesce(archived_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         WHERE id = ?1 AND (archived_at IS NOT NULL OR id IN (SELECT id FROM active_projects))"
    } else {
        "UPDATE projects SET archived_at = NULL WHERE id = ?1"
    };
    if connection.execute(sql, [id])? != 1 {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    Workspace::read(connection)
}

async fn write(
    store: State<'_, InboxStore>,
    id: String,
    archived: bool,
) -> Result<Workspace, String> {
    with_connection(store, move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let workspace = set_archived(&transaction, &id, archived)?;
        transaction.commit()?;
        Ok(workspace)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_archived_containers(
    store: State<'_, InboxStore>,
) -> Result<ArchivedContainers, String> {
    with_connection(store, |connection| list(connection))
        .await
        .map_err(|_| "Couldn’t load the archive.".into())
}

#[tauri::command]
pub(crate) async fn archive_container(
    store: State<'_, InboxStore>,
    id: String,
) -> Result<Workspace, String> {
    write(store, id, true)
        .await
        .map_err(|_| "Couldn’t archive this item. Try again.".into())
}

#[tauri::command]
pub(crate) async fn restore_container(
    store: State<'_, InboxStore>,
    id: String,
) -> Result<Workspace, String> {
    write(store, id, false)
        .await
        .map_err(|_| "Couldn’t restore this item. Try again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_archive_is_idempotent_and_restore_keeps_tasks_and_pause_state() {
        let directory = tempfile::tempdir().unwrap();
        let connection =
            crate::persistence::open(&directory.path().join("workspace.sqlite3")).unwrap();
        connection.execute_batch(
            "INSERT INTO projects (id, title, position, paused) VALUES ('project', 'Project', 3, 1);
             INSERT INTO headings (id, project_id, title, position) VALUES ('heading', 'project', 'Heading', 0);
             INSERT INTO tasks (id, title, project_id, heading_id) VALUES ('task', 'Task', 'project', 'heading');",
        ).unwrap();
        let workspace = set_archived(&connection, "project", true).unwrap();
        assert!(
            workspace.projects.is_empty()
                && workspace.tasks.is_empty()
                && workspace.headings.is_empty()
        );
        assert_eq!(workspace.archived.projects[0].id, "project");
        let archived_at = || {
            connection
                .query_row(
                    "SELECT archived_at FROM projects WHERE id = 'project'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap()
        };
        let first = archived_at();
        set_archived(&connection, "project", true).unwrap();
        assert_eq!(first, archived_at());
        let workspace = set_archived(&connection, "project", false).unwrap();
        assert!(workspace.archived.projects.is_empty());
        assert!(workspace.projects[0].paused);
        assert_eq!(workspace.projects[0].position, 3);
        assert_eq!(workspace.tasks[0].heading_id.as_deref(), Some("heading"));
        assert_eq!(workspace.headings.len(), 1);
    }
}
