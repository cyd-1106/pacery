use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::backup::{self, StagedBackup};
use crate::headings::{self, DeleteImpact, Heading};
use crate::project_lifecycle::{self, ProjectEnd, ProjectEndImpact, ProjectLog};
use crate::projects::{self, Project};
use crate::schedule::{Schedule, ScheduleResult, Target};
use crate::task_history::{
    Direction, HistoryState, Replayed, SelectionContext, TaskHistory, WriteResult,
};
use crate::task_move::{self, Destination, MoveSource, Placement};
use crate::{tags, today_order};

pub(crate) struct InboxStore(Arc<Mutex<Store>>);

struct Store {
    connection: Connection,
    history: TaskHistory,
    staged_backup: Option<StagedBackup>,
    #[cfg(target_os = "macos")]
    quick_entry_revision: u64,
}

impl InboxStore {
    pub(crate) fn new(connection: Connection) -> Self {
        Self(Arc::new(Mutex::new(Store::new(connection))))
    }
}

impl Store {
    fn new(connection: Connection) -> Self {
        Self {
            connection,
            history: TaskHistory::default(),
            staged_backup: None,
            #[cfg(target_os = "macos")]
            quick_entry_revision: 0,
        }
    }

    fn restore(&mut self, id: &str) -> rusqlite::Result<bool> {
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let already_restored: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM restore_receipts WHERE id = ?1)",
            [id],
            |row| row.get(0),
        )?;
        if already_restored {
            return Ok(true);
        }
        let Some(staged) = self.staged_backup.as_ref().filter(|staged| staged.id == id) else {
            return Ok(false);
        };
        backup::replace_tasks(&transaction, staged)?;
        transaction.commit()?;
        self.staged_backup = None;
        self.history.clear();
        Ok(true)
    }
}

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
    pub(crate) status: String,
    ended_at: Option<String>,
    pub(crate) trashed_at: Option<String>,
    checklist: Vec<ChecklistItem>,
    pub(crate) area_id: Option<String>,
    pub(crate) project_id: Option<String>,
    pub(crate) heading_id: Option<String>,
    #[serde(flatten)]
    dates: Schedule,
    pub(crate) standalone: bool,
    pub(crate) paused: bool,
}

impl Task {
    pub(crate) fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            title: row.get(1)?,
            notes: row.get(2)?,
            status: row.get(3)?,
            ended_at: row.get(4)?,
            trashed_at: row.get(5)?,
            checklist: read_checklist(row, 6)?,
            area_id: row.get(7)?,
            project_id: row.get(8)?,
            heading_id: row.get(9)?,
            dates: Schedule::read(row, 10)?,
            standalone: row.get(13)?,
            paused: row.get(14)?,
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
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused FROM tasks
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
         RETURNING id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused",
        params![id, json],
        Task::read,
    )?;
    transaction.commit()?;
    Ok(updated)
}

async fn with_store<T: Send + 'static>(
    store: State<'_, InboxStore>,
    operation: impl FnOnce(&mut Store) -> rusqlite::Result<T> + Send + 'static,
) -> Result<T, String> {
    let store = Arc::clone(&store.0);
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = store.lock().map_err(|_| "Inbox storage is unavailable")?;
        operation(&mut store).map_err(|error| {
            eprintln!(
                "Inbox database operation failed ({:?})",
                error.sqlite_error_code()
            );
            "Inbox storage is unavailable".to_owned()
        })
    })
    .await
    .map_err(|_| "Inbox storage is unavailable")?
}

pub(crate) async fn with_connection<T: Send + 'static>(
    store: State<'_, InboxStore>,
    operation: impl FnOnce(&mut Connection) -> rusqlite::Result<T> + Send + 'static,
) -> Result<T, String> {
    with_store(store, move |store| operation(&mut store.connection)).await
}

pub(crate) async fn edit_headings(
    store: State<'_, InboxStore>,
    operation: impl FnOnce(&Connection) -> rusqlite::Result<()> + Send + 'static,
) -> Result<WriteResult<Vec<Heading>>, String> {
    with_store(store, move |store| {
        let transaction = store
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let before = headings::read(&transaction, false)?;
        operation(&transaction)?;
        let value = headings::read(&transaction, false)?;
        transaction.commit()?;
        if before != value {
            store.history.discard_redo();
        }
        Ok(WriteResult {
            value,
            history: store.history.state(),
        })
    })
    .await
}

pub(crate) async fn export_snapshot(
    store: State<'_, InboxStore>,
) -> Result<crate::export::Snapshot, String> {
    with_store(store, |store| {
        crate::export::Snapshot::read(&store.connection)
    })
    .await
}

pub(crate) async fn copy_database(
    store: State<'_, InboxStore>,
    mut destination: Connection,
) -> Result<Connection, String> {
    with_store(store, move |store| {
        crate::backup::copy(&store.connection, &mut destination)?;
        Ok(destination)
    })
    .await
}

