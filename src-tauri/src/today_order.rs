use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::schedule::valid_date;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DayOrder {
    pub(crate) day: String,
    pub(crate) entries: Vec<String>,
}

pub(crate) fn read(connection: &Connection, day: &str) -> rusqlite::Result<Vec<String>> {
    connection
        .query_row(
            "SELECT entries FROM today_order WHERE day = ?1",
            [day],
            |row| parse(row.get(0)?),
        )
        .optional()
        .map(Option::unwrap_or_default)
}

pub(crate) fn all(connection: &Connection) -> rusqlite::Result<Vec<DayOrder>> {
    connection
        .prepare("SELECT day, entries FROM today_order ORDER BY day")?
        .query_map([], |row| {
            Ok(DayOrder {
                day: row.get(0)?,
                entries: parse(row.get(1)?)?,
            })
        })?
        .collect()
}

fn parse(raw: String) -> rusqlite::Result<Vec<String>> {
    let entries: Vec<String> =
        serde_json::from_str(&raw).map_err(|_| rusqlite::Error::InvalidQuery)?;
    if !well_formed(&entries) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(entries)
}

fn well_formed(entries: &[String]) -> bool {
    let mut seen = HashSet::new();
    entries.iter().all(|entry| {
        seen.insert(entry)
            && entry
                .split_once(':')
                .is_some_and(|(kind, id)| matches!(kind, "task" | "project") && !id.is_empty())
    })
}

pub(crate) fn write(
    connection: &Connection,
    day: &str,
    entries: &[String],
) -> rusqlite::Result<()> {
    if entries.is_empty() {
        connection.execute("DELETE FROM today_order WHERE day = ?1", [day])?;
    } else {
        let json = serde_json::to_string(entries).map_err(|_| rusqlite::Error::InvalidQuery)?;
        connection.execute(
            "INSERT INTO today_order (day, entries) VALUES (?1, ?2)
             ON CONFLICT(day) DO UPDATE SET entries = excluded.entries",
            params![day, json],
        )?;
    }
    Ok(())
}

pub(crate) fn reorder(
    connection: &Connection,
    day: &str,
    expected: &[String],
    entries: &[String],
) -> rusqlite::Result<Vec<String>> {
    let date_valid: bool =
        connection.query_row(&format!("SELECT {}", valid_date("?1")), [day], |row| {
            row.get(0)
        })?;
    if !date_valid || !well_formed(entries) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    let current = read(connection, day)?;
    if current == entries {
        return Ok(current);
    }
    if current != expected {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    let mut task = connection.prepare(
        "SELECT 1 FROM tasks WHERE id = ?1 AND status = 'pending' AND trashed_at IS NULL
         AND (area_id IS NULL OR area_id IN (SELECT id FROM areas WHERE archived_at IS NULL))
         AND (project_id IS NULL OR project_id IN (SELECT id FROM active_projects))",
    )?;
    let mut project = connection.prepare("SELECT 1 FROM active_projects WHERE id = ?1")?;
    for entry in entries {
        let (kind, id) = entry.split_once(':').ok_or(rusqlite::Error::InvalidQuery)?;
        let active = if kind == "task" {
            task.exists([id])?
        } else {
            project.exists([id])?
        };
        if !active {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
    }
    write(connection, day, entries)?;
    Ok(entries.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;
    use crate::task_history::{Direction, TaskHistory};

    #[test]
    fn day_order_replays_and_survives_restart_without_writing_container_positions() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut connection = persistence::open(&path).unwrap();
        connection.execute_batch(
            "INSERT INTO projects (id, title, position) VALUES ('p', 'Project', 7);
             INSERT INTO tasks (id, title, project_id, position) VALUES ('a', 'First', 'p', 11), ('b', 'Second', 'p', 12);",
        ).unwrap();
        let day = "2028-02-29";
        let entries = ["task:a", "task:b", "project:p"].map(str::to_owned);
        let reversed = ["task:b", "task:a", "project:p"].map(str::to_owned);
        let mut history = TaskHistory::default();
        history
            .record_today_order(&mut connection, day, None, |db| {
                reorder(db, day, &[], &entries)
            })
            .unwrap();
        let changed = history
            .record_today_order(&mut connection, day, None, |db| {
                reorder(db, day, &entries, &reversed)
            })
            .unwrap();
        assert!(reorder(&connection, day, &[], &entries).is_err());
        assert!(reorder(&connection, "2029-02-29", &[], &entries).is_err());
        assert!(reorder(&connection, "2028-03-01", &[], &["task:missing".into()]).is_err());
        let undone = history
            .replay(
                &mut connection,
                Direction::Undo,
                changed.history.revision,
                |db| read(db, day),
            )
            .unwrap();
        assert_eq!(read(&connection, day).unwrap(), entries);
        history
            .replay(
                &mut connection,
                Direction::Redo,
                undone.history.revision,
                |db| read(db, day),
            )
            .unwrap();
        assert!(read(&connection, "2028-03-01").unwrap().is_empty());
        drop(connection);
        let connection = persistence::open(&path).unwrap();
        assert_eq!(read(&connection, day).unwrap(), reversed);
        assert_eq!(
            connection
                .query_row("SELECT position FROM tasks WHERE id = 'a'", [], |row| row
                    .get::<_, i64>(
                    0
                ))
                .unwrap(),
            11
        );
        assert_eq!(
            connection
                .query_row("SELECT position FROM projects WHERE id = 'p'", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            7
        );
    }
}
