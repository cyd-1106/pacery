use std::path::{Path, PathBuf};

use rusqlite::backup::{Backup, StepResult};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::fs;
use tauri::{State, Url, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

use crate::inbox::{self, InboxStore, Task};
use crate::persistence::SCHEMA_VERSION;

const BACKUP_APPLICATION_ID: i32 = 0x5041_4342;
const EXTENSION: &str = "pacery-backup";
const WRITE_ERROR: &str = "Couldn’t create the backup. Try again or choose another location.";
const INVALID_BACKUP: &str = "This backup is damaged or isn’t a Pacery backup.";

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackupPreview {
    file_name: String,
    inbox: usize,
    completed: usize,
    canceled: usize,
    trash: usize,
}

pub(crate) fn copy(source: &Connection, destination: &mut Connection) -> rusqlite::Result<()> {
    // The store serializes Pacery's writes. Copy every page in one step to preserve rowids and WAL data.
    match Backup::new(source, destination)?.step(-1)? {
        StepResult::Done => Ok(()),
        _ => Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
            None,
        )),
    }
}

fn seal(connection: Connection) -> rusqlite::Result<()> {
    let journal: String =
        connection.query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))?;
    if journal != "delete" {
        return Err(rusqlite::Error::InvalidQuery);
    }
    connection.pragma_update(None, "application_id", BACKUP_APPLICATION_ID)?;
    connection.close().map_err(|(_, error)| error)
}

fn publish(
    temporary: NamedTempFile,
    connection: Connection,
    destination: &Path,
) -> Result<(), &'static str> {
    seal(connection).map_err(|_| WRITE_ERROR)?;
    inspect(temporary.path()).map_err(|_| WRITE_ERROR)?;
    temporary.as_file().sync_all().map_err(|_| WRITE_ERROR)?;
    temporary.persist(destination).map_err(|_| WRITE_ERROR)?;
    Ok(())
}

fn inspect(path: &Path) -> Result<BackupPreview, &'static str> {
    fn read(connection: &Connection, file_name: String) -> rusqlite::Result<BackupPreview> {
        let integrity: String =
            connection.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
        if integrity != "ok" {
            return Err(rusqlite::Error::InvalidQuery);
        }
        // Both persisted tables are required, including IDs that prevent capture retries after purge.
        let conflict: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks INNER JOIN purged_task_ids USING (id))",
            [],
            |row| row.get(0),
        )?;
        if conflict {
            return Err(rusqlite::Error::InvalidQuery);
        }
        let mut tasks = connection.prepare(
            "SELECT id, title, notes, status, ended_at, trashed_at, checklist, created_at
             FROM tasks",
        )?;
        let mut preview = BackupPreview {
            file_name,
            ..BackupPreview::default()
        };
        for task in tasks.query_map([], |row| {
            let _: String = row.get(7)?;
            Task::read(row)
        })? {
            let task = task?;
            match (task.status.as_str(), task.trashed_at.is_some()) {
                ("pending" | "completed" | "canceled", true) => preview.trash += 1,
                ("pending", false) => preview.inbox += 1,
                ("completed", false) => preview.completed += 1,
                ("canceled", false) => preview.canceled += 1,
                _ => return Err(rusqlite::Error::InvalidQuery),
            }
        }
        Ok(preview)
    }

    if !fs::metadata(path).is_ok_and(|metadata| metadata.is_file()) {
        return Err(INVALID_BACKUP);
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI;
    let mut uri = Url::from_file_path(path).map_err(|_| INVALID_BACKUP)?;
    // A sealed backup is a standalone file. Ignore adjacent SQLite journals and never create sidecars.
    uri.set_query(Some("immutable=1"));
    let connection =
        Connection::open_with_flags(uri.as_str(), flags).map_err(|_| INVALID_BACKUP)?;
    connection
        .pragma_update(None, "trusted_schema", false)
        .map_err(|_| INVALID_BACKUP)?;
    let id: i32 = connection
        .pragma_query_value(None, "application_id", |row| row.get(0))
        .map_err(|_| INVALID_BACKUP)?;
    if id != BACKUP_APPLICATION_ID {
        return Err(INVALID_BACKUP);
    }
    let version: i32 = connection
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|_| INVALID_BACKUP)?;
    if version != SCHEMA_VERSION {
        return Err("This backup uses an unsupported database version.");
    }
    read(
        &connection,
        path.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
    )
    .map_err(|_| INVALID_BACKUP)
}

async fn choose_backup(window: WebviewWindow, save: bool) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dialog = window
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter("Pacery Backup", &[EXTENSION]);
        let file = if save {
            dialog
                .set_title("Create Pacery Backup")
                .set_file_name("Pacery Backup.pacery-backup")
                .blocking_save_file()
        } else {
            dialog
                .set_title("Preview Pacery Backup")
                .blocking_pick_file()
        };
        file.map(|file| {
            file.into_path()
                .map_err(|_| "Choose a local file.".to_owned())
        })
        .transpose()
    })
    .await
    .map_err(|_| "Couldn’t open the file dialog.")?
}

