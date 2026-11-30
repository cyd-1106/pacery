use std::sync::{Arc, Mutex};

use rusqlite::{Connection, TransactionBehavior, params};
use serde::Serialize;
use tauri::State;
use uuid::Uuid;

pub(crate) struct InboxStore(pub Arc<Mutex<Connection>>);

#[derive(Serialize)]
pub(crate) struct Task {
    id: String,
    title: String,
    notes: String,
}

impl Task {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            title: row.get(1)?,
            notes: row.get(2)?,
        })
    }
}

async fn with_store<T: Send + 'static>(
    store: State<'_, InboxStore>,
    operation: impl FnOnce(&mut Connection) -> rusqlite::Result<T> + Send + 'static,
) -> Result<T, String> {
    let store = Arc::clone(&store.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut connection = store.lock().map_err(|_| "Inbox storage is unavailable")?;
        operation(&mut connection).map_err(|error| {
            eprintln!("Inbox database operation failed: {error}");
            "Inbox storage is unavailable".to_owned()
        })
    })
    .await
    .map_err(|_| "Inbox storage is unavailable")?
}

fn read_tasks(connection: &Connection) -> rusqlite::Result<Vec<Task>> {
    let mut statement =
        connection.prepare("SELECT id, title, notes FROM tasks ORDER BY rowid DESC")?;
    statement.query_map([], Task::read)?.collect()
}

fn capture(connection: &mut Connection, id: &str, title: &str) -> rusqlite::Result<Task> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    transaction.execute(
        "INSERT INTO tasks (id, title) VALUES (?1, ?2) ON CONFLICT(id) DO NOTHING",
        params![id, title],
    )?;
    let task = transaction.query_row(
        "SELECT id, title, notes FROM tasks WHERE id = ?1",
        [id],
        Task::read,
    )?;
    transaction.commit()?;
    Ok(task)
}

fn edit(connection: &Connection, id: &str, title: &str, notes: &str) -> rusqlite::Result<Task> {
    connection.query_row(
        "UPDATE tasks SET title = ?2, notes = ?3 WHERE id = ?1 RETURNING id, title, notes",
        params![id, title, notes],
        Task::read,
    )
}

fn task_title(title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("Enter a task title".into());
    }
    Ok(title.to_owned())
}

#[tauri::command]
pub(crate) async fn list_inbox(store: State<'_, InboxStore>) -> Result<Vec<Task>, String> {
    with_store(store, |connection| read_tasks(connection)).await
}

#[tauri::command]
pub(crate) async fn capture_task(
    store: State<'_, InboxStore>,
    request_id: String,
    title: String,
) -> Result<Task, String> {
    let id = Uuid::parse_str(&request_id)
        .map_err(|_| "Invalid task capture request")?
        .to_string();
    let title = task_title(&title)?;
    with_store(store, move |connection| capture(connection, &id, &title)).await
}

#[tauri::command]
pub(crate) async fn edit_task(
    store: State<'_, InboxStore>,
    id: String,
    title: String,
    notes: String,
) -> Result<Task, String> {
    let title = task_title(&title)?;
    with_store(store, move |connection| {
        edit(connection, &id, &title, &notes)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;

    #[test]
    fn repeated_capture_preserves_one_task_after_restart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        assert!(read_tasks(&store).unwrap().is_empty());
        capture(&mut store, "first", "寄样品").unwrap();
        capture(&mut store, "second", "Review notes").unwrap();
        drop(store);

        let mut reopened = persistence::open(&path).unwrap();
        let retry = capture(&mut reopened, "first", "寄样品").unwrap();
        assert_eq!(
            (retry.id.as_str(), retry.title.as_str()),
            ("first", "寄样品")
        );
        let tasks = read_tasks(&reopened).unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0].id, "second");
        assert_eq!(tasks[1].id, "first");
    }

    #[test]
    fn failed_write_leaves_no_row_and_can_be_retried() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = persistence::open(&directory.path().join("pacery.sqlite3")).unwrap();
        store
            .execute_batch("CREATE TRIGGER reject_capture BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'test failure'); END;")
            .unwrap();
        assert!(capture(&mut store, "first", "Capture").is_err());
        assert!(read_tasks(&store).unwrap().is_empty());
        store.execute_batch("DROP TRIGGER reject_capture;").unwrap();
        capture(&mut store, "first", "Capture").unwrap();
        assert_eq!(read_tasks(&store).unwrap().len(), 1);
    }

    #[test]
    fn edits_title_and_multiline_notes_without_moving_the_task() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        capture(&mut store, "first", "Draft").unwrap();
        capture(&mut store, "second", "Newer capture").unwrap();

        let notes = "第一行\nSecond line\nhttps://example.com";
        edit(&store, "first", "新标题", notes).unwrap();
        assert!(edit(&store, "missing", "No row", "").is_err());
        drop(store);

        let store = persistence::open(&path).unwrap();
        let tasks = read_tasks(&store).unwrap();
        assert_eq!(tasks[0].id, "second");
        assert_eq!(
            (
                tasks[1].id.as_str(),
                tasks[1].title.as_str(),
                tasks[1].notes.as_str()
            ),
            ("first", "新标题", notes)
        );
    }
}
