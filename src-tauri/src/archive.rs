use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::areas::{self, Area};
use crate::headings::{self, Heading};
use crate::inbox::{self, InboxStore, Task, with_connection};
use crate::projects::{self, Project};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ContainerKind {
    Area,
    Project,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArchivedItem {
    id: String,
    name: String,
    area_name: Option<String>,
    parent_archived: bool,
}

#[derive(Serialize)]
pub(crate) struct ArchivedContainers {
    areas: Vec<ArchivedItem>,
    projects: Vec<ArchivedItem>,
}

fn list(connection: &Connection) -> rusqlite::Result<ArchivedContainers> {
    let mut areas = connection.prepare(
        "SELECT id, name FROM areas WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, id",
    )?;
    let areas = areas
        .query_map([], |row| {
            Ok(ArchivedItem {
                id: row.get(0)?,
                name: row.get(1)?,
                area_name: None,
                parent_archived: false,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut projects = connection.prepare(
        "SELECT p.id, p.title, a.name, a.archived_at IS NOT NULL FROM projects p
         LEFT JOIN areas a ON a.id = p.area_id WHERE p.archived_at IS NOT NULL
         ORDER BY p.archived_at DESC, p.id",
    )?;
    let projects = projects
        .query_map([], |row| {
            Ok(ArchivedItem {
                id: row.get(0)?,
                name: row.get(1)?,
                area_name: row.get(2)?,
                parent_archived: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ArchivedContainers { areas, projects })
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct ImpactProject {
    id: String,
    title: String,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AreaArchiveImpact {
    area_name: String,
    projects: Vec<ImpactProject>,
    direct_task_ids: Vec<String>,
    project_task_ids: Vec<String>,
}

fn impact(connection: &Connection, id: &str) -> rusqlite::Result<Option<AreaArchiveImpact>> {
    let Some(area_name) = connection
        .query_row(
            "SELECT name FROM areas WHERE id = ?1 AND archived_at IS NULL",
            [id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
    else {
        return Ok(None);
    };

    let mut projects = connection.prepare(
        "SELECT id, title FROM active_projects WHERE area_id = ?1 ORDER BY position, id",
    )?;
    let projects = projects
        .query_map([id], |row| {
            Ok(ImpactProject {
                id: row.get(0)?,
                title: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut tasks = connection.prepare(
        "SELECT tasks.id, tasks.area_id IS NOT NULL FROM tasks
         WHERE status = 'pending' AND trashed_at IS NULL AND
             (area_id = ?1 OR project_id IN (SELECT id FROM active_projects WHERE area_id = ?1))
         ORDER BY tasks.id",
    )?;
    let mut direct_task_ids = Vec::new();
    let mut project_task_ids = Vec::new();
    for task in tasks.query_map([id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
    })? {
        let (id, direct) = task?;
        if direct {
            direct_task_ids.push(id);
        } else {
            project_task_ids.push(id);
        }
    }
    Ok(Some(AreaArchiveImpact {
        area_name,
        projects,
        direct_task_ids,
        project_task_ids,
    }))
}

#[derive(Serialize)]
pub(crate) struct Workspace {
    areas: Vec<Area>,
    projects: Vec<Project>,
    tasks: Vec<Task>,
    headings: Vec<Heading>,
    archived: ArchivedContainers,
}

impl Workspace {
    fn read(connection: &Connection) -> rusqlite::Result<Self> {
        Ok(Self {
            areas: areas::read(connection, false)?,
            projects: projects::read(connection, false)?,
            tasks: inbox::read_active_tasks(connection, false)?,
            headings: headings::read(connection, false)?,
            archived: list(connection)?,
        })
    }
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum ArchiveResult {
    Applied { workspace: Workspace },
    Changed { impact: AreaArchiveImpact },
}

fn archive(
    connection: &Connection,
    kind: ContainerKind,
    id: &str,
    expected: Option<&AreaArchiveImpact>,
) -> rusqlite::Result<ArchiveResult> {
    match kind {
        ContainerKind::Area => {
            if let Some(current) = impact(connection, id)? {
                if expected != Some(&current) {
                    return Ok(ArchiveResult::Changed { impact: current });
                }
                connection.execute(
                    "UPDATE areas SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?1",
                    [id],
                )?;
            } else {
                connection.query_row("SELECT 1 FROM areas WHERE id = ?1", [id], |_| Ok(()))?;
            }
        }
        ContainerKind::Project => {
            let updated = connection.execute(
                "UPDATE projects SET archived_at = coalesce(archived_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                 WHERE id = ?1 AND (archived_at IS NOT NULL OR id IN (SELECT id FROM active_projects))",
                [id],
            )?;
            if updated != 1 {
                return Err(rusqlite::Error::QueryReturnedNoRows);
            }
        }
    }
    Ok(ArchiveResult::Applied {
        workspace: Workspace::read(connection)?,
    })
}

fn restore(connection: &Connection, kind: ContainerKind, id: &str) -> rusqlite::Result<Workspace> {
    let sql = match kind {
        ContainerKind::Area => "UPDATE areas SET archived_at = NULL WHERE id = ?1",
        ContainerKind::Project => "UPDATE projects SET archived_at = NULL WHERE id = ?1 AND (
            area_id IS NULL OR EXISTS (SELECT 1 FROM areas WHERE id = projects.area_id AND archived_at IS NULL)
        )",
    };
    if connection.execute(sql, [id])? != 1 {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    Workspace::read(connection)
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
pub(crate) async fn preview_area_archive(
    store: State<'_, InboxStore>,
    id: String,
) -> Result<AreaArchiveImpact, String> {
    with_connection(store, move |connection| {
        let transaction = connection.transaction()?;
        let result = impact(&transaction, &id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
        transaction.commit()?;
        Ok(result)
    })
    .await
    .map_err(|_| "Couldn’t check the area. Try again.".into())
}

#[tauri::command]
pub(crate) async fn archive_container(
    store: State<'_, InboxStore>,
    kind: ContainerKind,
    id: String,
    expected: Option<AreaArchiveImpact>,
) -> Result<ArchiveResult, String> {
    with_connection(store, move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = archive(&transaction, kind, &id, expected.as_ref())?;
        transaction.commit()?;
        Ok(result)
    })
    .await
    .map_err(|_| "Couldn’t archive this item. Try again.".into())
}

#[tauri::command]
pub(crate) async fn restore_container(
    store: State<'_, InboxStore>,
    kind: ContainerKind,
    id: String,
) -> Result<Workspace, String> {
    with_connection(store, move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = restore(&transaction, kind, &id)?;
        transaction.commit()?;
        Ok(result)
    })
    .await
    .map_err(|_| "Couldn’t restore this item. Check that its area is active and try again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;

    #[test]
    fn stale_area_scope_requires_reconfirmation_and_restore_keeps_nested_state() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut connection = persistence::open(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO areas (id,name,position) VALUES ('area','Area',2);
             INSERT INTO projects (id,title,area_id,position,archived_at,paused) VALUES
                ('paused','Paused','area',4,NULL,1),
                ('archived','Archived','area',6,'old archive',0);
             INSERT INTO tasks (rowid,id,title,area_id,project_id) VALUES
                (11,'direct','Direct','area',NULL),
                (21,'nested','Nested',NULL,'paused'),
                (31,'hidden','Hidden',NULL,'archived'),
                (41,'history','History','area',NULL);
             UPDATE tasks SET status='completed', ended_at=created_at WHERE id='history';",
            )
            .unwrap();
        let original = impact(&connection, "area").unwrap().unwrap();
        assert_eq!(
            original
                .projects
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            ["paused"]
        );
        assert_eq!(original.direct_task_ids, ["direct"]);
        assert_eq!(original.project_task_ids, ["nested"]);
        connection.execute_batch(
            "DELETE FROM tasks WHERE id = 'direct';
             INSERT INTO tasks (rowid,id,title,area_id) VALUES (12,'replacement','Replacement','area');",
        ).unwrap();

        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let ArchiveResult::Changed { impact: refreshed } =
            archive(&transaction, ContainerKind::Area, "area", Some(&original)).unwrap()
        else {
            panic!("same count with different tasks must need reconfirmation");
        };
        assert_eq!(refreshed.direct_task_ids, ["replacement"]);
        assert_eq!(Workspace::read(&transaction).unwrap().areas.len(), 1);
        transaction.commit().unwrap();

        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let ArchiveResult::Applied { workspace } =
            archive(&transaction, ContainerKind::Area, "area", Some(&refreshed)).unwrap()
        else {
            panic!("valid preview should apply");
        };
        assert!(
            workspace.areas.is_empty()
                && workspace.projects.is_empty()
                && workspace.tasks.is_empty()
        );
        assert_eq!(workspace.archived.areas[0].id, "area");
        assert_eq!(workspace.archived.projects.len(), 1);
        assert!(workspace.archived.projects[0].parent_archived);
        assert!(restore(&transaction, ContainerKind::Project, "archived").is_err());
        transaction.commit().unwrap();
        drop(connection);

        let connection = persistence::open(&path).unwrap();
        let archived_at: String = connection
            .query_row("SELECT archived_at FROM areas WHERE id='area'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(matches!(
            archive(&connection, ContainerKind::Area, "area", Some(&refreshed)).unwrap(),
            ArchiveResult::Applied { .. }
        ));
        let repeat_at: String = connection
            .query_row("SELECT archived_at FROM areas WHERE id='area'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(archived_at, repeat_at);
        let restored = restore(&connection, ContainerKind::Area, "area").unwrap();
        assert_eq!(restored.areas[0].position, 2);
        assert_eq!(restored.projects.len(), 1);
        assert!(restored.projects[0].paused);
        assert!(!restored.archived.projects[0].parent_archived);
        assert_eq!(restored.tasks.len(), 2);
        let restored = restore(&connection, ContainerKind::Project, "archived").unwrap();
        assert_eq!(
            restored
                .projects
                .iter()
                .map(|p| p.position)
                .collect::<Vec<_>>(),
            [4, 6]
        );
        assert_eq!(restored.tasks.len(), 3);
        assert!(restored.archived.projects.is_empty());
    }
}
