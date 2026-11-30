use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::areas::{MoveDirection, adjacent_swap};
use crate::inbox::{InboxStore, with_connection};
use crate::persistence::{
    PROJECT_LIFECYCLE_SCHEMA_VERSION, PROJECT_PAUSE_SCHEMA_VERSION, SCHEMA_VERSION,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Project {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) notes: String,
    pub(crate) area_id: Option<String>,
    pub(crate) position: i64,
    pub(crate) archived_at: Option<String>,
    pub(crate) paused: bool,
    pub(crate) status: String,
    pub(crate) ended_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) progress: Option<ProjectProgress>,
}

#[derive(Serialize)]
pub(crate) struct ProjectProgress {
    pub(crate) completed: i64,
    pub(crate) total: i64,
}

pub(crate) fn read(
    connection: &Connection,
    include_archived: bool,
) -> rusqlite::Result<Vec<Project>> {
    read_records(connection, include_archived, SCHEMA_VERSION)
}

pub(crate) fn read_backup(connection: &Connection, version: i32) -> rusqlite::Result<Vec<Project>> {
    read_records(connection, true, version)
}

fn read_records(
    connection: &Connection,
    include_archived: bool,
    version: i32,
) -> rusqlite::Result<Vec<Project>> {
    let table = if include_archived {
        "projects"
    } else {
        "active_projects"
    };
    let pause_column = if version >= PROJECT_PAUSE_SCHEMA_VERSION {
        "paused"
    } else {
        "0"
    };
    let lifecycle_columns = if version >= PROJECT_LIFECYCLE_SCHEMA_VERSION {
        "status, ended_at"
    } else {
        "'pending', NULL"
    };
    let progress_columns = if include_archived {
        "NULL, NULL"
    } else {
        "(SELECT count(*) FROM tasks WHERE project_id = container.id AND trashed_at IS NULL AND status = 'completed'),
         (SELECT count(*) FROM tasks WHERE project_id = container.id AND trashed_at IS NULL AND status IN ('pending', 'completed'))"
    };
    let mut statement = connection.prepare(&format!(
        "SELECT id, title, notes, area_id, position, archived_at, {pause_column}, {lifecycle_columns}, {progress_columns}
         FROM {table} AS container ORDER BY position, id",
    ))?;
    statement
        .query_map([], |row| {
            let progress = if include_archived {
                None
            } else {
                Some(ProjectProgress {
                    completed: row.get(9)?,
                    total: row.get(10)?,
                })
            };
            Ok(Project {
                id: row.get(0)?,
                title: row.get(1)?,
                notes: row.get(2)?,
                area_id: row.get(3)?,
                position: row.get(4)?,
                archived_at: row.get(5)?,
                paused: row.get(6)?,
                status: row.get(7)?,
                ended_at: row.get(8)?,
                progress,
            })
        })?
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectDetails {
    title: String,
    notes: String,
    area_id: Option<String>,
}

impl ProjectDetails {
    fn validate(mut self) -> Result<Self, String> {
        self.title = self.title.trim().to_owned();
        if self.title.is_empty() {
            return Err("Enter a project title.".into());
        }
        Ok(self)
    }
}

fn create(connection: &Connection, id: &str, details: &ProjectDetails) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO projects (id, title, notes, area_id, position)
         SELECT ?1, ?2, ?3, ?4, (SELECT coalesce(max(position), -1) + 1 FROM projects WHERE area_id IS ?4)
         WHERE ?4 IS NULL OR EXISTS (SELECT 1 FROM areas WHERE id = ?4 AND archived_at IS NULL)
         ON CONFLICT(id) DO NOTHING",
        params![id, details.title, details.notes, details.area_id],
    )?;
    connection.query_row("SELECT 1 FROM active_projects WHERE id = ?1", [id], |_| {
        Ok(())
    })
}

fn edit(connection: &Connection, id: &str, details: &ProjectDetails) -> rusqlite::Result<()> {
    let count = connection.execute(
        "UPDATE projects SET title = ?2, notes = ?3,
            position = CASE WHEN area_id IS ?4 THEN position ELSE
                (SELECT coalesce(max(position), -1) + 1 FROM projects WHERE area_id IS ?4) END,
            area_id = ?4
         WHERE id = ?1 AND id IN (SELECT id FROM active_projects)
         AND (?4 IS NULL OR EXISTS (SELECT 1 FROM areas WHERE id = ?4 AND archived_at IS NULL))",
        params![id, details.title, details.notes, details.area_id],
    )?;
    if count == 1 {
        Ok(())
    } else {
        Err(rusqlite::Error::QueryReturnedNoRows)
    }
}

fn reorder(
    connection: &Connection,
    id: &str,
    neighbor: &str,
    direction: MoveDirection,
) -> rusqlite::Result<()> {
    let area_id: Option<String> = connection.query_row(
        "SELECT area_id FROM active_projects WHERE id = ?1",
        [id],
        |row| row.get(0),
    )?;
    let siblings: Vec<_> = read(connection, false)?
        .into_iter()
        .filter(|project| project.area_id == area_id)
        .collect();
    let Some((first, second)) = adjacent_swap(
        siblings.iter().map(|project| project.id.as_str()),
        id,
        neighbor,
        direction,
    )?
    else {
        return Ok(());
    };
    connection.execute(
        "UPDATE projects SET position = CASE id WHEN ?1 THEN ?4 ELSE ?3 END WHERE id IN (?1, ?2)",
        params![
            id,
            neighbor,
            siblings[first].position,
            siblings[second].position
        ],
    )?;
    Ok(())
}

