use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

pub(crate) struct InboxStore(pub Arc<Mutex<Connection>>);

#[derive(Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct ChecklistItem {
    id: String,
    text: String,
    done: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Task {
    id: String,
    title: String,
    notes: String,
    status: String,
    ended_at: Option<String>,
    trashed_at: Option<String>,
    checklist: Vec<ChecklistItem>,
}

impl Task {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            title: row.get(1)?,
            notes: row.get(2)?,
            status: row.get(3)?,
            ended_at: row.get(4)?,
            trashed_at: row.get(5)?,
            checklist: read_checklist(row, 6)?,
        })
    }
}

fn read_checklist(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<Vec<ChecklistItem>> {
    let raw: String = row.get(column)?;
    serde_json::from_str(&raw).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

fn validate_checklist(items: &mut [ChecklistItem]) -> Result<(), String> {
    let mut ids = HashSet::with_capacity(items.len());
    for item in items {
        item.id = Uuid::parse_str(&item.id)
            .map_err(|_| "Invalid checklist item ID")?
            .to_string();
        if !ids.insert(&item.id) {
            return Err("Duplicate checklist item ID".into());
        }
        item.text = item.text.trim().to_owned();
        if item.text.is_empty() {
            return Err("Enter text for each checklist item".into());
        }
    }
    Ok(())
}

fn write_checklist(
    connection: &mut Connection,
    id: &str,
    expected: &[ChecklistItem],
    items: &[ChecklistItem],
) -> rusqlite::Result<Task> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = transaction.query_row(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist FROM tasks
         WHERE id = ?1 AND status = 'pending' AND trashed_at IS NULL",
        [id],
        Task::read,
    )?;
    if current.checklist == items {
        return Ok(current);
    }
    if current.checklist != expected {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    let json = serde_json::to_string(items)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let updated = transaction.query_row(
        "UPDATE tasks SET checklist = ?2 WHERE id = ?1
         RETURNING id, title, notes, status, ended_at, trashed_at, checklist",
        params![id, json],
        Task::read,
    )?;
    transaction.commit()?;
    Ok(updated)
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
    let mut statement = connection.prepare(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist FROM tasks WHERE status = 'pending' AND trashed_at IS NULL ORDER BY rowid DESC",
    )?;
    statement.query_map([], Task::read)?.collect()
}

fn capture(connection: &mut Connection, id: &str, title: &str) -> rusqlite::Result<Task> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    transaction.execute(
        "INSERT INTO tasks (id, title)
         SELECT ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM purged_task_ids WHERE id = ?1)
         ON CONFLICT(id) DO NOTHING",
        params![id, title],
    )?;
    let task = transaction.query_row(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist FROM tasks WHERE id = ?1",
        [id],
        Task::read,
    )?;
    transaction.commit()?;
    Ok(task)
}

