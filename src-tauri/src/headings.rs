use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::adjacent_order::{MoveDirection, adjacent_swap};
use crate::inbox::{InboxStore, with_connection};
use crate::task_history::WriteResult;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Heading {
    pub(crate) id: String,
    pub(crate) project_id: String,
    pub(crate) title: String,
    pub(crate) position: i64,
}

impl Heading {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            project_id: row.get(1)?,
            title: row.get(2)?,
            position: row.get(3)?,
        })
    }

    pub(crate) fn get(connection: &Connection, id: &str) -> rusqlite::Result<Option<Self>> {
        connection
            .query_row(
                "SELECT id, project_id, title, position FROM headings WHERE id = ?1",
                [id],
                Self::from_row,
            )
            .optional()
    }

    pub(crate) fn insert(&self, connection: &Connection) -> rusqlite::Result<()> {
        connection.execute(
            "INSERT INTO headings (id, project_id, title, position) VALUES (?1, ?2, ?3, ?4)",
            params![self.id, self.project_id, self.title, self.position],
        )?;
        Ok(())
    }
}

pub(crate) fn read(
    connection: &Connection,
    include_inactive: bool,
) -> rusqlite::Result<Vec<Heading>> {
    let mut statement = connection.prepare(
        "SELECT id, project_id, title, position FROM headings
         WHERE ?1 OR project_id IN (SELECT id FROM active_projects) ORDER BY project_id, position, id",
    )?;
    statement
        .query_map([include_inactive], Heading::from_row)?
        .collect()
}

fn create(
    connection: &Connection,
    project_id: &str,
    id: &str,
    title: &str,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO headings (id, project_id, title, position)
         SELECT ?1, ?2, ?3, (SELECT coalesce(max(position), -1) + 1 FROM headings WHERE project_id = ?2)
         WHERE ?2 IN (SELECT id FROM active_projects) ON CONFLICT(id) DO NOTHING",
        params![id, project_id, title],
    )?;
    connection.query_row(
        "SELECT 1 FROM headings WHERE id = ?1 AND project_id = ?2
        AND project_id IN (SELECT id FROM active_projects)",
        params![id, project_id],
        |_| Ok(()),
    )
}