async fn write(
    store: State<'_, InboxStore>,
    operation: impl FnOnce(&Connection) -> rusqlite::Result<()> + Send + 'static,
    error: &'static str,
) -> Result<Vec<Project>, String> {
    with_connection(store, move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        operation(&transaction)?;
        let projects = read(&transaction, false)?;
        transaction.commit()?;
        Ok(projects)
    })
    .await
    .map_err(|_| error.into())
}

fn set_paused(connection: &Connection, id: &str, paused: bool) -> rusqlite::Result<()> {
    let count = connection.execute(
        "UPDATE projects SET paused = ?2 WHERE id = ?1 AND id IN (SELECT id FROM active_projects)",
        params![id, paused],
    )?;
    if count == 1 {
        Ok(())
    } else {
        Err(rusqlite::Error::QueryReturnedNoRows)
    }
}

#[tauri::command]
pub(crate) async fn set_project_paused(
    store: State<'_, InboxStore>,
    id: String,
    paused: bool,
) -> Result<Vec<Project>, String> {
    write(
        store,
        move |connection| set_paused(connection, &id, paused),
        if paused {
            "Couldn’t pause the project. Try again."
        } else {
            "Couldn’t resume the project. Try again."
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn list_projects(store: State<'_, InboxStore>) -> Result<Vec<Project>, String> {
    with_connection(store, |connection| read(connection, false)).await
}

#[tauri::command]
pub(crate) async fn create_project(
    store: State<'_, InboxStore>,
    request_id: String,
    details: ProjectDetails,
) -> Result<Vec<Project>, String> {
    let id = Uuid::parse_str(&request_id)
        .map_err(|_| "Invalid project request.")?
        .to_string();
    let details = details.validate()?;
    write(
        store,
        move |connection| create(connection, &id, &details),
        "Couldn’t create the project. Try again.",
    )
    .await
}

#[tauri::command]
pub(crate) async fn edit_project(
    store: State<'_, InboxStore>,
    id: String,
    details: ProjectDetails,
) -> Result<Vec<Project>, String> {
    let details = details.validate()?;
    write(
        store,
        move |connection| edit(connection, &id, &details),
        "Couldn’t save the project. Try again.",
    )
    .await
}

#[tauri::command]
pub(crate) async fn move_project(
    store: State<'_, InboxStore>,
    id: String,
    neighbor: String,
    direction: MoveDirection,
) -> Result<Vec<Project>, String> {
    write(
        store,
        move |connection| reorder(connection, &id, &neighbor, direction),
        "Couldn’t reorder projects. Try again.",
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;

    fn details(title: &str, area: Option<&str>) -> ProjectDetails {
        ProjectDetails {
            title: title.into(),
            notes: "第一行\nSecond line".into(),
            area_id: area.map(str::to_owned),
        }
    }

    #[test]
    fn creates_reorders_and_moves_projects_without_rewriting_tasks() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let connection = persistence::open(&path).unwrap();
        connection.execute_batch(
            "INSERT INTO areas (id, name, position) VALUES ('work', 'Work', 0), ('home', 'Home', 1);",
        ).unwrap();
        assert!(details("　 ", None).validate().is_err());
        create(
            &connection,
            "one",
            &details(" 计划 ", Some("work")).validate().unwrap(),
        )
        .unwrap();
        create(&connection, "two", &details("Two", Some("work"))).unwrap();
        create(&connection, "three", &details("Three", Some("home"))).unwrap();
        create(&connection, "unassigned", &details("Unassigned", None)).unwrap();
        create(&connection, "one", &details("Retry", Some("home"))).unwrap();
        assert!(
            create(
                &connection,
                "missing",
                &details("Bad destination", Some("missing"))
            )
            .is_err()
        );
        assert!(reorder(&connection, "one", "three", MoveDirection::Down).is_err());
        reorder(&connection, "one", "two", MoveDirection::Down).unwrap();
        reorder(&connection, "one", "two", MoveDirection::Down).unwrap();
        let siblings = read(&connection, false)
            .unwrap()
            .into_iter()
            .filter(|project| project.area_id.as_deref() == Some("work"))
            .map(|project| (project.id, project.title))
            .collect::<Vec<_>>();
        assert_eq!(
            siblings,
            [("two".into(), "Two".into()), ("one".into(), "计划".into())]
        );
        connection
            .execute_batch(
                "INSERT INTO tasks (rowid, id, title, project_id) VALUES
              (11, 'child-one', 'First', 'one'), (17, 'child-two', 'Second', 'one');",
            )
            .unwrap();
        assert!(edit(&connection, "one", &details("Rejected", Some("missing"))).is_err());
        edit(&connection, "one", &details("Moved", Some("home"))).unwrap();
        edit(&connection, "one", &details("Moved", Some("home"))).unwrap();
        drop(connection);

        let connection = persistence::open(&path).unwrap();
        let projects = read(&connection, false).unwrap();
        let home: Vec<_> = projects
            .iter()
            .filter(|project| project.area_id.as_deref() == Some("home"))
            .collect();
        assert_eq!(
            home.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(),
            ["three", "one"]
        );
        assert_eq!(
            (
                home[1].title.as_str(),
                home[1].notes.as_str(),
                home[1].position
            ),
            ("Moved", "第一行\nSecond line", 1)
        );
        let children: Vec<(i64, String)> = connection
            .prepare("SELECT rowid, id FROM tasks WHERE project_id = 'one' ORDER BY rowid")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            children,
            [(11, "child-one".into()), (17, "child-two".into())]
        );
    }
}
