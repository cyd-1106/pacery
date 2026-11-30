use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::inbox::{InboxStore, with_connection};

#[derive(Serialize)]
pub(crate) struct Area {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) position: i64,
    #[serde(rename = "archivedAt")]
    pub(crate) archived_at: Option<String>,
}

pub(crate) fn read(connection: &Connection, include_archived: bool) -> rusqlite::Result<Vec<Area>> {
    let mut statement = connection.prepare(
        "SELECT id, name, position, archived_at FROM areas
         WHERE ?1 OR archived_at IS NULL ORDER BY position, id",
    )?;
    statement
        .query_map([include_archived], |row| {
            Ok(Area {
                id: row.get(0)?,
                name: row.get(1)?,
                position: row.get(2)?,
                archived_at: row.get(3)?,
            })
        })?
        .collect()
}

fn create(connection: &Connection, id: &str, name: &str) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO areas (id, name, position)
         SELECT ?1, ?2, coalesce(max(position), -1) + 1 FROM areas WHERE true
         ON CONFLICT(id) DO NOTHING",
        params![id, name],
    )?;
    Ok(())
}

fn rename(connection: &Connection, id: &str, name: &str) -> rusqlite::Result<()> {
    let count = connection.execute(
        "UPDATE areas SET name = ?2 WHERE id = ?1 AND archived_at IS NULL",
        params![id, name],
    )?;
    if count == 1 {
        Ok(())
    } else {
        Err(rusqlite::Error::QueryReturnedNoRows)
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MoveDirection {
    Up,
    Down,
}

pub(crate) fn adjacent_swap<'a>(
    ids: impl Iterator<Item = &'a str>,
    id: &str,
    neighbor: &str,
    direction: MoveDirection,
) -> rusqlite::Result<Option<(usize, usize)>> {
    let ids: Vec<_> = ids.collect();
    let index = ids
        .iter()
        .position(|item| *item == id)
        .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let other = ids
        .iter()
        .position(|item| *item == neighbor)
        .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let (before, after) = match direction {
        MoveDirection::Up => (
            other.checked_add(1) == Some(index),
            index.checked_add(1) == Some(other),
        ),
        MoveDirection::Down => (
            index.checked_add(1) == Some(other),
            other.checked_add(1) == Some(index),
        ),
    };
    if after {
        return Ok(None);
    }
    if !before {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    Ok(Some((index, other)))
}

fn reorder(
    connection: &Connection,
    id: &str,
    neighbor: &str,
    direction: MoveDirection,
) -> rusqlite::Result<()> {
    let areas = read(connection, false)?;
    let Some((index, other)) = adjacent_swap(
        areas.iter().map(|area| area.id.as_str()),
        id,
        neighbor,
        direction,
    )?
    else {
        return Ok(());
    };
    connection.execute(
        "UPDATE areas SET position = CASE id WHEN ?1 THEN ?4 ELSE ?3 END WHERE id IN (?1, ?2)",
        params![id, neighbor, areas[index].position, areas[other].position],
    )?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn list_areas(store: State<'_, InboxStore>) -> Result<Vec<Area>, String> {
    with_connection(store, |connection| read(connection, false)).await
}

fn area_name(name: String) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter an area name.".into());
    }
    Ok(name.to_owned())
}

#[tauri::command]
pub(crate) async fn create_area(
    store: State<'_, InboxStore>,
    request_id: String,
    name: String,
) -> Result<Vec<Area>, String> {
    let id = Uuid::parse_str(&request_id)
        .map_err(|_| "Invalid area request.")?
        .to_string();
    let name = area_name(name)?;
    with_connection(store, move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        create(&transaction, &id, &name)?;
        let areas = read(&transaction, false)?;
        transaction.commit()?;
        Ok(areas)
    })
    .await
    .map_err(|_| "Couldn’t create the area. Try again.".into())
}

#[tauri::command]
pub(crate) async fn rename_area(
    store: State<'_, InboxStore>,
    id: String,
    name: String,
) -> Result<Vec<Area>, String> {
    let name = area_name(name)?;
    with_connection(store, move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        rename(&transaction, &id, &name)?;
        let areas = read(&transaction, false)?;
        transaction.commit()?;
        Ok(areas)
    })
    .await
    .map_err(|_| "Couldn’t rename the area. Try again.".into())
}

#[tauri::command]
pub(crate) async fn move_area(
    store: State<'_, InboxStore>,
    id: String,
    neighbor: String,
    direction: MoveDirection,
) -> Result<Vec<Area>, String> {
    with_connection(store, move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        reorder(&transaction, &id, &neighbor, direction)?;
        let areas = read(&transaction, false)?;
        transaction.commit()?;
        Ok(areas)
    })
    .await
    .map_err(|_| "Couldn’t reorder areas. Try again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;

    #[test]
    fn creates_renames_and_reorders_stable_areas_idempotently_across_reopen() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let connection = persistence::open(&path).unwrap();
        assert!(area_name("　 ".into()).is_err());
        create(&connection, "first", &area_name(" 工作 ".into()).unwrap()).unwrap();
        create(&connection, "second", "Personal").unwrap();
        create(&connection, "third", "Archived").unwrap();
        connection
            .execute(
                "UPDATE areas SET archived_at = 'archived' WHERE id = 'third'",
                [],
            )
            .unwrap();
        create(&connection, "first", "Duplicate request").unwrap();
        assert_eq!(read(&connection, false).unwrap()[0].name, "工作");
        rename(&connection, "first", "Renamed").unwrap();
        reorder(&connection, "first", "second", MoveDirection::Down).unwrap();
        reorder(&connection, "first", "second", MoveDirection::Down).unwrap();
        assert!(reorder(&connection, "first", "third", MoveDirection::Down).is_err());
        drop(connection);

        let connection = persistence::open(&path).unwrap();
        let active = read(&connection, false).unwrap();
        assert_eq!(
            active
                .iter()
                .map(|area| area.id.as_str())
                .collect::<Vec<_>>(),
            ["second", "first"]
        );
        assert_eq!(active[1].name, "Renamed");
        assert_eq!(read(&connection, true).unwrap().len(), 3);
    }
}