fn rename(connection: &Connection, id: &str, title: &str) -> rusqlite::Result<()> {
    if connection.execute(
        "UPDATE headings SET title = ?2 WHERE id = ?1
        AND project_id IN (SELECT id FROM active_projects)",
        params![id, title],
    )? != 1
    {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    Ok(())
}

fn reorder(
    connection: &Connection,
    id: &str,
    neighbor: &str,
    direction: MoveDirection,
) -> rusqlite::Result<()> {
    let project_id: String = connection.query_row(
        "SELECT project_id FROM headings WHERE id = ?1 AND project_id IN (SELECT id FROM active_projects)",
        [id], |row| row.get(0),
    )?;
    let mut statement = connection.prepare(
        "SELECT id, project_id, title, position FROM headings WHERE project_id = ?1 ORDER BY position, id",
    )?;
    let headings = statement
        .query_map([project_id], Heading::from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let Some((first, second)) = adjacent_swap(
        headings.iter().map(|heading| heading.id.as_str()),
        id,
        neighbor,
        direction,
    )?
    else {
        return Ok(());
    };
    connection.execute(
        "UPDATE headings SET position = CASE id WHEN ?1 THEN ?4 ELSE ?3 END WHERE id IN (?1, ?2)",
        params![
            id,
            neighbor,
            headings[first].position,
            headings[second].position
        ],
    )?;
    Ok(())
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeleteImpact {
    pub(crate) title: String,
    pub(crate) task_ids: Vec<String>,
}

pub(crate) fn impact(connection: &Connection, id: &str) -> rusqlite::Result<DeleteImpact> {
    let title = connection.query_row(
        "SELECT title FROM headings WHERE id = ?1 AND project_id IN (SELECT id FROM active_projects)",
        [id], |row| row.get(0),
    )?;
    let mut statement =
        connection.prepare("SELECT id FROM tasks WHERE heading_id = ?1 ORDER BY id")?;
    let task_ids = statement
        .query_map([id], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(DeleteImpact { title, task_ids })
}

async fn write(
    store: State<'_, InboxStore>,
    operation: impl FnOnce(&Connection) -> rusqlite::Result<()> + Send + 'static,
) -> Result<WriteResult<Vec<Heading>>, String> {
    crate::inbox::edit_headings(store, operation)
        .await
        .map_err(|_| "Couldn’t save the heading. Try again.".into())
}

fn validate_title(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("Enter a heading title.".into());
    }
    Ok(title.to_owned())
}

#[tauri::command]
pub(crate) async fn list_headings(store: State<'_, InboxStore>) -> Result<Vec<Heading>, String> {
    with_connection(store, |connection| read(connection, false)).await
}

#[tauri::command]
pub(crate) async fn create_heading(
    store: State<'_, InboxStore>,
    project_id: String,
    request_id: String,
    title: String,
) -> Result<WriteResult<Vec<Heading>>, String> {
    let id = Uuid::parse_str(&request_id)
        .map_err(|_| "Invalid heading request.")?
        .to_string();
    let title = validate_title(&title)?;
    write(store, move |connection| {
        create(connection, &project_id, &id, &title)
    })
    .await
}

#[tauri::command]
pub(crate) async fn rename_heading(
    store: State<'_, InboxStore>,
    id: String,
    title: String,
) -> Result<WriteResult<Vec<Heading>>, String> {
    let title = validate_title(&title)?;
    write(store, move |connection| rename(connection, &id, &title)).await
}

#[tauri::command]
pub(crate) async fn move_heading(
    store: State<'_, InboxStore>,
    id: String,
    neighbor: String,
    direction: MoveDirection,
) -> Result<WriteResult<Vec<Heading>>, String> {
    write(store, move |connection| {
        reorder(connection, &id, &neighbor, direction)
    })
    .await
}

#[tauri::command]
pub(crate) async fn preview_heading_delete(
    store: State<'_, InboxStore>,
    id: String,
) -> Result<DeleteImpact, String> {
    with_connection(store, move |connection| {
        let transaction = connection.transaction()?;
        let result = impact(&transaction, &id)?;
        transaction.commit()?;
        Ok(result)
    })
    .await
    .map_err(|_| "Couldn’t check the heading. Try again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;

    #[test]
    fn creates_renames_and_reorders_headings_within_their_own_project() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let connection = persistence::open(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO projects (id,title,position) VALUES ('one','One',0),('two','Two',1);",
            )
            .unwrap();
        assert!(validate_title("　").is_err());
        create(
            &connection,
            "one",
            "first",
            &validate_title(" 计划 ").unwrap(),
        )
        .unwrap();
        create(&connection, "one", "second", "Review").unwrap();
        create(&connection, "two", "other", "Other").unwrap();
        create(&connection, "one", "first", "Duplicate").unwrap();
        assert!(create(&connection, "two", "first", "Conflicting request").is_err());
        assert!(reorder(&connection, "first", "other", MoveDirection::Down).is_err());
        rename(&connection, "first", "计划表").unwrap();
        reorder(&connection, "first", "second", MoveDirection::Down).unwrap();
        reorder(&connection, "first", "second", MoveDirection::Down).unwrap();
        drop(connection);

        let connection = persistence::open(&path).unwrap();
        let actual = read(&connection, false)
            .unwrap()
            .into_iter()
            .map(|heading| (heading.id, heading.title))
            .collect::<Vec<_>>();
        assert_eq!(
            actual,
            [
                ("second".into(), "Review".into()),
                ("first".into(), "计划表".into()),
                ("other".into(), "Other".into())
            ]
        );
    }
}