fn edit(connection: &Connection, id: &str, title: &str, notes: &str) -> rusqlite::Result<Task> {
    connection.query_row(
        "UPDATE tasks SET title = ?2, notes = ?3 WHERE id = ?1 AND status = 'pending' AND trashed_at IS NULL
         RETURNING id, title, notes, status, ended_at, trashed_at, checklist",
        params![id, title, notes],
        Task::read,
    )
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TaskAction {
    Complete,
    Cancel,
    Restore,
    Trash,
    RestoreFromTrash,
}

fn apply_task_action(
    connection: &Connection,
    id: &str,
    action: TaskAction,
) -> rusqlite::Result<Task> {
    let status = match action {
        TaskAction::Complete => "completed",
        TaskAction::Cancel => "canceled",
        TaskAction::Restore => "pending",
        TaskAction::Trash => return set_trashed(connection, id, true),
        TaskAction::RestoreFromTrash => return set_trashed(connection, id, false),
    };
    connection.query_row(
        "UPDATE tasks
         SET status = ?2,
             ended_at = CASE
                 WHEN ?2 = 'pending' THEN NULL
                 ELSE coalesce(ended_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             END
         WHERE id = ?1 AND trashed_at IS NULL AND (status = 'pending' OR status = ?2 OR ?2 = 'pending')
         RETURNING id, title, notes, status, ended_at, trashed_at, checklist",
        params![id, status],
        Task::read,
    )
}

fn read_history(connection: &Connection) -> rusqlite::Result<Vec<Task>> {
    let mut statement = connection.prepare(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist FROM tasks
         WHERE status IN ('completed', 'canceled') AND trashed_at IS NULL ORDER BY ended_at DESC, rowid DESC",
    )?;
    statement.query_map([], Task::read)?.collect()
}

fn read_trash(connection: &Connection) -> rusqlite::Result<Vec<Task>> {
    let mut statement = connection.prepare(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist FROM tasks
         WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC, rowid DESC",
    )?;
    statement.query_map([], Task::read)?.collect()
}

fn set_trashed(connection: &Connection, id: &str, trashed: bool) -> rusqlite::Result<Task> {
    connection.query_row(
        "UPDATE tasks SET trashed_at = CASE
             WHEN ?2 THEN coalesce(trashed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ELSE NULL
         END WHERE id = ?1
         RETURNING id, title, notes, status, ended_at, trashed_at, checklist",
        params![id, trashed],
        Task::read,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PurgeTarget {
    id: String,
    trashed_at: String,
}

fn purge(connection: &mut Connection, targets: &[PurgeTarget]) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for target in targets {
        let deleted = transaction.execute(
            "DELETE FROM tasks WHERE id = ?1 AND trashed_at = ?2",
            params![target.id, target.trashed_at],
        )?;
        if deleted == 1 {
            // Keep only the opaque ID so a delayed capture reply cannot recreate this task.
            transaction.execute("INSERT INTO purged_task_ids (id) VALUES (?1)", [&target.id])?;
        } else {
            let already_purged: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM purged_task_ids WHERE id = ?1)",
                [&target.id],
                |row| row.get(0),
            )?;
            if !already_purged {
                return Err(rusqlite::Error::QueryReturnedNoRows);
            }
        }
    }
    transaction.commit()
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

#[tauri::command]
pub(crate) async fn save_task_checklist(
    store: State<'_, InboxStore>,
    id: String,
    expected: Vec<ChecklistItem>,
    mut items: Vec<ChecklistItem>,
) -> Result<Task, String> {
    validate_checklist(&mut items)?;
    with_store(store, move |connection| {
        write_checklist(connection, &id, &expected, &items)
    })
    .await
}

fn apply_task_batch(
    connection: &mut Connection,
    ids: &[String],
    action: TaskAction,
) -> rusqlite::Result<Vec<Task>> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut seen = HashSet::with_capacity(ids.len());
    let tasks = ids
        .iter()
        .filter(|id| seen.insert(id.as_str()))
        .map(|id| apply_task_action(&transaction, id, action))
        .collect::<rusqlite::Result<Vec<_>>>()?;
    transaction.commit()?;
    Ok(tasks)
}

#[tauri::command]
pub(crate) async fn change_tasks(
    store: State<'_, InboxStore>,
    ids: Vec<String>,
    action: TaskAction,
) -> Result<Vec<Task>, String> {
    with_store(store, move |connection| {
        apply_task_batch(connection, &ids, action)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_task_history(store: State<'_, InboxStore>) -> Result<Vec<Task>, String> {
    with_store(store, |connection| read_history(connection)).await
}

#[tauri::command]
pub(crate) async fn list_trash(store: State<'_, InboxStore>) -> Result<Vec<Task>, String> {
    with_store(store, |connection| read_trash(connection)).await
}

#[tauri::command]
pub(crate) async fn purge_trashed_tasks(
    store: State<'_, InboxStore>,
    targets: Vec<PurgeTarget>,
) -> Result<(), String> {
    with_store(store, move |connection| purge(connection, &targets)).await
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

    #[test]
    fn distinguishes_completion_cancellation_and_restoration() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        capture(&mut store, "first", "Complete this").unwrap();
        capture(&mut store, "second", "Cancel this").unwrap();

        let finished = apply_task_action(&store, "first", TaskAction::Complete).unwrap();
        let retried = apply_task_action(&store, "first", TaskAction::Complete).unwrap();
        assert_eq!(finished.status, "completed");
        assert!(finished.ended_at.is_some());
        assert_eq!(finished.ended_at, retried.ended_at);
        let original_capture = capture(&mut store, "first", "Complete this").unwrap();
        assert_eq!(original_capture.status, "completed");
        assert!(apply_task_action(&store, "first", TaskAction::Cancel).is_err());
        apply_task_action(&store, "second", TaskAction::Cancel).unwrap();
        assert!(read_tasks(&store).unwrap().is_empty());
        drop(store);

        let store = persistence::open(&path).unwrap();
        let history = read_history(&store).unwrap();
        assert_eq!(history.len(), 2);
        assert!(
            history
                .iter()
                .any(|task| task.id == "second" && task.status == "canceled")
        );
        let restored = apply_task_action(&store, "first", TaskAction::Restore).unwrap();
        assert_eq!(
            (restored.id.as_str(), restored.status.as_str()),
            ("first", "pending")
        );
        assert!(restored.ended_at.is_none());
        assert_eq!(read_tasks(&store).unwrap()[0].id, "first");
        assert_eq!(read_history(&store).unwrap()[0].id, "second");
    }

    #[test]
    fn trash_restores_original_order_and_lifecycle_after_restart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        for id in ["a", "b", "c", "finished"] {
            capture(&mut store, id, id).unwrap();
        }
        edit(&store, "b", "b", "Keep this note").unwrap();
        let finished = apply_task_action(&store, "finished", TaskAction::Complete).unwrap();
        let trashed = set_trashed(&store, "b", true).unwrap();
        assert_eq!(
            trashed.trashed_at,
            set_trashed(&store, "b", true).unwrap().trashed_at
        );
        set_trashed(&store, "finished", true).unwrap();
        assert!(read_history(&store).unwrap().is_empty());
        assert!(edit(&store, "b", "Hidden", "").is_err());
        assert!(apply_task_action(&store, "b", TaskAction::Complete).is_err());
        drop(store);

        let store = persistence::open(&path).unwrap();
        assert_eq!(read_trash(&store).unwrap().len(), 2);
        assert_eq!(
            set_trashed(&store, "b", false).unwrap().notes,
            "Keep this note"
        );
        let restored = set_trashed(&store, "finished", false).unwrap();
        assert_eq!(restored.status, "completed");
        assert_eq!(restored.ended_at, finished.ended_at);
        assert!(read_trash(&store).unwrap().is_empty());
        let inbox = read_tasks(&store).unwrap();
        assert_eq!(
            inbox
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["c", "b", "a"]
        );
        assert_eq!(read_history(&store).unwrap()[0].id, "finished");
    }

    #[test]
    fn batch_rolls_back_when_the_second_task_write_fails() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        for id in ["first", "second", "untargeted"] {
            capture(&mut store, id, id).unwrap();
        }
        store
            .execute_batch(
                "CREATE TRIGGER refuse_second_write
                 BEFORE UPDATE OF trashed_at ON tasks
                 WHEN OLD.id = 'second'
                 BEGIN SELECT RAISE(ABORT, 'injected write failure'); END;",
            )
            .unwrap();

        let ids = ["first", "first", "second"].map(str::to_owned);
        let error = apply_task_batch(&mut store, &ids, TaskAction::Trash)
            .err()
            .unwrap();
        assert!(error.to_string().contains("injected write failure"));
        assert!(read_trash(&store).unwrap().is_empty());
        assert_eq!(read_tasks(&store).unwrap().len(), 3);

        store
            .execute_batch("DROP TRIGGER refuse_second_write")
            .unwrap();
        let trashed = apply_task_batch(&mut store, &ids, TaskAction::Trash).unwrap();
        let replay = apply_task_batch(&mut store, &ids, TaskAction::Trash).unwrap();
        assert_eq!(
            trashed
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["first", "second"]
        );
        assert_eq!(trashed[0].trashed_at, replay[0].trashed_at);
        assert_eq!(trashed[1].trashed_at, replay[1].trashed_at);
        assert_eq!(read_tasks(&store).unwrap()[0].id, "untargeted");

        drop(store);
        let mut store = persistence::open(&path).unwrap();
        assert_eq!(read_trash(&store).unwrap().len(), 2);
        apply_task_batch(&mut store, &ids, TaskAction::RestoreFromTrash).unwrap();
        assert_eq!(
            read_tasks(&store)
                .unwrap()
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["untargeted", "second", "first"],
        );
    }

    #[test]
    fn purge_is_atomic_for_the_confirmed_trash_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        for id in ["first", "second", "untargeted"] {
            capture(&mut store, id, id).unwrap();
        }
        let targets: Vec<_> = ["first", "second"]
            .iter()
            .map(|id| PurgeTarget {
                id: (*id).into(),
                trashed_at: set_trashed(&store, id, true).unwrap().trashed_at.unwrap(),
            })
            .collect();
        set_trashed(&store, "untargeted", true).unwrap();
        set_trashed(&store, "second", false).unwrap();
        assert!(purge(&mut store, &targets).is_err());
        assert!(
            read_trash(&store)
                .unwrap()
                .iter()
                .any(|task| task.id == "first")
        );
        assert_eq!(read_tasks(&store).unwrap()[0].id, "second");

        purge(&mut store, &targets[..1]).unwrap();
        drop(store);
        let mut store = persistence::open(&path).unwrap();
        purge(&mut store, &targets[..1]).unwrap();
        assert!(capture(&mut store, "first", "Replay cannot restore this").is_err());
        assert!(set_trashed(&store, "first", false).is_err());
        assert_eq!(read_trash(&store).unwrap()[0].id, "untargeted");
    }

    #[test]
    fn checklist_persists_order_and_supports_independent_reversal() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        capture(&mut store, "task", "Task").unwrap();
        let mut items = vec![
            ChecklistItem {
                id: "019a0000-0000-7000-8000-000000000001".into(),
                text: "  寄样品  ".into(),
                done: false,
            },
            ChecklistItem {
                id: "019a0000-0000-7000-8000-000000000002".into(),
                text: "Pack".into(),
                done: true,
            },
        ];
        validate_checklist(&mut items).unwrap();
        items.reverse();
        write_checklist(&mut store, "task", &[], &items).unwrap();
        edit(&store, "task", "Renamed", "Notes").unwrap();
        drop(store);

        let mut store = persistence::open(&path).unwrap();
        let task = read_tasks(&store).unwrap().pop().unwrap();
        assert_eq!(task.checklist, items);
        assert_eq!(task.checklist[1].text, "寄样品");
        assert!(write_checklist(&mut store, "task", &[], &items[..1]).is_err());
        write_checklist(&mut store, "task", &[], &items).unwrap();
        let undone = write_checklist(&mut store, "task", &items, &[]).unwrap();
        assert!(undone.checklist.is_empty());
        assert_eq!(
            (
                undone.title.as_str(),
                undone.notes.as_str(),
                undone.status.as_str()
            ),
            ("Renamed", "Notes", "pending")
        );
    }
}