pub(crate) async fn stage_restore(
    store: State<'_, InboxStore>,
    staged: StagedBackup,
) -> Result<(), String> {
    with_store(store, move |store| {
        store.staged_backup = Some(staged);
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn discard_backup_preview(
    store: State<'_, InboxStore>,
    restore_id: String,
) -> Result<(), String> {
    with_store(store, move |store| {
        if store
            .staged_backup
            .as_ref()
            .is_some_and(|staged| staged.id == restore_id)
        {
            store.staged_backup = None;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn restore_backup(
    store: State<'_, InboxStore>,
    restore_id: String,
) -> Result<(), String> {
    let restored = with_store(store, move |store| store.restore(&restore_id))
        .await
        .map_err(|_| "Couldn’t restore the backup. Try again.")?;
    if restored {
        Ok(())
    } else {
        Err("Open the backup preview again before restoring.".into())
    }
}

fn read_tasks(connection: &Connection) -> rusqlite::Result<Vec<Task>> {
    read_active_tasks(connection, true)
}

pub(crate) fn read_active_tasks(
    connection: &Connection,
    inbox_only: bool,
) -> rusqlite::Result<Vec<Task>> {
    let mut statement = connection.prepare(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused FROM tasks
         WHERE status = 'pending' AND trashed_at IS NULL AND (
             (area_id IS NULL AND project_id IS NULL AND (NOT ?1 OR NOT standalone)) OR (NOT ?1 AND (
                 EXISTS (SELECT 1 FROM areas WHERE areas.id = tasks.area_id AND areas.archived_at IS NULL)
                 OR EXISTS (SELECT 1 FROM active_projects WHERE id = tasks.project_id)
             ))
         ) ORDER BY coalesce(position, rowid) DESC, rowid DESC",
    )?;
    statement.query_map([inbox_only], Task::read)?.collect()
}

#[cfg(test)]
fn capture_at_heading(
    connection: &Connection,
    id: &str,
    title: &str,
    area_id: Option<&str>,
    project_id: Option<&str>,
    heading_id: Option<&str>,
) -> rusqlite::Result<Task> {
    capture(connection, id, title, area_id, project_id, heading_id, None)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CapturePlan {
    start_date: Option<String>,
}

fn capture(
    connection: &Connection,
    id: &str,
    title: &str,
    area_id: Option<&str>,
    project_id: Option<&str>,
    heading_id: Option<&str>,
    plan: Option<&CapturePlan>,
) -> rusqlite::Result<Task> {
    let dates = Schedule {
        start_date: plan.and_then(|dates| dates.start_date.clone()),
        ..Schedule::default()
    };
    insert_capture(
        connection,
        id,
        title,
        CaptureFields {
            area_id,
            project_id,
            heading_id,
            standalone: plan.is_some(),
            notes: "",
            dates: &dates,
        },
    )
    .map(|(task, _)| task)
}

struct CaptureFields<'a> {
    area_id: Option<&'a str>,
    project_id: Option<&'a str>,
    heading_id: Option<&'a str>,
    standalone: bool,
    notes: &'a str,
    dates: &'a Schedule,
}

fn insert_capture(
    connection: &Connection,
    id: &str,
    title: &str,
    fields: CaptureFields<'_>,
) -> rusqlite::Result<(Task, bool)> {
    let changed = connection.execute(
        "INSERT INTO tasks (id, title, area_id, project_id, heading_id, standalone, start_date, notes, deadline, tonight_date)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 WHERE NOT EXISTS (SELECT 1 FROM purged_task_ids WHERE id = ?1)
         AND (?3 IS NULL OR EXISTS (SELECT 1 FROM areas WHERE id = ?3 AND archived_at IS NULL))
         AND (?4 IS NULL OR EXISTS (SELECT 1 FROM active_projects WHERE id = ?4))
         ON CONFLICT(id) DO NOTHING",
        params![id, title, fields.area_id, fields.project_id, fields.heading_id, fields.standalone,
            fields.dates.start_date, fields.notes, fields.dates.deadline, fields.dates.tonight_date],
    )?;
    let task = read_task_by_id(connection, id)?;
    Ok((task, changed != 0))
}

pub(crate) fn read_task_by_id(connection: &Connection, id: &str) -> rusqlite::Result<Task> {
    connection.query_row(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused FROM tasks WHERE id = ?1",
        [id],
        Task::read,
    )
}

fn edit(connection: &Connection, id: &str, title: &str, notes: &str) -> rusqlite::Result<Task> {
    connection.query_row(
        "UPDATE tasks SET title = ?2, notes = ?3 WHERE id = ?1 AND status = 'pending' AND trashed_at IS NULL
         RETURNING id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused",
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
             END,
             area_id = CASE WHEN ?2 = 'pending' AND NOT EXISTS (
                 SELECT 1 FROM areas WHERE areas.id = tasks.area_id AND areas.archived_at IS NULL
             ) THEN NULL ELSE area_id END,
             project_id = CASE WHEN ?2 = 'pending' AND NOT EXISTS (
                 SELECT 1 FROM active_projects WHERE id = tasks.project_id
             ) THEN NULL ELSE project_id END,
             heading_id = CASE WHEN ?2 = 'pending' AND NOT EXISTS (
                 SELECT 1 FROM active_projects WHERE id = tasks.project_id
             ) THEN NULL ELSE heading_id END
         WHERE id = ?1 AND trashed_at IS NULL AND (status = 'pending' OR status = ?2 OR ?2 = 'pending')
         RETURNING id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused",
        params![id, status],
        Task::read,
    )
}

fn read_history(connection: &Connection) -> rusqlite::Result<Vec<Task>> {
    let mut statement = connection.prepare(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused FROM tasks
         WHERE status IN ('completed', 'canceled') AND trashed_at IS NULL ORDER BY ended_at DESC, rowid DESC",
    )?;
    statement.query_map([], Task::read)?.collect()
}

fn read_trash(connection: &Connection) -> rusqlite::Result<Vec<Task>> {
    let mut statement = connection.prepare(
        "SELECT id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused FROM tasks
         WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC, rowid DESC",
    )?;
    statement.query_map([], Task::read)?.collect()
}

fn set_trashed(connection: &Connection, id: &str, trashed: bool) -> rusqlite::Result<Task> {
    connection.query_row(
        "UPDATE tasks SET trashed_at = CASE
             WHEN ?2 THEN coalesce(trashed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ELSE NULL
         END,
         area_id = CASE WHEN NOT ?2 AND NOT EXISTS (
             SELECT 1 FROM areas WHERE areas.id = tasks.area_id AND areas.archived_at IS NULL
         ) THEN NULL ELSE area_id END,
         project_id = CASE WHEN NOT ?2 AND NOT EXISTS (
             SELECT 1 FROM active_projects WHERE id = tasks.project_id
         ) THEN NULL ELSE project_id END,
         heading_id = CASE WHEN NOT ?2 AND NOT EXISTS (
             SELECT 1 FROM active_projects WHERE id = tasks.project_id
         ) THEN NULL ELSE heading_id END WHERE id = ?1
         RETURNING id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused",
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

fn purge(
    connection: &mut Connection,
    targets: &[PurgeTarget],
) -> rusqlite::Result<HashSet<String>> {
    let mut removed = HashSet::new();
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for target in targets {
        let deleted = transaction.execute(
            "DELETE FROM tasks WHERE id = ?1 AND trashed_at = ?2",
            params![target.id, target.trashed_at],
        )?;
        if deleted == 1 {
            // Keep only the opaque ID so a delayed capture reply cannot recreate this task.
            transaction.execute("INSERT INTO purged_task_ids (id) VALUES (?1)", [&target.id])?;
            removed.insert(target.id.clone());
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
    transaction.commit()?;
    Ok(removed)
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
    with_store(store, |store| read_tasks(&store.connection)).await
}

#[tauri::command]
pub(crate) async fn list_active_tasks(store: State<'_, InboxStore>) -> Result<Vec<Task>, String> {
    with_store(store, |store| read_active_tasks(&store.connection, false)).await
}

#[derive(Serialize)]
pub(crate) struct TaskWrite<T> {
    value: T,
    history: HistoryState,
    projects: Vec<Project>,
}

impl<T> From<WriteResult<(T, Vec<Project>)>> for TaskWrite<T> {
    fn from(
        WriteResult {
            value: (value, projects),
            history,
        }: WriteResult<(T, Vec<Project>)>,
    ) -> Self {
        Self {
            value,
            history,
            projects,
        }
    }
}

#[tauri::command]
pub(crate) async fn edit_tags(
    store: State<'_, InboxStore>,
    edit: tags::Edit,
    selection: Option<SelectionContext>,
) -> Result<WriteResult<tags::Catalog>, String> {
    if let tags::Edit::Save { id, name, .. } = &edit {
        Uuid::parse_str(id).map_err(|_| "Invalid tag ID")?;
        tags::name(name)?;
    }
    let id = edit.id().to_owned();
    let result = with_store(store, move |store| {
        store
            .history
            .record_tags(
                &mut store.connection,
                &[],
                &[id],
                selection,
                |connection| match edit.apply(connection)? {
                    Ok(()) => Ok(Ok(tags::Catalog::read(connection)?)),
                    Err(reason) => Ok(Err(reason)),
                },
            )
    })
    .await
    .map_err(|_| "Couldn’t save the tag changes. Try again.")?;
    Ok(WriteResult {
        value: result.value?,
        history: result.history,
    })
}

#[tauri::command]
pub(crate) async fn capture_task(
    store: State<'_, InboxStore>,
    request_id: String,
    title: String,
    area_id: Option<String>,
    project_id: Option<String>,
    heading_id: Option<String>,
    selection: Option<SelectionContext>,
    plan: Option<CapturePlan>,
) -> Result<TaskWrite<Task>, String> {
    let id = Uuid::parse_str(&request_id)
        .map_err(|_| "Invalid task capture request")?
        .to_string();
    let title = task_title(&title)?;
    let destination = match (&area_id, &project_id) {
        (Some(id), None) => Destination::Area { id: id.clone() },
        (None, Some(id)) => Destination::Project {
            id: id.clone(),
            heading_id: heading_id.clone(),
        },
        (None, None) if plan.is_some() => Destination::Standalone,
        (None, None) => Destination::Inbox,
        _ => return Err("Invalid task capture request".into()),
    };
    let result = with_store(store, move |store| {
        store.history.record(
            &mut store.connection,
            std::slice::from_ref(&id),
            selection,
            |connection| {
                let task = if destination.is_available(connection)? {
                    capture(
                        connection,
                        &id,
                        &title,
                        area_id.as_deref(),
                        project_id.as_deref(),
                        heading_id.as_deref(),
                        plan.as_ref(),
                    )?
                } else if let Some(task) = read_task_by_id(connection, &id).optional()? {
                    task
                } else {
                    return Ok(None);
                };
                Ok(Some((task, projects::read(connection, false)?)))
            },
        )
    })
    .await?;
    let (value, projects) = result
        .value
        .ok_or("This capture destination is unavailable.")?;
    Ok(TaskWrite {
        value,
        projects,
        history: result.history,
    })
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuickCapture {
    request_id: String,
    title: String,
    notes: String,
    destination: Destination,
    dates: Schedule,
    tag_ids: Vec<String>,
}

#[cfg(target_os = "macos")]
fn write_quick_capture(
    store: &mut Store,
    draft: QuickCapture,
) -> rusqlite::Result<Result<u64, &'static str>> {
    let id = draft.request_id;
    let (area_id, project_id, heading_id, standalone) = draft.destination.columns();
    let result = store.history.record_tags(
        &mut store.connection,
        std::slice::from_ref(&id),
        &draft.tag_ids,
        None,
        |connection| {
            if connection
                .prepare("SELECT 1 FROM tasks WHERE id = ?1")?
                .exists([&id])?
            {
                return Ok(Ok(false));
            }
            if !draft.destination.is_available(connection)? {
                return Ok(Err(
                    "The selected destination changed. Choose another destination.",
                ));
            }
            if !draft.dates.validate(connection)? {
                return Ok(Err("Enter a valid calendar date."));
            }
            for tag_id in &draft.tag_ids {
                if !connection
                    .prepare("SELECT 1 FROM tags WHERE id = ?1")?
                    .exists([tag_id])?
                {
                    return Ok(Err(
                        "A selected tag was removed. Review the available tags.",
                    ));
                }
            }
            let (_, inserted) = insert_capture(
                connection,
                &id,
                &draft.title,
                CaptureFields {
                    area_id,
                    project_id,
                    heading_id,
                    standalone,
                    notes: &draft.notes,
                    dates: &draft.dates,
                },
            )?;
            let target = tags::Target {
                kind: tags::Kind::Task,
                id: id.clone(),
            };
            for tag_id in &draft.tag_ids {
                tags::set_membership(connection, tag_id, &target, true)?;
            }
            Ok(Ok(inserted))
        },
    )?;
    match result.value {
        Ok(inserted) => {
            if inserted {
                store.quick_entry_revision += 1;
            }
            Ok(Ok(store.quick_entry_revision))
        }
        Err(error) => Ok(Err(error)),
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn save_quick_entry(
    window: tauri::WebviewWindow,
    store: State<'_, InboxStore>,
    mut draft: QuickCapture,
) -> Result<(), String> {
    use tauri::Emitter;
    crate::quick_entry::check_window(&window)?;
    draft.request_id = Uuid::parse_str(&draft.request_id)
        .map_err(|_| "Invalid task capture request")?
        .to_string();
    draft.title = task_title(&draft.title)?;
    draft.tag_ids.sort_unstable();
    draft.tag_ids.dedup();
    let revision = with_store(store, move |store| write_quick_capture(store, draft))
        .await
        .map_err(|_| "The task couldn’t be saved. Try again.")??;
    if let Err(error) = window.emit_to("main", "quick-entry-saved", revision) {
        eprintln!("Could not notify the main window about Quick Entry: {error}");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[derive(Serialize)]
pub(crate) struct QuickEntryOptions {
    areas: Vec<crate::areas::Area>,
    projects: Vec<Project>,
    headings: Vec<Heading>,
    tags: Vec<tags::Tag>,
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn quick_entry_options(
    window: tauri::WebviewWindow,
    store: State<'_, InboxStore>,
) -> Result<QuickEntryOptions, String> {
    crate::quick_entry::check_window(&window)?;
    with_connection(store, |connection| {
        Ok(QuickEntryOptions {
            areas: crate::areas::read(connection, false)?,
            projects: projects::read(connection, false)?,
            headings: headings::read(connection, false)?,
            tags: tags::Catalog::read_names(connection)?,
        })
    })
    .await
}

#[cfg(target_os = "macos")]
#[derive(Serialize)]
pub(crate) struct QuickEntryUpdates {
    revision: u64,
    projection: TaskProjection,
    history: HistoryState,
    tags: tags::Catalog,
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn quick_entry_updates(
    store: State<'_, InboxStore>,
    since: u64,
    archive: Option<Archive>,
) -> Result<Option<QuickEntryUpdates>, String> {
    with_store(store, move |store| {
        if since >= store.quick_entry_revision {
            return Ok(None);
        }
        Ok(Some(QuickEntryUpdates {
            revision: store.quick_entry_revision,
            projection: TaskProjection::read(&store.connection, archive)?,
            history: store.history.state(),
            tags: tags::Catalog::read(&store.connection)?,
        }))
    })
    .await
}

fn apply_schedule(
    store: &mut Store,
    target: &Target,
    expected: &Schedule,
    dates: &Schedule,
    selection: Option<SelectionContext>,
) -> rusqlite::Result<WriteResult<ScheduleResult>> {
    let (tasks, project) = match target {
        Target::Task { id } => (std::slice::from_ref(id), None),
        Target::Project { id } => (&[][..], Some(id.as_str())),
    };
    store.history.record_with_project(
        &mut store.connection,
        tasks,
        project,
        selection,
        |connection| target.update(connection, expected, dates),
    )
}

#[tauri::command]
pub(crate) async fn set_schedule(
    store: State<'_, InboxStore>,
    target: Target,
    expected: Schedule,
    dates: Schedule,
    selection: Option<SelectionContext>,
) -> Result<WriteResult<ScheduleResult>, String> {
    with_store(store, move |store| {
        apply_schedule(store, &target, &expected, &dates, selection)
    })
    .await
    .map_err(|_| "Couldn’t save the schedule. Try again.".into())
}

#[derive(Serialize)]
pub(crate) struct TaskScheduleWrite {
    id: String,
    dates: Schedule,
}

fn apply_task_starts(
    store: &mut Store,
    targets: Vec<TaskScheduleSnapshot>,
    start_date: Option<String>,
    selection: Option<SelectionContext>,
) -> rusqlite::Result<WriteResult<Vec<TaskScheduleWrite>>> {
    let (targets, ids) = unique_task_schedules(targets);
    store
        .history
        .record(&mut store.connection, &ids, selection, |connection| {
            targets
                .into_iter()
                .map(|target| {
                    let dates = Schedule {
                        start_date: start_date.clone(),
                        ..target.expected.clone()
                    };
                    let record = Target::Task {
                        id: target.id.clone(),
                    };
                    match record.update(connection, &target.expected, &dates)? {
                        ScheduleResult::Saved => Ok(TaskScheduleWrite {
                            id: target.id,
                            dates,
                        }),
                        _ => Err(rusqlite::Error::QueryReturnedNoRows),
                    }
                })
                .collect()
        })
}

#[tauri::command]
pub(crate) async fn set_task_start_dates(
    store: State<'_, InboxStore>,
    targets: Vec<TaskScheduleSnapshot>,
    start_date: Option<String>,
    selection: Option<SelectionContext>,
) -> Result<WriteResult<Vec<TaskScheduleWrite>>, String> {
    with_store(store, move |store| {
        apply_task_starts(store, targets, start_date, selection)
    })
    .await
    .map_err(|_| "Couldn’t save the start dates. Review the selected tasks and try again.".into())
}

fn apply_project_pause(
    store: &mut Store,
    id: &str,
    paused: bool,
    expected: &Schedule,
) -> rusqlite::Result<WriteResult<Vec<Project>>> {
    store.history.record_with_project(
        &mut store.connection,
        &[],
        Some(id),
        None,
        |connection| {
            let current = connection.query_row(
                "SELECT paused, start_date, deadline, tonight_date FROM active_projects WHERE id = ?1",
                [id],
                |row| Ok((row.get::<_, bool>(0)?, Schedule::read(row, 1)?)),
            )?;
            if current.0 != paused {
                if paused && (current.1.start_date != expected.start_date
                    || current.1.tonight_date != expected.tonight_date)
                {
                    return Err(rusqlite::Error::QueryReturnedNoRows);
                }
                connection.execute(
                    "UPDATE projects SET paused = ?2,
                        start_date = CASE WHEN ?2 THEN NULL ELSE start_date END,
                        tonight_date = CASE WHEN ?2 THEN NULL ELSE tonight_date END
                     WHERE id = ?1",
                    params![id, paused],
                )?;
            }
            projects::read(connection, false)
        },
    )
}

#[derive(Deserialize)]
pub(crate) struct TaskScheduleSnapshot {
    id: String,
    expected: Schedule,
}

fn unique_task_schedules(
    targets: Vec<TaskScheduleSnapshot>,
) -> (Vec<TaskScheduleSnapshot>, Vec<String>) {
    let mut seen = HashSet::new();
    let targets: Vec<_> = targets
        .into_iter()
        .filter(|target| seen.insert(target.id.clone()))
        .collect();
    let ids: Vec<_> = targets.iter().map(|target| target.id.clone()).collect();
    (targets, ids)
}

fn apply_tasks_pause(
    store: &mut Store,
    targets: Vec<TaskScheduleSnapshot>,
    paused: bool,
    selection: Option<SelectionContext>,
) -> rusqlite::Result<WriteResult<Vec<Task>>> {
    let (targets, ids) = unique_task_schedules(targets);
    store.history.record(&mut store.connection, &ids, selection, |connection| {
        let mut results = Vec::with_capacity(ids.len());
        for target in targets {
            let mut task = connection.query_row(
                "SELECT id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id,
                        start_date, deadline, tonight_date, standalone, paused
                 FROM tasks WHERE id = ?1 AND status = 'pending' AND trashed_at IS NULL
                   AND (area_id IS NULL OR area_id IN (SELECT id FROM areas WHERE archived_at IS NULL))
                   AND (project_id IS NULL OR project_id IN (SELECT id FROM active_projects))",
                [&target.id],
                Task::read,
            )?;
            if task.paused != paused {
                if paused && (task.dates.start_date != target.expected.start_date ||
                    task.dates.tonight_date != target.expected.tonight_date) {
                    return Err(rusqlite::Error::QueryReturnedNoRows);
                }
                if paused {
                    task.dates.start_date = None;
                    task.dates.tonight_date = None;
                }
                connection.execute(
                    "UPDATE tasks SET paused = ?2, start_date = ?3, tonight_date = ?4 WHERE id = ?1",
                    params![task.id, paused, task.dates.start_date, task.dates.tonight_date],
                )?;
                task.paused = paused;
            }
            results.push(task);
        }
        Ok(results)
    })
}

#[tauri::command]
pub(crate) async fn set_tasks_paused(
    store: State<'_, InboxStore>,
    targets: Vec<TaskScheduleSnapshot>,
    paused: bool,
    selection: Option<SelectionContext>,
) -> Result<WriteResult<Vec<Task>>, String> {
    with_store(store, move |store| {
        apply_tasks_pause(store, targets, paused, selection)
    })
    .await
    .map_err(|_| "Couldn’t update availability. Try again.".into())
}

#[tauri::command]
pub(crate) async fn set_project_paused(
    store: State<'_, InboxStore>,
    id: String,
    paused: bool,
    expected: Schedule,
) -> Result<WriteResult<Vec<Project>>, String> {
    with_store(store, move |store| {
        apply_project_pause(store, &id, paused, &expected)
    })
    .await
    .map_err(|_| "Couldn’t update the project. Try again.".into())
}

#[tauri::command]
pub(crate) async fn get_today_order(
    store: State<'_, InboxStore>,
    day: String,
) -> Result<Vec<String>, String> {
    with_connection(store, move |connection| today_order::read(connection, &day)).await
}

#[tauri::command]
pub(crate) async fn reorder_today(
    store: State<'_, InboxStore>,
    day: String,
    expected: Vec<String>,
    entries: Vec<String>,
    selection: Option<SelectionContext>,
) -> Result<WriteResult<Vec<String>>, String> {
    with_store(store, move |store| {
        store
            .history
            .record_today_order(&mut store.connection, &day, selection, |connection| {
                today_order::reorder(connection, &day, &expected, &entries)
            })
    })
    .await
    .map_err(|_| "Couldn’t reorder Today. Try again.".into())
}

#[tauri::command]
pub(crate) async fn edit_task(
    store: State<'_, InboxStore>,
    id: String,
    title: String,
    notes: String,
    selection: Option<SelectionContext>,
) -> Result<WriteResult<Task>, String> {
    let title = task_title(&title)?;
    with_store(store, move |store| {
        store.history.record(
            &mut store.connection,
            std::slice::from_ref(&id),
            selection,
            |connection| edit(connection, &id, &title, &notes),
        )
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
    with_store(store, move |store| {
        write_checklist(&mut store.connection, &id, &expected, &items)
    })
    .await
}

fn apply_task_batch(
    store: &mut Store,
    mut ids: Vec<String>,
    action: TaskAction,
    selection: Option<SelectionContext>,
) -> rusqlite::Result<TaskWrite<Vec<Task>>> {
    let mut seen = HashSet::with_capacity(ids.len());
    ids.retain(|id| seen.insert(id.clone()));
    store
        .history
        .record(&mut store.connection, &ids, selection, |connection| {
            let tasks = ids
                .iter()
                .map(|id| apply_task_action(connection, id, action))
                .collect::<rusqlite::Result<_>>()?;
            Ok((tasks, projects::read(connection, false)?))
        })
        .map(Into::into)
}

#[tauri::command]
pub(crate) async fn change_tasks(
    store: State<'_, InboxStore>,
    ids: Vec<String>,
    action: TaskAction,
    selection: Option<SelectionContext>,
) -> Result<TaskWrite<Vec<Task>>, String> {
    with_store(store, move |store| {
        apply_task_batch(store, ids, action, selection)
    })
    .await
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Archive {
    Logbook,
    Trash,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskProjection {
    inbox: Vec<Task>,
    standalone_tasks: Vec<Task>,
    area_tasks: Vec<Task>,
    project_tasks: Vec<Task>,
    archive: Option<Vec<Task>>,
    projects: Vec<Project>,
    project_history: Option<Vec<ProjectLog>>,
    headings: Vec<Heading>,
}

impl TaskProjection {
    fn read(connection: &Connection, archive: Option<Archive>) -> rusqlite::Result<Self> {
        let history = match archive {
            Some(Archive::Logbook) => Some(read_history(connection)?),
            Some(Archive::Trash) => Some(read_trash(connection)?),
            None => None,
        };
        let project_history = match archive {
            Some(Archive::Logbook) => Some(project_lifecycle::history(connection)?),
            _ => None,
        };
        let mut projection = Self {
            inbox: Vec::new(),
            standalone_tasks: Vec::new(),
            area_tasks: Vec::new(),
            project_tasks: Vec::new(),
            archive: history,
            projects: projects::read(connection, false)?,
            project_history,
            headings: headings::read(connection, false)?,
        };
        for task in read_active_tasks(connection, false)? {
            match (&task.area_id, &task.project_id) {
                (_, Some(_)) => projection.project_tasks.push(task),
                (Some(_), None) => projection.area_tasks.push(task),
                (None, None) if task.standalone => projection.standalone_tasks.push(task),
                (None, None) => projection.inbox.push(task),
            }
        }
        Ok(projection)
    }
}

#[derive(Serialize)]
pub(crate) struct MoveResult {
    moved: usize,
    projection: TaskProjection,
}

fn apply_move(
    store: &mut Store,
    mut sources: Vec<MoveSource>,
    destination: &Destination,
    selection: Option<SelectionContext>,
    placement: Option<&Placement>,
) -> rusqlite::Result<WriteResult<MoveResult>> {
    let mut seen = HashSet::with_capacity(sources.len());
    sources.retain(|source| seen.insert(source.id.clone()));
    let ids: Vec<_> = sources.iter().map(|source| source.id.clone()).collect();
    let result = |connection: &Connection, moved| {
        Ok(MoveResult {
            moved,
            projection: TaskProjection::read(connection, None)?,
        })
    };
    if let Some(placement) = placement {
        let original = task_move::ordered_ids(&store.connection, destination)?;
        let mut affected = ids.clone();
        affected.extend(original.iter().filter(|id| !seen.contains(*id)).cloned());
        store.history.record_task_insertion(
            &mut store.connection,
            &affected,
            &ids,
            selection,
            |connection| {
                let moved =
                    task_move::insert(connection, &sources, destination, placement, &original)?;
                result(connection, moved)
            },
        )
    } else {
        store
            .history
            .record(&mut store.connection, &ids, selection, |connection| {
                result(
                    connection,
                    task_move::apply(connection, &sources, destination)?,
                )
            })
    }
}

#[tauri::command]
pub(crate) async fn move_tasks(
    store: State<'_, InboxStore>,
    sources: Vec<MoveSource>,
    destination: Destination,
    selection: Option<SelectionContext>,
    placement: Option<Placement>,
) -> Result<WriteResult<MoveResult>, String> {
    with_store(store, move |store| {
        apply_move(store, sources, &destination, selection, placement.as_ref())
    })
    .await
    .map_err(|_| {
        "Couldn’t move the tasks. Check the selection and destination, then try again.".into()
    })
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum ProjectEndResult {
    Applied { projection: TaskProjection },
    Changed { impact: ProjectEndImpact },
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum HeadingDeleteResult {
    Applied { projection: TaskProjection },
    Changed { impact: DeleteImpact },
}

fn apply_heading_delete(
    store: &mut Store,
    id: &str,
    expected: &DeleteImpact,
    selection: Option<SelectionContext>,
) -> rusqlite::Result<WriteResult<HeadingDeleteResult>> {
    store.history.record_heading_deletion(
        &mut store.connection,
        &expected.task_ids,
        id,
        selection,
        |connection| {
            if Heading::get(connection, id)?.is_some() {
                let current = headings::impact(connection, id)?;
                if current != *expected {
                    return Ok(HeadingDeleteResult::Changed { impact: current });
                }
                connection.execute("DELETE FROM headings WHERE id = ?1", [id])?;
            }
            Ok(HeadingDeleteResult::Applied {
                projection: TaskProjection::read(connection, None)?,
            })
        },
    )
}

#[tauri::command]
pub(crate) async fn delete_heading(
    store: State<'_, InboxStore>,
    id: String,
    expected: DeleteImpact,
    selection: Option<SelectionContext>,
) -> Result<WriteResult<HeadingDeleteResult>, String> {
    with_store(store, move |store| {
        apply_heading_delete(store, &id, &expected, selection)
    })
    .await
    .map_err(|_| "Couldn’t delete the heading. Try again.".into())
}

fn apply_project_end(
    store: &mut Store,
    id: &str,
    action: ProjectEnd,
    expected: &ProjectEndImpact,
    selection: Option<SelectionContext>,
) -> rusqlite::Result<WriteResult<ProjectEndResult>> {
    let ids: Vec<_> = expected.tasks.iter().map(|task| task.id.clone()).collect();
    store.history.record_with_project(
        &mut store.connection,
        &ids,
        Some(id),
        selection,
        |connection| {
            let status: String =
                connection.query_row("SELECT status FROM projects WHERE id = ?1", [id], |row| {
                    row.get(0)
                })?;
            if status != action.status() {
                let current = project_lifecycle::impact(connection, id)?;
                if current != *expected {
                    return Ok(ProjectEndResult::Changed { impact: current });
                }
                project_lifecycle::end(connection, id, action.status())?;
            }
            Ok(ProjectEndResult::Applied {
                projection: TaskProjection::read(connection, Some(Archive::Logbook))?,
            })
        },
    )
}

#[tauri::command]
pub(crate) async fn preview_project_end(
    store: State<'_, InboxStore>,
    id: String,
) -> Result<ProjectEndImpact, String> {
    with_connection(store, move |connection| {
        let transaction = connection.transaction()?;
        let impact = project_lifecycle::impact(&transaction, &id)?;
        transaction.commit()?;
        Ok(impact)
    })
    .await
    .map_err(|_| "Couldn’t check the project. Try again.".into())
}

#[tauri::command]
pub(crate) async fn end_project(
    store: State<'_, InboxStore>,
    id: String,
    action: ProjectEnd,
    expected: ProjectEndImpact,
    selection: Option<SelectionContext>,
) -> Result<WriteResult<ProjectEndResult>, String> {
    with_store(store, move |store| {
        apply_project_end(store, &id, action, &expected, selection)
    })
    .await
    .map_err(|_| "Couldn’t update the project. Try again.".into())
}

#[tauri::command]
pub(crate) async fn reopen_project(
    store: State<'_, InboxStore>,
    id: String,
) -> Result<WriteResult<TaskProjection>, String> {
    with_store(store, move |store| {
        store.history.record_with_project(
            &mut store.connection,
            &[],
            Some(&id),
            None,
            |connection| {
                project_lifecycle::reopen(connection, &id)?;
                TaskProjection::read(connection, Some(Archive::Logbook))
            },
        )
    })
    .await
    .map_err(|_| "Couldn’t reopen the project. Check that its area is active and try again.".into())
}

#[derive(Serialize)]
pub(crate) struct Logbook {
    tasks: Vec<Task>,
    projects: Vec<ProjectLog>,
}

#[tauri::command]
pub(crate) async fn list_logbook(store: State<'_, InboxStore>) -> Result<Logbook, String> {
    with_connection(store, |connection| {
        let transaction = connection.transaction()?;
        let result = Logbook {
            tasks: read_history(&transaction)?,
            projects: project_lifecycle::history(&transaction)?,
        };
        transaction.commit()?;
        Ok(result)
    })
    .await
}

#[tauri::command]
pub(crate) async fn task_history_state(
    store: State<'_, InboxStore>,
) -> Result<HistoryState, String> {
    with_store(store, |store| Ok(store.history.state())).await
}

#[tauri::command]
pub(crate) async fn replay_task_history(
    store: State<'_, InboxStore>,
    direction: Direction,
    revision: u64,
    archive: Option<Archive>,
) -> Result<WriteResult<Replayed<TaskProjection>>, String> {
    with_store(store, move |store| {
        store
            .history
            .replay(&mut store.connection, direction, revision, |connection| {
                TaskProjection::read(connection, archive)
            })
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_task_history(store: State<'_, InboxStore>) -> Result<Vec<Task>, String> {
    with_store(store, |store| read_history(&store.connection)).await
}

#[tauri::command]
pub(crate) async fn list_trash(store: State<'_, InboxStore>) -> Result<Vec<Task>, String> {
    with_store(store, |store| read_trash(&store.connection)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrashOrigin {
    id: String,
    area: Option<String>,
    project: Option<String>,
    heading: Option<String>,
    available: bool,
}

#[tauri::command]
pub(crate) async fn list_trash_origins(
    store: State<'_, InboxStore>,
) -> Result<Vec<TrashOrigin>, String> {
    with_connection(store, |connection| {
        let mut statement = connection.prepare(
            "SELECT t.id, a.name, p.title, h.title, CASE
                WHEN t.project_id IS NOT NULL THEN EXISTS (SELECT 1 FROM active_projects WHERE id = t.project_id)
                WHEN t.area_id IS NOT NULL THEN a.id IS NOT NULL AND a.archived_at IS NULL
                ELSE 1 END
             FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
             LEFT JOIN areas a ON a.id = coalesce(t.area_id, p.area_id)
             LEFT JOIN headings h ON h.id = t.heading_id
             WHERE t.trashed_at IS NOT NULL",
        )?;
        statement
            .query_map([], |row| {
                Ok(TrashOrigin {
                    id: row.get(0)?,
                    area: row.get(1)?,
                    project: row.get(2)?,
                    heading: row.get(3)?,
                    available: row.get(4)?,
                })
            })?
            .collect()
    })
    .await
    .map_err(|_| "Couldn’t load the original locations.".into())
}

fn apply_purge(store: &mut Store, targets: &[PurgeTarget]) -> rusqlite::Result<()> {
    let removed = purge(&mut store.connection, targets)?;
    store.history.forget_purged(removed);
    Ok(())
}

#[tauri::command]
pub(crate) async fn purge_trashed_tasks(
    store: State<'_, InboxStore>,
    targets: Vec<PurgeTarget>,
) -> Result<HistoryState, String> {
    with_store(store, move |store| {
        apply_purge(store, &targets)?;
        Ok(store.history.state())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;

    #[cfg(target_os = "macos")]
    #[test]
    fn quick_capture_rolls_back_tags_retries_and_replays_with_one_revision() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("capture.sqlite3");
        let mut store = Store::new(crate::persistence::open(&path).unwrap());
        store.connection.execute_batch(
            "INSERT INTO areas VALUES ('area', 'Work', 1, NULL);
             INSERT INTO projects(id, title, area_id, position) VALUES ('project', 'Project', 'area', 1);
             INSERT INTO headings VALUES ('heading', 'project', 'Heading', 1);
             INSERT INTO tags VALUES ('tag', 'Focus', 'focus');
             CREATE TRIGGER reject_tag BEFORE INSERT ON task_tags
               BEGIN SELECT RAISE(ABORT, 'test failure'); END;"
        ).unwrap();
        let draft = || QuickCapture {
            request_id: "capture".into(),
            title: "新任务".into(),
            notes: "第一行\n第二行".into(),
            destination: Destination::Project {
                id: "project".into(),
                heading_id: Some("heading".into()),
            },
            dates: Schedule {
                start_date: Some("2028-02-29".into()),
                deadline: Some("2028-03-01".into()),
                tonight_date: None,
            },
            tag_ids: vec!["tag".into()],
        };
        assert!(write_quick_capture(&mut store, draft()).is_err());
        assert!(
            read_active_tasks(&store.connection, false)
                .unwrap()
                .is_empty()
        );
        assert_eq!(store.quick_entry_revision, 0);
        assert!(!store.history.state().can_undo);
        store
            .connection
            .execute_batch("DROP TRIGGER reject_tag")
            .unwrap();
        assert_eq!(write_quick_capture(&mut store, draft()).unwrap(), Ok(1));
        let revision = store.history.state().revision;
        let mut retry = draft();
        retry.notes = "Should not overwrite".into();
        retry.tag_ids.clear();
        assert_eq!(write_quick_capture(&mut store, retry).unwrap(), Ok(1));
        assert_eq!(store.history.state().revision, revision);
        assert_eq!(
            read_active_tasks(&store.connection, false).unwrap()[0].notes,
            "第一行\n第二行"
        );
        let undo = store
            .history
            .replay(&mut store.connection, Direction::Undo, revision, |_| Ok(()))
            .unwrap();
        assert!(
            read_active_tasks(&store.connection, false)
                .unwrap()
                .is_empty()
        );
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undo.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        let tasks = read_active_tasks(&store.connection, false).unwrap();
        assert_eq!(
            (tasks.len(), tasks[0].heading_id.as_deref()),
            (1, Some("heading"))
        );
        let catalog =
            serde_json::to_value(tags::Catalog::read(&store.connection).unwrap()).unwrap();
        assert_eq!(catalog["memberships"][0]["id"], "capture");
        drop(store);
        let mut reopened = Store::new(crate::persistence::open(&path).unwrap());
        assert_eq!(write_quick_capture(&mut reopened, draft()).unwrap(), Ok(0));
        assert_eq!(
            read_active_tasks(&reopened.connection, false)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn task_schedule_updates_are_independent_stale_safe_and_replayable() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = Store::new(persistence::open(&path).unwrap());
        let blank = Schedule::default();
        assert_eq!(
            capture_at_heading(&store.connection, "task", "Task", None, None, None)
                .unwrap()
                .dates,
            blank
        );
        let target = Target::Task { id: "task".into() };
        let deadline = Schedule {
            deadline: Some("2028-03-01".into()),
            ..blank.clone()
        };
        let dates = Schedule {
            start_date: Some("2028-02-29".into()),
            tonight_date: Some("2028-02-29".into()),
            ..deadline.clone()
        };
        let invalid = Schedule {
            deadline: Some("2029-02-29".into()),
            ..dates.clone()
        };
        let write = apply_schedule(&mut store, &target, &blank, &deadline, None).unwrap();
        assert_eq!(write.value, ScheduleResult::Saved);
        assert_eq!(read_tasks(&store.connection).unwrap()[0].dates, deadline);
        let invalid_write = apply_schedule(&mut store, &target, &deadline, &invalid, None).unwrap();
        assert_eq!(invalid_write.value, ScheduleResult::InvalidDate);
        assert_eq!(invalid_write.history.revision, write.history.revision);
        let saved = apply_schedule(&mut store, &target, &deadline, &dates, None).unwrap();
        let repeat = apply_schedule(&mut store, &target, &deadline, &dates, None).unwrap();
        assert_eq!(repeat.value, ScheduleResult::Saved);
        assert_eq!(repeat.history.revision, saved.history.revision);
        let stale = apply_schedule(&mut store, &target, &deadline, &blank, None).unwrap();
        assert_eq!(
            stale.value,
            ScheduleResult::Changed {
                dates: dates.clone()
            }
        );
        assert_eq!(stale.history.revision, saved.history.revision);

        let cleared = apply_schedule(&mut store, &target, &dates, &deadline, None).unwrap();
        assert_eq!(read_tasks(&store.connection).unwrap()[0].dates, deadline);
        let undo = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                cleared.history.revision,
                read_tasks,
            )
            .unwrap();
        assert_eq!(read_tasks(&store.connection).unwrap()[0].dates, dates);
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undo.history.revision,
                read_tasks,
            )
            .unwrap();
        let conflict = Schedule {
            start_date: Some("2028-03-02".into()),
            ..deadline.clone()
        };
        assert_eq!(
            apply_schedule(&mut store, &target, &deadline, &conflict, None)
                .unwrap()
                .value,
            ScheduleResult::Saved
        );
        let trashed = set_trashed(&store.connection, "task", true).unwrap();
        assert_eq!(trashed.dates, conflict);
        assert!(apply_schedule(&mut store, &target, &conflict, &blank, None).is_err());
        drop(store);
        let reopened = persistence::open(&path).unwrap();
        let task = set_trashed(&reopened, "task", false).unwrap();
        assert_eq!(task.id, "task");
        assert_eq!(task.dates, conflict);
    }

    #[test]
    fn project_pause_clears_its_start_and_tonight_with_replay_and_keeps_child_dates() {
        let directory = tempfile::tempdir().unwrap();
        let mut store =
            Store::new(persistence::open(&directory.path().join("pacery.sqlite3")).unwrap());
        store
            .connection
            .execute_batch(
                "INSERT INTO projects (id, title, position) VALUES ('project', 'Project', 1);
             INSERT INTO tasks (id, title, project_id, start_date, deadline, tonight_date)
             VALUES ('child', 'Child', 'project', '2028-03-01', '2028-03-03', '2028-03-01');",
            )
            .unwrap();
        let blank = Schedule::default();
        let child_dates = read_active_tasks(&store.connection, false)
            .unwrap()
            .remove(0)
            .dates;
        let target = Target::Project {
            id: "project".into(),
        };
        let dates = Schedule {
            start_date: Some("2028-02-29".into()),
            deadline: Some("2028-03-02".into()),
            tonight_date: Some("2028-02-29".into()),
        };
        let updated = apply_schedule(&mut store, &target, &blank, &dates, None).unwrap();
        assert_eq!(updated.value, ScheduleResult::Saved);
        assert!(apply_project_pause(&mut store, "project", true, &blank).is_err());
        assert_eq!(store.history.state().revision, updated.history.revision);
        let paused = apply_project_pause(&mut store, "project", true, &dates).unwrap();
        let deadline = Schedule {
            deadline: dates.deadline.clone(),
            ..blank.clone()
        };
        assert!(paused.value[0].paused);
        assert_eq!(paused.value[0].dates, deadline);
        let repeat = apply_project_pause(&mut store, "project", true, &dates).unwrap();
        assert_eq!(repeat.history.revision, paused.history.revision);
        let undo = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                paused.history.revision,
                |connection| TaskProjection::read(connection, None),
            )
            .unwrap();
        let project = projects::read(&store.connection, false).unwrap().remove(0);
        assert!(!project.paused);
        assert_eq!(project.dates, dates);
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undo.history.revision,
                |connection| TaskProjection::read(connection, None),
            )
            .unwrap();
        let resumed = apply_project_pause(&mut store, "project", false, &deadline).unwrap();
        assert!(!resumed.value[0].paused);
        assert_eq!(resumed.value[0].dates, deadline);
        assert_eq!(
            read_active_tasks(&store.connection, false).unwrap()[0].dates,
            child_dates
        );
    }

    #[test]
    fn task_pause_replays_atomically_and_resume_preserves_legacy_schedule() {
        let directory = tempfile::tempdir().unwrap();
        let mut store =
            Store::new(persistence::open(&directory.path().join("pacery.sqlite3")).unwrap());
        store
            .connection
            .execute_batch(
                "INSERT INTO tasks (id, title, start_date, deadline, tonight_date) VALUES
               ('first', 'First', '2028-02-29', '2028-03-02', '2028-02-29'),
               ('second', 'Second', '2028-02-29', '2028-03-02', '2028-02-29');
             CREATE TRIGGER reject_pause BEFORE UPDATE OF paused ON tasks WHEN OLD.id='second'
             BEGIN SELECT RAISE(ABORT,'injected failure'); END;",
            )
            .unwrap();
        let targets = || {
            ["first", "second", "first"]
                .map(|id| TaskScheduleSnapshot {
                    id: id.into(),
                    expected: Schedule {
                        start_date: Some("2028-02-29".into()),
                        deadline: Some("2028-03-02".into()),
                        tonight_date: Some("2028-02-29".into()),
                    },
                })
                .into_iter()
                .collect::<Vec<_>>()
        };
        assert!(apply_tasks_pause(&mut store, targets(), true, None).is_err());
        assert!(
            read_tasks(&store.connection)
                .unwrap()
                .iter()
                .all(|task| !task.paused && task.dates.start_date.is_some())
        );
        store
            .connection
            .execute_batch("DROP TRIGGER reject_pause")
            .unwrap();
        let paused = apply_tasks_pause(&mut store, targets(), true, None).unwrap();
        assert_eq!(paused.value.len(), 2);
        assert!(paused.value.iter().all(|task| task.paused
            && task.dates.start_date.is_none()
            && task.dates.tonight_date.is_none()
            && task.dates.deadline.as_deref() == Some("2028-03-02")));
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                paused.history.revision,
                read_tasks,
            )
            .unwrap();
        assert!(
            read_tasks(&store.connection)
                .unwrap()
                .iter()
                .all(|task| !task.paused && task.dates.tonight_date.is_some())
        );
        store
            .connection
            .execute_batch("UPDATE tasks SET paused=1 WHERE id='second'")
            .unwrap();
        let resumed = apply_tasks_pause(&mut store, targets(), false, None).unwrap();
        assert!(
            resumed
                .value
                .iter()
                .all(|task| !task.paused && task.dates.start_date.as_deref() == Some("2028-02-29"))
        );
    }

    #[test]
    fn batch_start_updates_are_atomic_and_keep_deadlines_and_tonight() {
        let directory = tempfile::tempdir().unwrap();
        let mut store =
            Store::new(persistence::open(&directory.path().join("pacery.sqlite3")).unwrap());
        store
            .connection
            .execute_batch(
                "INSERT INTO tasks (id,title,start_date,deadline,tonight_date) VALUES
              ('first','First','2028-02-29','2028-03-01','2028-02-29'),
              ('second','Second','2028-02-29','2028-03-01',NULL);
             CREATE TRIGGER reject_start BEFORE UPDATE OF start_date ON tasks WHEN OLD.id='second'
             BEGIN SELECT RAISE(ABORT,'injected failure'); END;",
            )
            .unwrap();
        let targets = || {
            ["first", "second", "first"]
                .into_iter()
                .map(|id| TaskScheduleSnapshot {
                    id: id.into(),
                    expected: Schedule {
                        start_date: Some("2028-02-29".into()),
                        deadline: Some("2028-03-01".into()),
                        tonight_date: (id == "first").then(|| "2028-02-29".into()),
                    },
                })
                .collect()
        };
        let proposed = Some("2028-03-02".into());
        assert!(apply_task_starts(&mut store, targets(), proposed.clone(), None).is_err());
        assert_eq!(store.history.state().revision, 0);
        assert!(
            read_tasks(&store.connection)
                .unwrap()
                .iter()
                .all(|item| item.dates.start_date.as_deref() == Some("2028-02-29"))
        );
        store
            .connection
            .execute_batch("DROP TRIGGER reject_start")
            .unwrap();
        let write = apply_task_starts(&mut store, targets(), proposed.clone(), None).unwrap();
        assert_eq!(write.value.len(), 2);
        assert!(
            write
                .value
                .iter()
                .all(|item| item.dates.start_date == proposed
                    && item.dates.deadline.as_deref() == Some("2028-03-01"))
        );
        assert_eq!(
            write.value[0].dates.tonight_date.as_deref(),
            Some("2028-02-29")
        );
        let retry = apply_task_starts(&mut store, targets(), proposed, None).unwrap();
        assert_eq!(retry.history.revision, write.history.revision);
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                write.history.revision,
                read_tasks,
            )
            .unwrap();
        assert!(
            read_tasks(&store.connection)
                .unwrap()
                .iter()
                .all(|item| item.dates.start_date.as_deref() == Some("2028-02-29"))
        );
    }

    fn capture_in_container(
        connection: &Connection,
        id: &str,
        title: &str,
        area_id: Option<&str>,
        project_id: Option<&str>,
    ) -> rusqlite::Result<Task> {
        capture_at_heading(connection, id, title, area_id, project_id, None)
    }

    fn capture_in_area(
        connection: &Connection,
        id: &str,
        title: &str,
        area: Option<&str>,
    ) -> rusqlite::Result<Task> {
        capture_in_container(connection, id, title, area, None)
    }

    fn capture(connection: &Connection, id: &str, title: &str) -> rusqlite::Result<Task> {
        capture_in_area(connection, id, title, None)
    }

    #[test]
    fn batch_move_appends_in_order_and_rolls_back_and_replays_the_entire_batch() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = session(&path);
        store.connection.execute_batch(
            "INSERT INTO areas (id,name,position) VALUES ('area','Area',0);
             INSERT INTO projects (id,title,position) VALUES ('project','Project',0),('other','Other',1);
             INSERT INTO headings (id,project_id,title,position) VALUES ('first','project','First',0),('second','project','Second',1);
             INSERT INTO tasks (rowid,id,title) VALUES (10,'one','One'),(20,'two','Two');
             INSERT INTO tasks (rowid,id,title,project_id,heading_id) VALUES (30,'existing','Existing','project','first');",
        ).unwrap();
        let batch = || {
            ["two", "one", "two"]
                .into_iter()
                .map(|id| MoveSource {
                    id: id.into(),
                    from: Destination::Inbox,
                })
                .collect()
        };
        let destination = Destination::Project {
            id: "project".into(),
            heading_id: Some("first".into()),
        };
        assert!(
            apply_move(
                &mut store,
                batch(),
                &Destination::Project {
                    id: "other".into(),
                    heading_id: Some("first".into())
                },
                None,
                None,
            )
            .is_err()
        );
        store.connection.execute_batch(
            "CREATE TRIGGER fail_second_move BEFORE UPDATE OF heading_id ON tasks WHEN old.id='one'
             BEGIN SELECT RAISE(ABORT, 'second write failed'); END;",
        ).unwrap();
        assert!(apply_move(&mut store, batch(), &destination, None, None).is_err());
        assert_eq!(
            read_tasks(&store.connection)
                .unwrap()
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["two", "one"]
        );
        assert!(!store.history.state().can_undo);
        store
            .connection
            .execute_batch("DROP TRIGGER fail_second_move;")
            .unwrap();
        let result = apply_move(&mut store, batch(), &destination, None, None).unwrap();
        assert_eq!(result.value.moved, 2);
        let existing_order = |connection: &Connection| -> Vec<String> {
            read_active_tasks(connection, false)
                .unwrap()
                .into_iter()
                .filter(|task| task.heading_id.as_deref() == Some("first"))
                .map(|task| task.id)
                .collect()
        };
        assert_eq!(
            existing_order(&store.connection),
            ["existing", "two", "one"]
        );
        let retry = apply_move(&mut store, batch(), &destination, None, None).unwrap();
        assert_eq!(retry.value.moved, 0);
        assert_eq!(retry.history.revision, result.history.revision);
        assert!(
            apply_move(
                &mut store,
                batch(),
                &Destination::Area { id: "area".into() },
                None,
                None,
            )
            .is_err()
        );
        let undone = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                result.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(
            read_tasks(&store.connection)
                .unwrap()
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["two", "one"]
        );
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undone.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(
            existing_order(&store.connection),
            ["existing", "two", "one"]
        );

        let one = || {
            vec![MoveSource {
                id: "one".into(),
                from: destination.clone(),
            }]
        };
        let in_project = Destination::Project {
            id: "project".into(),
            heading_id: Some("second".into()),
        };
        apply_move(&mut store, one(), &in_project, None, None).unwrap();
        apply_move(
            &mut store,
            vec![MoveSource {
                id: "one".into(),
                from: in_project,
            }],
            &Destination::Area { id: "area".into() },
            None,
            None,
        )
        .unwrap();
        drop(store);
        let store = session(&path);
        assert_eq!(existing_order(&store.connection), ["existing", "two"]);
        let row: (i64, String, Option<String>, Option<String>) = store
            .connection
            .query_row(
                "SELECT rowid,area_id,project_id,heading_id FROM tasks WHERE id='one'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(row, (10, "area".into(), None, None));
    }

    #[test]
    fn positioned_moves_keep_batch_order_replay_positions_and_update_progress() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = session(&path);
        store.connection.execute_batch(
            "INSERT INTO projects (id,title,position) VALUES ('project','Project',0);
             INSERT INTO headings (id,project_id,title,position) VALUES ('heading','project','Section',0);
             INSERT INTO tasks (rowid,id,title) VALUES (10,'one','One'),(20,'two','Two');
             INSERT INTO tasks (rowid,id,title,project_id,heading_id) VALUES
                (30,'lower','Lower','project','heading'),(40,'upper','Upper','project','heading');",
        ).unwrap();
        let destination = Destination::Project {
            id: "project".into(),
            heading_id: Some("heading".into()),
        };
        let batch = |from: &Destination| {
            ["two", "one"]
                .into_iter()
                .map(|id| MoveSource {
                    id: id.into(),
                    from: from.clone(),
                })
                .collect()
        };
        let placement = |id: &str, side: &str| -> Placement {
            serde_json::from_value(serde_json::json!({"taskId":id,"side":side})).unwrap()
        };
        let positions = |store: &Store| {
            let mut statement = store.connection.prepare(
                "SELECT id, position FROM tasks ORDER BY coalesce(position,rowid) DESC, rowid DESC"
            ).unwrap();
            statement
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
                })
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap()
        };
        let progress = |projects: &[Project]| {
            let progress = projects.first().unwrap().progress.as_ref().unwrap();
            (progress.completed, progress.total)
        };
        let original = positions(&store);
        assert!(
            apply_move(
                &mut store,
                batch(&Destination::Inbox),
                &destination,
                None,
                Some(&placement("two", "before"))
            )
            .is_err()
        );
        assert_eq!(positions(&store), original);
        assert!(!store.history.state().can_undo);

        store.connection.execute_batch(
            "CREATE TRIGGER reject_anchor_position BEFORE UPDATE OF position ON tasks WHEN OLD.id='lower'
             BEGIN SELECT RAISE(ABORT, 'anchor position write failed'); END;",
        ).unwrap();
        assert!(
            apply_move(
                &mut store,
                batch(&Destination::Inbox),
                &destination,
                None,
                Some(&placement("lower", "before")),
            )
            .is_err()
        );
        assert_eq!(positions(&store), original);
        assert!(!store.history.state().can_undo);
        store
            .connection
            .execute_batch("DROP TRIGGER reject_anchor_position")
            .unwrap();

        let inserted = apply_move(
            &mut store,
            batch(&Destination::Inbox),
            &destination,
            None,
            Some(&placement("lower", "before")),
        )
        .unwrap();
        assert_eq!(progress(&inserted.value.projection.projects), (0, 4));
        let order =
            |store: &Store| task_move::ordered_ids(&store.connection, &destination).unwrap();
        assert_eq!(order(&store), ["upper", "two", "one", "lower"]);
        let inserted_positions = positions(&store);
        let replay = |store: &mut Store, direction, revision| {
            store
                .history
                .replay(&mut store.connection, direction, revision, |_| Ok(()))
                .unwrap()
        };
        let undone = replay(&mut store, Direction::Undo, inserted.history.revision);
        assert_eq!(positions(&store), original);
        assert_eq!(
            serde_json::to_value(&undone.value).unwrap()["ids"],
            serde_json::json!(["two", "one"])
        );
        replay(&mut store, Direction::Redo, undone.history.revision);
        assert_eq!(positions(&store), inserted_positions);

        let reordered = apply_move(
            &mut store,
            batch(&destination),
            &destination,
            None,
            Some(&placement("lower", "after")),
        )
        .unwrap();
        assert_eq!(order(&store), ["upper", "lower", "two", "one"]);
        let retry = apply_move(
            &mut store,
            batch(&destination),
            &destination,
            None,
            Some(&placement("lower", "after")),
        )
        .unwrap();
        assert_eq!(retry.value.moved, 0);
        assert_eq!(retry.history.revision, reordered.history.revision);

        for (id, action, expected) in [
            ("upper", TaskAction::Complete, (1, 4)),
            ("lower", TaskAction::Cancel, (1, 3)),
            ("two", TaskAction::Trash, (1, 2)),
            ("two", TaskAction::RestoreFromTrash, (1, 3)),
            ("upper", TaskAction::Trash, (0, 2)),
            ("upper", TaskAction::RestoreFromTrash, (1, 3)),
        ] {
            let result = apply_task_batch(&mut store, vec![id.into()], action, None).unwrap();
            assert_eq!(progress(&result.projects), expected);
        }
        drop(store);
        let store = session(&path);
        assert_eq!(order(&store), ["two", "one"]);
        assert_eq!(
            progress(&projects::read(&store.connection, false).unwrap()),
            (1, 3)
        );
    }

    #[test]
    fn deleting_a_heading_keeps_all_tasks_and_replays_their_membership() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = session(&path);
        store.connection.execute_batch(
            "INSERT INTO projects (id,title,position) VALUES ('project','Project',0),('other','Other',1);
             INSERT INTO headings (id,project_id,title,position) VALUES ('heading','project','Heading',3);
             INSERT INTO tasks (rowid,id,title,project_id,heading_id) VALUES
                (22,'one','One','project','heading'), (36,'two','Two','project','heading');
             UPDATE tasks SET trashed_at=created_at WHERE id='two';",
        ).unwrap();
        assert!(
            capture_at_heading(
                &store.connection,
                "invalid",
                "Wrong",
                None,
                Some("other"),
                Some("heading")
            )
            .is_err()
        );
        assert!(
            store
                .connection
                .execute("UPDATE tasks SET project_id='other' WHERE id='one'", [])
                .is_err()
        );
        let initial = headings::impact(&store.connection, "heading").unwrap();
        let task = capture_at_heading(
            &store.connection,
            "three",
            "Three",
            None,
            Some("project"),
            Some("heading"),
        )
        .unwrap();
        assert_eq!(task.heading_id.as_deref(), Some("heading"));
        assert!(matches!(
            apply_heading_delete(&mut store, "heading", &initial, None)
                .unwrap()
                .value,
            HeadingDeleteResult::Changed { .. }
        ));
        let expected = headings::impact(&store.connection, "heading").unwrap();
        store.connection.execute_batch(
            "CREATE TRIGGER reject_detach BEFORE UPDATE OF heading_id ON tasks WHEN old.id='two'
             BEGIN SELECT RAISE(ABORT, 'test detach failure'); END;",
        ).unwrap();
        assert!(apply_heading_delete(&mut store, "heading", &expected, None).is_err());
        assert_eq!(
            headings::impact(&store.connection, "heading").unwrap(),
            expected
        );
        assert!(!store.history.state().can_undo);
        store
            .connection
            .execute_batch("DROP TRIGGER reject_detach;")
            .unwrap();
        let removed = apply_heading_delete(&mut store, "heading", &expected, None).unwrap();
        assert!(
            Heading::get(&store.connection, "heading")
                .unwrap()
                .is_none()
        );
        let active = read_active_tasks(&store.connection, false).unwrap();
        assert_eq!(
            active
                .iter()
                .map(|task| (
                    task.id.as_str(),
                    task.project_id.as_deref(),
                    task.heading_id.as_deref()
                ))
                .collect::<Vec<_>>(),
            [
                ("three", Some("project"), None),
                ("one", Some("project"), None)
            ]
        );
        assert_eq!(read_trash(&store.connection).unwrap()[0].heading_id, None);
        let undo = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                removed.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(
            headings::impact(&store.connection, "heading").unwrap(),
            expected
        );
        assert_eq!(
            Heading::get(&store.connection, "heading")
                .unwrap()
                .unwrap()
                .position,
            3
        );
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undo.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        drop(store);
        let store = session(&path);
        assert!(
            Heading::get(&store.connection, "heading")
                .unwrap()
                .is_none()
        );
        assert_eq!(
            read_trash(&store.connection).unwrap()[0]
                .project_id
                .as_deref(),
            Some("project")
        );
    }

    #[test]
    fn project_end_revalidates_the_batch_and_replays_project_and_tasks_together() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = session(&path);
        store.connection.execute_batch(
            "INSERT INTO projects (id,title,position,paused) VALUES ('project','Project',0,1);
             INSERT INTO tasks (rowid,id,title,project_id) VALUES
                (11,'first','First','project'), (22,'second','Second','project'),
                (33,'ended','Historical','project'), (44,'trash','Trashed','project');
             UPDATE tasks SET status='completed', ended_at='2020-01-01T00:00:00.000Z' WHERE id='ended';
             UPDATE tasks SET trashed_at=created_at WHERE id='trash';",
        ).unwrap();
        let status = |connection: &Connection, id: &str| -> (String, Option<String>) {
            connection
                .query_row(
                    "SELECT status, ended_at FROM tasks WHERE id=?1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap()
        };
        let preview = project_lifecycle::impact(&store.connection, "project").unwrap();
        assert_eq!(
            preview
                .tasks
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["second", "first"]
        );
        store
            .connection
            .execute("UPDATE tasks SET title='Renamed' WHERE id='second'", [])
            .unwrap();
        let stale =
            apply_project_end(&mut store, "project", ProjectEnd::Complete, &preview, None).unwrap();
        let ProjectEndResult::Changed { impact: updated } = stale.value else {
            panic!("changed preview accepted");
        };
        assert_eq!(stale.history.revision, 0);
        store
            .connection
            .execute_batch(
                "CREATE TRIGGER fail_task_end BEFORE UPDATE OF status ON tasks WHEN new.id='second'
             BEGIN SELECT RAISE(ABORT, 'second task failed'); END;",
            )
            .unwrap();
        assert!(
            apply_project_end(&mut store, "project", ProjectEnd::Complete, &updated, None).is_err()
        );
        assert_eq!(status(&store.connection, "first"), ("pending".into(), None));
        assert_eq!(
            projects::read(&store.connection, false).unwrap()[0].status,
            "pending"
        );
        assert_eq!(store.history.state().revision, 0);
        store
            .connection
            .execute_batch("DROP TRIGGER fail_task_end;")
            .unwrap();
        let ended =
            apply_project_end(&mut store, "project", ProjectEnd::Complete, &updated, None).unwrap();
        assert!(matches!(ended.value, ProjectEndResult::Applied { .. }));
        assert!(projects::read(&store.connection, false).unwrap().is_empty());
        let finished = projects::read(&store.connection, true).unwrap().remove(0);
        let timestamp = finished.ended_at.clone();
        assert_eq!(
            status(&store.connection, "first"),
            ("completed".into(), timestamp.clone())
        );
        assert_eq!(
            status(&store.connection, "second"),
            ("completed".into(), timestamp.clone())
        );
        assert!(finished.paused);
        assert_eq!(
            status(&store.connection, "ended").1.as_deref(),
            Some("2020-01-01T00:00:00.000Z")
        );
        assert_eq!(status(&store.connection, "trash"), ("pending".into(), None));
        let retry =
            apply_project_end(&mut store, "project", ProjectEnd::Complete, &updated, None).unwrap();
        assert_eq!(retry.history.revision, ended.history.revision);
        let undone = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                retry.history.revision,
                |connection| TaskProjection::read(connection, Some(Archive::Logbook)),
            )
            .unwrap();
        assert_eq!(
            projects::read(&store.connection, false).unwrap()[0].status,
            "pending"
        );
        assert_eq!(status(&store.connection, "first"), ("pending".into(), None));
        let redone = store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undone.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(status(&store.connection, "first").1, timestamp);
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                redone.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        let canceled =
            apply_project_end(&mut store, "project", ProjectEnd::Cancel, &updated, None).unwrap();
        assert!(!canceled.history.can_redo);
        drop(store);

        let store = session(&path);
        assert_eq!(
            projects::read(&store.connection, true).unwrap()[0].status,
            "canceled"
        );
        assert_eq!(status(&store.connection, "first").0, "canceled");
        assert_eq!(
            project_lifecycle::history(&store.connection).unwrap().len(),
            1
        );
        project_lifecycle::reopen(&store.connection, "project").unwrap();
        assert_eq!(
            projects::read(&store.connection, false).unwrap()[0].status,
            "pending"
        );
        assert_eq!(status(&store.connection, "first").0, "canceled");
    }

    #[test]
    fn project_capture_restores_to_the_same_project_or_inbox_if_unavailable() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = session(&path);
        store.connection.execute_batch(
            "INSERT INTO areas (id, name, position) VALUES ('work', 'Work', 0), ('home', 'Home', 1);
             INSERT INTO projects (id, title, position, area_id) VALUES ('project', 'Project', 0, 'work');",
        ).unwrap();
        let created = store
            .history
            .record(
                &mut store.connection,
                &["task".into()],
                None,
                |connection| {
                    capture_in_container(connection, "task", "Project child", None, Some("project"))
                },
            )
            .unwrap();
        assert_eq!(created.value.project_id.as_deref(), Some("project"));
        assert!(
            capture_in_container(
                &store.connection,
                "invalid",
                "Invalid",
                Some("work"),
                Some("project")
            )
            .is_err()
        );
        assert!(read_tasks(&store.connection).unwrap().is_empty());
        let undone = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                created.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undone.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        set_trashed(&store.connection, "task", true).unwrap();
        store
            .connection
            .execute(
                "UPDATE projects SET area_id = 'home' WHERE id = 'project'",
                [],
            )
            .unwrap();
        drop(store);

        let store = session(&path);
        assert_eq!(
            set_trashed(&store.connection, "task", false)
                .unwrap()
                .project_id
                .as_deref(),
            Some("project")
        );
        set_trashed(&store.connection, "task", true).unwrap();
        store
            .connection
            .execute("UPDATE areas SET archived_at = 'now' WHERE id = 'home'", [])
            .unwrap();
        assert!(
            capture_in_container(&store.connection, "hidden", "Hidden", None, Some("project"))
                .is_err()
        );
        assert_eq!(
            set_trashed(&store.connection, "task", false)
                .unwrap()
                .project_id,
            None
        );
        assert_eq!(read_tasks(&store.connection).unwrap()[0].id, "task");

        store
            .connection
            .execute("UPDATE areas SET archived_at = NULL WHERE id = 'home'", [])
            .unwrap();
        capture_in_container(&store.connection, "orphan", "Orphan", None, Some("project")).unwrap();
        set_trashed(&store.connection, "orphan", true).unwrap();
        store
            .connection
            .execute("DELETE FROM projects WHERE id = 'project'", [])
            .unwrap();
        assert_eq!(
            set_trashed(&store.connection, "orphan", false)
                .unwrap()
                .project_id,
            None
        );
        assert_eq!(read_tasks(&store.connection).unwrap()[0].id, "orphan");
    }

    #[test]
    fn area_capture_undo_trash_and_fallback_keep_identity_and_order() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = session(&path);
        store.connection.execute_batch(
            "INSERT INTO areas (id, name, position) VALUES ('work', 'Work', 0), ('home', 'Home', 1);",
        ).unwrap();
        capture(&store.connection, "inbox", "Inbox").unwrap();
        let capture = store
            .history
            .record(
                &mut store.connection,
                &["area-task".into()],
                None,
                |connection| capture_in_area(connection, "area-task", "领域任务", Some("work")),
            )
            .unwrap();
        assert_eq!(capture.value.area_id.as_deref(), Some("work"));
        let duplicate =
            capture_in_area(&store.connection, "area-task", "Repeat", Some("home")).unwrap();
        assert_eq!(duplicate.area_id.as_deref(), Some("work"));
        assert!(
            capture_in_area(&store.connection, "invalid", "Rejected", Some("missing")).is_err()
        );
        assert_eq!(read_tasks(&store.connection).unwrap().len(), 1);
        let undo = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                capture.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(
            read_active_tasks(&store.connection, false).unwrap().len(),
            1
        );
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undo.history.revision,
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(
            read_active_tasks(&store.connection, false).unwrap()[0]
                .area_id
                .as_deref(),
            Some("work")
        );
        set_trashed(&store.connection, "area-task", true).unwrap();
        assert_eq!(
            read_trash(&store.connection).unwrap()[0].area_id.as_deref(),
            Some("work")
        );
        drop(store);

        let store = session(&path);
        let restored = set_trashed(&store.connection, "area-task", false).unwrap();
        assert_eq!(
            (restored.id.as_str(), restored.area_id.as_deref()),
            ("area-task", Some("work"))
        );
        set_trashed(&store.connection, "area-task", true).unwrap();
        store
            .connection
            .execute("UPDATE areas SET archived_at = 'now' WHERE id = 'work'", [])
            .unwrap();
        assert!(capture_in_area(&store.connection, "hidden", "Rejected", Some("work")).is_err());
        assert_eq!(
            set_trashed(&store.connection, "area-task", false)
                .unwrap()
                .area_id,
            None
        );
        let inbox = read_tasks(&store.connection).unwrap();
        assert_eq!(
            inbox
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["area-task", "inbox"]
        );

        capture_in_area(&store.connection, "orphan", "Lost area", Some("home")).unwrap();
        set_trashed(&store.connection, "orphan", true).unwrap();
        store
            .connection
            .execute("DELETE FROM areas WHERE id = 'home'", [])
            .unwrap();
        assert_eq!(
            set_trashed(&store.connection, "orphan", false)
                .unwrap()
                .area_id,
            None
        );
        assert_eq!(read_tasks(&store.connection).unwrap()[0].id, "orphan");
    }

    #[test]
    fn restore_rolls_back_a_partial_write_and_persists_retry_receipts() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = session(&path);
        let Store {
            connection,
            history,
            ..
        } = &mut store;
        history
            .record(connection, &["live".into()], None, |connection| {
                capture(connection, "live", "Current workspace")
            })
            .unwrap();
        let prior_revision = history.state().revision;
        connection
            .execute_batch(
                "INSERT INTO purged_task_ids VALUES ('live-purged');
             CREATE TRIGGER fail_restore BEFORE INSERT ON tasks WHEN new.id = 'restored-two'
             BEGIN SELECT RAISE(ABORT, 'second restore insert failed'); END;",
            )
            .unwrap();
        let donor = persistence::open(&directory.path().join("donor.sqlite3")).unwrap();
        donor
            .execute_batch(
                r#"INSERT INTO tasks (rowid, id, title, created_at, notes, checklist)
               VALUES (40, 'restored-one', '原任务', '2026-11-30T00:00:00.000Z', 'notes',
                       '[{"id":"item","text":"检查","done":true}]'),
                      (60, 'restored-two', 'Second task', '2026-11-30T00:00:00.000Z', '', '[]');
               UPDATE tasks SET status = 'completed', ended_at = created_at, trashed_at = created_at
               WHERE id = 'restored-two';
               INSERT INTO purged_task_ids VALUES ('donor-purged');"#,
            )
            .unwrap();
        store.staged_backup = Some(StagedBackup {
            id: "request".into(),
            connection: donor,
        });
        assert!(!store.restore("stale").unwrap());
        assert!(store.restore("request").is_err());
        let tasks = read_tasks(&store.connection).unwrap();
        assert_eq!(
            tasks
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["live"]
        );
        assert_eq!(store.history.state().revision, prior_revision);
        assert!(store.history.state().can_undo);
        let ids = |connection: &Connection, table: &str| -> Vec<String> {
            connection
                .prepare(&format!("SELECT id FROM {table} ORDER BY id"))
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        assert_eq!(ids(&store.connection, "purged_task_ids"), ["live-purged"]);
        assert!(ids(&store.connection, "restore_receipts").is_empty());

        store
            .connection
            .execute_batch("DROP TRIGGER fail_restore")
            .unwrap();
        assert!(store.restore("request").unwrap());
        assert!(store.staged_backup.is_none());
        assert_eq!(store.history.state().revision, prior_revision + 1);
        assert!(!store.history.state().can_undo);
        assert!(!store.history.state().can_redo);
        assert_eq!(
            ids(&store.connection, "tasks"),
            ["restored-one", "restored-two"]
        );
        assert_eq!(ids(&store.connection, "purged_task_ids"), ["donor-purged"]);
        assert_eq!(ids(&store.connection, "restore_receipts"), ["request"]);
        capture(&store.connection, "later", "Added after restoring").unwrap();
        assert!(store.restore("request").unwrap());
        drop(store);

        let mut store = session(&path);
        assert!(store.restore("request").unwrap());
        let tasks = read_tasks(&store.connection).unwrap();
        assert_eq!(
            tasks
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["later", "restored-one"]
        );
        assert_eq!(tasks[1].notes, "notes");
        assert!(tasks[1].checklist[0].done);
        let trash = read_trash(&store.connection).unwrap();
        assert_eq!(trash[0].id, "restored-two");
        assert_eq!(trash[0].status, "completed");
        assert_eq!(trash[0].ended_at, trash[0].trashed_at);
    }

    #[test]
    fn repeated_capture_preserves_one_task_after_restart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let store = persistence::open(&path).unwrap();
        assert!(read_tasks(&store).unwrap().is_empty());
        capture(&store, "first", "寄样品").unwrap();
        capture(&store, "second", "Review notes").unwrap();
        drop(store);

        let reopened = persistence::open(&path).unwrap();
        let retry = capture(&reopened, "first", "寄样品").unwrap();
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
        let store = persistence::open(&directory.path().join("pacery.sqlite3")).unwrap();
        store
            .execute_batch("CREATE TRIGGER reject_capture BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'test failure'); END;")
            .unwrap();
        assert!(capture(&store, "first", "Capture").is_err());
        assert!(read_tasks(&store).unwrap().is_empty());
        store.execute_batch("DROP TRIGGER reject_capture;").unwrap();
        capture(&store, "first", "Capture").unwrap();
        assert_eq!(read_tasks(&store).unwrap().len(), 1);
    }

    #[test]
    fn edits_title_and_multiline_notes_without_moving_the_task() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let store = persistence::open(&path).unwrap();
        capture(&store, "first", "Draft").unwrap();
        capture(&store, "second", "Newer capture").unwrap();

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
        let store = persistence::open(&path).unwrap();
        capture(&store, "first", "Complete this").unwrap();
        capture(&store, "second", "Cancel this").unwrap();

        let finished = apply_task_action(&store, "first", TaskAction::Complete).unwrap();
        let retried = apply_task_action(&store, "first", TaskAction::Complete).unwrap();
        assert_eq!(finished.status, "completed");
        assert!(finished.ended_at.is_some());
        assert_eq!(finished.ended_at, retried.ended_at);
        let original_capture = capture(&store, "first", "Complete this").unwrap();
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
        let store = persistence::open(&path).unwrap();
        for id in ["a", "b", "c", "finished"] {
            capture(&store, id, id).unwrap();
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
        let mut store = session(&path);
        for id in ["first", "second", "untargeted"] {
            capture(&store.connection, id, id).unwrap();
        }
        store
            .connection
            .execute_batch(
                "CREATE TRIGGER refuse_second_write
                 BEFORE UPDATE OF trashed_at ON tasks
                 WHEN OLD.id = 'second'
                 BEGIN SELECT RAISE(ABORT, 'injected write failure'); END;",
            )
            .unwrap();

        let ids = Vec::from(["first", "first", "second"].map(str::to_owned));
        let error = apply_task_batch(&mut store, ids.clone(), TaskAction::Trash, None)
            .err()
            .unwrap();
        assert!(error.to_string().contains("injected write failure"));
        assert!(read_trash(&store.connection).unwrap().is_empty());
        assert_eq!(read_tasks(&store.connection).unwrap().len(), 3);

        store
            .connection
            .execute_batch("DROP TRIGGER refuse_second_write")
            .unwrap();
        let trashed = apply_task_batch(&mut store, ids.clone(), TaskAction::Trash, None)
            .unwrap()
            .value;
        let replay = apply_task_batch(&mut store, ids.clone(), TaskAction::Trash, None)
            .unwrap()
            .value;
        assert_eq!(
            trashed
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["first", "second"]
        );
        assert_eq!(trashed[0].trashed_at, replay[0].trashed_at);
        assert_eq!(trashed[1].trashed_at, replay[1].trashed_at);
        assert_eq!(read_tasks(&store.connection).unwrap()[0].id, "untargeted");

        drop(store);
        let mut store = session(&path);
        assert_eq!(read_trash(&store.connection).unwrap().len(), 2);
        apply_task_batch(&mut store, ids, TaskAction::RestoreFromTrash, None).unwrap();
        assert_eq!(
            read_tasks(&store.connection)
                .unwrap()
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["untargeted", "second", "first"],
        );
    }

    fn session(path: &std::path::Path) -> Store {
        Store::new(persistence::open(path).unwrap())
    }

    fn record_capture(store: &mut Store, id: &str) -> rusqlite::Result<WriteResult<Task>> {
        store.history.record(
            &mut store.connection,
            &[id.to_owned()],
            None,
            |connection| capture(connection, id, id),
        )
    }

    #[test]
    fn history_retains_100_actions_and_only_a_new_write_clears_redo() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = session(&directory.path().join("pacery.sqlite3"));
        capture(&store.connection, "task", "0").unwrap();
        let ids = ["task".to_owned()];
        for number in 1..=101 {
            store
                .history
                .record(&mut store.connection, &ids, None, |connection| {
                    edit(connection, "task", &number.to_string(), "")
                })
                .unwrap();
        }

        for number in (1..=100).rev() {
            let revision = store.history.state().revision;
            let undo = store
                .history
                .replay(&mut store.connection, Direction::Undo, revision, |_| Ok(()))
                .unwrap();
            assert_eq!(undo.history.can_undo, number > 1);
            assert_eq!(
                read_tasks(&store.connection).unwrap()[0].title,
                number.to_string()
            );
        }
        assert!(store.history.state().can_redo);
        let revision = store.history.state().revision;
        let no_op = store
            .history
            .record(&mut store.connection, &ids, None, |connection| {
                edit(connection, "task", "1", "")
            })
            .unwrap()
            .history;
        assert_eq!(no_op.revision, revision);
        assert!(no_op.can_redo);
        assert!(
            store
                .history
                .record(&mut store.connection, &ids, None, |connection| {
                    edit(connection, "missing", "Failure", "")
                })
                .is_err()
        );
        assert_eq!(store.history.state().revision, revision);

        for number in 2..=101 {
            let revision = store.history.state().revision;
            let redo = store
                .history
                .replay(&mut store.connection, Direction::Redo, revision, |_| Ok(()))
                .unwrap();
            assert_eq!(redo.history.can_redo, number < 101);
            assert_eq!(
                read_tasks(&store.connection).unwrap()[0].title,
                number.to_string()
            );
        }
        let revision = store.history.state().revision;
        store
            .history
            .replay(&mut store.connection, Direction::Undo, revision, |_| Ok(()))
            .unwrap();
        let new_write = store
            .history
            .record(&mut store.connection, &ids, None, |connection| {
                edit(connection, "task", "New branch", "备注")
            })
            .unwrap()
            .history;
        assert!(new_write.can_undo);
        assert!(!new_write.can_redo);
    }

    #[test]
    fn batch_replay_rolls_back_and_preserves_order_timestamps_and_retry() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = session(&directory.path().join("pacery.sqlite3"));
        for id in ["first", "second", "untargeted"] {
            record_capture(&mut store, id).unwrap();
        }
        let ids = Vec::from(["first", "second"].map(str::to_owned));
        let finished = apply_task_batch(&mut store, ids, TaskAction::Complete, None).unwrap();
        store
            .connection
            .execute_batch(
                "CREATE TRIGGER reject_second_undo BEFORE UPDATE OF status ON tasks
             WHEN OLD.id = 'second' AND NEW.status = 'pending'
             BEGIN SELECT RAISE(ABORT, 'undo write failed'); END;",
            )
            .unwrap();

        let revision = finished.history.revision;
        let result =
            store
                .history
                .replay(&mut store.connection, Direction::Undo, revision, read_tasks);
        assert!(
            result
                .err()
                .unwrap()
                .to_string()
                .contains("undo write failed")
        );
        assert_eq!(read_tasks(&store.connection).unwrap().len(), 1);
        assert_eq!(read_history(&store.connection).unwrap().len(), 2);
        assert_eq!(store.history.state().revision, revision);
        assert!(!store.history.state().can_redo);

        store
            .connection
            .execute_batch("DROP TRIGGER reject_second_undo")
            .unwrap();
        let undo = store
            .history
            .replay(&mut store.connection, Direction::Undo, revision, read_tasks)
            .unwrap();
        let retry = store
            .history
            .replay(&mut store.connection, Direction::Undo, revision, read_tasks)
            .unwrap();
        assert_eq!(undo.history.revision, retry.history.revision);
        let inbox = read_tasks(&store.connection).unwrap();
        assert_eq!(
            inbox
                .iter()
                .map(|task| task.id.as_str())
                .collect::<Vec<_>>(),
            ["untargeted", "second", "first"]
        );
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undo.history.revision,
                read_history,
            )
            .unwrap();
        let history = read_history(&store.connection).unwrap();
        assert_eq!(history[0].ended_at, finished.value[1].ended_at);
        assert_eq!(history[1].ended_at, finished.value[0].ended_at);
    }

    #[test]
    fn capture_replay_preserves_checklist_and_deduplicates_after_restart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = session(&path);
        let capture = record_capture(&mut store, "task").unwrap();
        let item = ChecklistItem {
            id: Uuid::nil().to_string(),
            text: "寄样品".into(),
            done: true,
        };
        write_checklist(&mut store.connection, "task", &[], &[item]).unwrap();
        let undo = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                capture.history.revision,
                read_tasks,
            )
            .unwrap();
        assert!(read_tasks(&store.connection).unwrap().is_empty());
        assert!(record_capture(&mut store, "task").is_err());
        let redo = store
            .history
            .replay(
                &mut store.connection,
                Direction::Redo,
                undo.history.revision,
                read_tasks,
            )
            .unwrap();
        let restored = read_tasks(&store.connection).unwrap();
        assert_eq!(restored[0].checklist[0].text, "寄样品");
        assert!(restored[0].checklist[0].done);
        store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                redo.history.revision,
                read_tasks,
            )
            .unwrap();
        drop(store);
        let mut reopened = session(&path);
        assert!(!reopened.history.state().can_undo);
        assert!(!reopened.history.state().can_redo);
        assert!(read_tasks(&reopened.connection).unwrap().is_empty());
        assert!(record_capture(&mut reopened, "task").is_err());
    }

    #[test]
    fn permanent_purge_forgets_dependent_history_and_keeps_independent_actions() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = session(&directory.path().join("pacery.sqlite3"));
        for id in ["first", "second", "untargeted", "redo_candidate"] {
            record_capture(&mut store, id).unwrap();
        }
        let revision = store.history.state().revision;
        store
            .history
            .replay(&mut store.connection, Direction::Undo, revision, |_| Ok(()))
            .unwrap();
        let ids = Vec::from(["first", "second"].map(str::to_owned));
        let trashed = apply_task_batch(&mut store, ids, TaskAction::Trash, None).unwrap();
        let target = PurgeTarget {
            id: "first".into(),
            trashed_at: trashed.value[0].trashed_at.clone().unwrap(),
        };
        record_capture(&mut store, "later").unwrap();
        let revision = store.history.state().revision;
        let undo = store
            .history
            .replay(&mut store.connection, Direction::Undo, revision, |_| Ok(()))
            .unwrap();
        assert!(undo.history.can_redo);
        apply_purge(&mut store, &[target]).unwrap();
        let history = store.history.state();
        assert!(!history.can_redo);
        let undo = store
            .history
            .replay(
                &mut store.connection,
                Direction::Undo,
                history.revision,
                |_| Ok(()),
            )
            .unwrap();
        assert!(!undo.history.can_undo);
        assert_eq!(read_trash(&store.connection).unwrap()[0].id, "second");
        assert!(read_tasks(&store.connection).unwrap().is_empty());
        assert!(record_capture(&mut store, "first").is_err());
    }

    #[test]
    fn purge_is_atomic_for_the_confirmed_trash_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        for id in ["first", "second", "untargeted"] {
            capture(&store, id, id).unwrap();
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
        assert!(capture(&store, "first", "Replay cannot restore this").is_err());
        assert!(set_trashed(&store, "first", false).is_err());
        assert_eq!(read_trash(&store).unwrap()[0].id, "untargeted");
    }

    #[test]
    fn checklist_persists_order_and_supports_independent_reversal() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let mut store = persistence::open(&path).unwrap();
        capture(&store, "task", "Task").unwrap();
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