#[tauri::command]
pub(crate) async fn create_backup(
    window: WebviewWindow,
    store: State<'_, InboxStore>,
) -> Result<bool, String> {
    let Some(destination) = choose_backup(window, true).await? else {
        return Ok(false);
    };
    if !destination
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case(EXTENSION))
    {
        return Err("Choose a file name ending in .pacery-backup.".into());
    }
    let (temporary, connection, destination) = tauri::async_runtime::spawn_blocking(move || {
        let parent = destination.parent().ok_or(WRITE_ERROR)?;
        let temporary = NamedTempFile::new_in(parent).map_err(|_| WRITE_ERROR)?;
        let connection = Connection::open(temporary.path()).map_err(|_| WRITE_ERROR)?;
        Ok::<_, &str>((temporary, connection, destination))
    })
    .await
    .map_err(|_| WRITE_ERROR)??;
    let connection = inbox::copy_database(store, connection)
        .await
        .map_err(|_| WRITE_ERROR)?;
    tauri::async_runtime::spawn_blocking(move || {
        publish(temporary, connection, &destination)?;
        Ok(true)
    })
    .await
    .map_err(|_| WRITE_ERROR)?
}

#[tauri::command]
pub(crate) async fn preview_backup(window: WebviewWindow) -> Result<Option<BackupPreview>, String> {
    let Some(path) = choose_backup(window, false).await? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || inspect(&path).map(Some).map_err(str::to_owned))
        .await
        .map_err(|_| "Couldn’t finish checking the backup.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;

    #[test]
    fn backup_preserves_wal_records_rowids_tombstones_and_original_database() {
        let source_dir = tempfile::tempdir().unwrap();
        let source = persistence::open(&source_dir.path().join("pacery.sqlite3")).unwrap();
        source.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
        source.execute_batch(
            r#"INSERT INTO tasks (rowid, id, title, checklist) VALUES
                  (2, 'a', '待办', '[{"id":"check","text":"复核","done":true}]'),
                  (25, 'b', 'Finished', '[]'), (42, 'c', 'Canceled', '[]'), (55, 'd', 'Trash', '[]');
                UPDATE tasks SET status = 'completed', ended_at = created_at WHERE id IN ('b','d');
                UPDATE tasks SET status = 'canceled', ended_at = created_at WHERE id = 'c';
                UPDATE tasks SET trashed_at = created_at WHERE id = 'd';
                INSERT INTO purged_task_ids VALUES ('purged');"#,
        ).unwrap();
        assert!(
            source_dir
                .path()
                .join("pacery.sqlite3-wal")
                .metadata()
                .unwrap()
                .len()
                > 32
        );

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("项目 #1.pacery-backup");
        let temporary = NamedTempFile::new_in(directory.path()).unwrap();
        let mut destination = Connection::open(temporary.path()).unwrap();
        copy(&source, &mut destination).unwrap();
        source
            .execute(
                "INSERT INTO tasks (id, title) VALUES ('later', 'Later')",
                [],
            )
            .unwrap();
        fs::write(&path, "previous").unwrap();
        publish(temporary, destination, &path).unwrap();

        let preview = inspect(&path).unwrap();
        assert_eq!(preview.file_name, "项目 #1.pacery-backup");
        assert_eq!(
            (
                preview.inbox,
                preview.completed,
                preview.canceled,
                preview.trash
            ),
            (1, 1, 1, 1)
        );
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
        let saved = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let rowids: Vec<i64> = saved
            .prepare("SELECT rowid FROM tasks ORDER BY rowid DESC")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(rowids, [55, 42, 25, 2]);
        let purged: String = saved
            .query_row("SELECT id FROM purged_task_ids", [], |row| row.get(0))
            .unwrap();
        assert_eq!(purged, "purged");
        let count: i64 = source
            .query_row("SELECT count(*) FROM tasks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 5);
        assert!(inspect(&source_dir.path().join("pacery.sqlite3")).is_err());
    }

    #[test]
    fn backup_rejects_corrupt_and_unsupported_data_before_replacing_a_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("backup.pacery-backup");
        fs::write(&path, "not a database").unwrap();
        assert_eq!(inspect(&path).unwrap_err(), INVALID_BACKUP);

        let temporary = NamedTempFile::new_in(directory.path()).unwrap();
        let connection = persistence::open(temporary.path()).unwrap();
        connection
            .pragma_update(None, "user_version", SCHEMA_VERSION + 1)
            .unwrap();
        seal(connection).unwrap();
        assert_eq!(
            inspect(temporary.path()).unwrap_err(),
            "This backup uses an unsupported database version."
        );

        let connection = Connection::open(temporary.path()).unwrap();
        connection
            .pragma_update(None, "user_version", SCHEMA_VERSION)
            .unwrap();
        connection
            .execute(
                "INSERT INTO tasks (id, title, checklist) VALUES ('bad', 'Bad', '[1]')",
                [],
            )
            .unwrap();
        assert_eq!(
            publish(temporary, connection, &path).unwrap_err(),
            WRITE_ERROR
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "not a database");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}
