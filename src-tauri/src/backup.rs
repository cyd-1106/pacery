use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::backup::{Backup, StepResult};
use rusqlite::{Connection, OpenFlags, Transaction, params};
use serde::Serialize;
use tauri::{State, Url, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;
use uuid::Uuid;

use crate::areas;
use crate::headings;
use crate::inbox::{self, InboxStore, Task};
use crate::persistence::{
    AREA_SCHEMA_VERSION, DAY_PLAN_SCHEMA_VERSION, HEADING_SCHEMA_VERSION, PROJECT_SCHEMA_VERSION,
    SCHEMA_VERSION, TAG_SCHEMA_VERSION, TASK_POSITION_SCHEMA_VERSION,
};
use crate::projects;
use crate::today_order;

const BACKUP_APPLICATION_ID: i32 = 0x5041_4342;
const EXTENSION: &str = "pacery-backup";
const WRITE_ERROR: &str = "Couldn’t create the backup. Try again or choose another location.";
const INVALID_BACKUP: &str = "This backup is damaged or isn’t a Pacery backup.";
const FIRST_BACKUP_VERSION: i32 = 6;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupSummary {
    file_name: String,
    inbox: usize,
    standalone: usize,
    area_tasks: usize,
    areas: usize,
    projects: usize,
    headings: usize,
    project_tasks: usize,
    completed: usize,
    canceled: usize,
    trash: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackupPreview {
    restore_id: String,
    #[serde(flatten)]
    summary: BackupSummary,
}

pub(crate) struct StagedBackup {
    pub(crate) id: String,
    pub(crate) connection: Connection,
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
    connection.execute("DELETE FROM restore_receipts", [])?;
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

fn inspect(path: &Path) -> Result<BackupSummary, &'static str> {
    summarize(&open_file(path)?, path)
}

fn summarize(connection: &Connection, path: &Path) -> Result<BackupSummary, &'static str> {
    let version = check_version(connection)?;
    let file_name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    fn read(
        connection: &Connection,
        file_name: String,
        version: i32,
    ) -> rusqlite::Result<BackupSummary> {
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
        if version >= crate::persistence::SCHEDULE_SCHEMA_VERSION {
            for table in ["tasks", "projects"] {
                let start = crate::schedule::valid_date("start_date");
                let deadline = crate::schedule::valid_date("deadline");
                let tonight = crate::schedule::valid_date("tonight_date");
                let invalid: bool = connection.query_row(
                    &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE NOT ({start} AND {deadline} AND {tonight}))"),
                    [],
                    |row| row.get(0),
                )?;
                if invalid {
                    return Err(rusqlite::Error::InvalidQuery);
                }
            }
        }
        let mut preview = BackupSummary {
            file_name,
            ..BackupSummary::default()
        };
        if connection.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err(rusqlite::Error::InvalidQuery);
        }
        let area_column = if version >= AREA_SCHEMA_VERSION {
            preview.areas = areas::read(connection, true)?.len();
            "area_id"
        } else {
            "NULL"
        };
        let project_column = if version >= PROJECT_SCHEMA_VERSION {
            preview.projects = projects::read_backup(connection, version)?.len();
            "project_id"
        } else {
            "NULL"
        };
        let heading_column = if version >= HEADING_SCHEMA_VERSION {
            preview.headings = headings::read(connection, true)?.len();
            let mismatched: bool = connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM tasks t JOIN headings h ON h.id = t.heading_id
                   WHERE t.project_id IS NOT h.project_id)",
                [],
                |row| row.get(0),
            )?;
            if mismatched {
                return Err(rusqlite::Error::InvalidQuery);
            }
            "heading_id"
        } else {
            "NULL"
        };
        let dates = crate::schedule::backup_columns(version);
        let placement = if version >= DAY_PLAN_SCHEMA_VERSION {
            today_order::all(connection)?;
            "standalone, paused"
        } else {
            "0, 0"
        };
        if version >= TAG_SCHEMA_VERSION {
            crate::tags::Catalog::read(connection)?.validate(connection)?;
        }
        let mut tasks = connection.prepare(&format!(
            "SELECT id, title, notes, status, ended_at, trashed_at, checklist, {area_column}, {project_column}, {heading_column}, {dates}, {placement}, created_at, rowid
             FROM tasks",
        ))?;
        for task in tasks.query_map([], |row| {
            let _: String = row.get(15)?;
            let _: i64 = row.get(16)?;
            Task::read(row)
        })? {
            let task = task?;
            match (task.status.as_str(), task.trashed_at.is_some()) {
                ("pending" | "completed" | "canceled", true) => preview.trash += 1,
                ("pending", false) if task.project_id.is_some() => preview.project_tasks += 1,
                ("pending", false) if task.area_id.is_some() => preview.area_tasks += 1,
                ("pending", false) if task.standalone => preview.standalone += 1,
                ("pending", false) => preview.inbox += 1,
                ("completed", false) => preview.completed += 1,
                ("canceled", false) => preview.canceled += 1,
                _ => return Err(rusqlite::Error::InvalidQuery),
            }
        }
        Ok(preview)
    }
    read(connection, file_name, version).map_err(|_| INVALID_BACKUP)
}

fn open_file(path: &Path) -> Result<Connection, &'static str> {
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
    Ok(connection)
}

fn check_version(connection: &Connection) -> Result<i32, &'static str> {
    let id: i32 = connection
        .pragma_query_value(None, "application_id", |row| row.get(0))
        .map_err(|_| INVALID_BACKUP)?;
    if id != BACKUP_APPLICATION_ID {
        return Err(INVALID_BACKUP);
    }
    let version: i32 = connection
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|_| INVALID_BACKUP)?;
    if !(FIRST_BACKUP_VERSION..=SCHEMA_VERSION).contains(&version) {
        return Err("This backup uses an unsupported database version.");
    }
    Ok(version)
}

fn stage(path: &Path) -> Result<(StagedBackup, BackupPreview), &'static str> {
    let source = open_file(path)?;
    check_version(&source)?;
    // An empty SQLite filename creates a private temporary database that is removed on close.
    let mut connection = Connection::open("").map_err(|_| INVALID_BACKUP)?;
    copy(&source, &mut connection).map_err(|_| INVALID_BACKUP)?;
    connection
        .pragma_update(None, "trusted_schema", false)
        .map_err(|_| INVALID_BACKUP)?;
    let summary = summarize(&connection, path)?;
    let restore_id = Uuid::new_v4().to_string();
    let staged = StagedBackup {
        id: restore_id.clone(),
        connection,
    };
    Ok((
        staged,
        BackupPreview {
            restore_id,
            summary,
        },
    ))
}

pub(crate) fn replace_tasks(
    transaction: &Transaction<'_>,
    staged: &StagedBackup,
) -> rusqlite::Result<()> {
    let version: i32 = staged
        .connection
        .pragma_query_value(None, "user_version", |row| row.get(0))?;
    transaction.execute_batch(
        "DELETE FROM today_order; DELETE FROM tags; DELETE FROM tasks; DELETE FROM purged_task_ids; DELETE FROM headings; DELETE FROM projects; DELETE FROM areas;",
    )?;
    let area_column = if version >= AREA_SCHEMA_VERSION {
        let mut insert = transaction.prepare(
            "INSERT INTO areas (id, name, position, archived_at) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for area in areas::read(&staged.connection, true)? {
            insert.execute(params![area.id, area.name, area.position, area.archived_at])?;
        }
        "area_id"
    } else {
        "NULL"
    };
    let project_column = if version >= PROJECT_SCHEMA_VERSION {
        let mut insert = transaction.prepare(
            "INSERT INTO projects (id, title, notes, area_id, position, archived_at, paused, status, ended_at, start_date, deadline, tonight_date)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        )?;
        for project in projects::read_backup(&staged.connection, version)? {
            insert.execute(params![
                project.id,
                project.title,
                project.notes,
                project.area_id,
                project.position,
                project.archived_at,
                project.paused,
                project.status,
                project.ended_at,
                project.dates.start_date,
                project.dates.deadline,
                project.dates.tonight_date
            ])?;
        }
        "project_id"
    } else {
        "NULL"
    };
    let heading_column = if version >= HEADING_SCHEMA_VERSION {
        for heading in headings::read(&staged.connection, true)? {
            heading.insert(transaction)?;
        }
        "heading_id"
    } else {
        "NULL"
    };
    let position_column = if version >= TASK_POSITION_SCHEMA_VERSION {
        "position"
    } else {
        "NULL"
    };
    let dates = crate::schedule::backup_columns(version);
    let placement = if version >= DAY_PLAN_SCHEMA_VERSION {
        for plan in today_order::all(&staged.connection)? {
            today_order::write(transaction, &plan.day, &plan.entries)?;
        }
        "standalone, paused"
    } else {
        "0, 0"
    };
    {
        let mut read = staged.connection.prepare(&format!(
            "SELECT rowid, id, title, created_at, notes, status, ended_at, trashed_at, checklist, {area_column}, {project_column}, {heading_column}, {position_column}, {dates}, {placement}
             FROM tasks ORDER BY rowid",
        ))?;
        let mut rows = read.query([])?;
        let mut insert = transaction.prepare(
            "INSERT INTO tasks (rowid, id, title, created_at, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, position, start_date, deadline, tonight_date, standalone, paused)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
        )?;
        while let Some(row) = rows.next()? {
            insert.execute(params![
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, Option<String>>(10)?,
                row.get::<_, Option<String>>(11)?,
                row.get::<_, Option<i64>>(12)?,
                row.get::<_, Option<String>>(13)?,
                row.get::<_, Option<String>>(14)?,
                row.get::<_, Option<String>>(15)?,
                row.get::<_, bool>(16)?,
                row.get::<_, bool>(17)?,
            ])?;
        }
    }
    if version >= TAG_SCHEMA_VERSION {
        crate::tags::Catalog::read(&staged.connection)?.restore(transaction)?;
    }
    let mut read = staged
        .connection
        .prepare("SELECT id FROM purged_task_ids")?;
    let mut rows = read.query([])?;
    let mut insert = transaction.prepare("INSERT INTO purged_task_ids (id) VALUES (?1)")?;
    while let Some(row) = rows.next()? {
        insert.execute([row.get::<_, String>(0)?])?;
    }
    transaction.execute(
        "INSERT INTO restore_receipts (id) VALUES (?1)",
        [&staged.id],
    )?;
    Ok(())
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
                .set_title(crate::localized("Create Pacery Backup", "创建 Pacery 备份"))
                .set_file_name("Pacery Backup.pacery-backup")
                .blocking_save_file()
        } else {
            dialog
                .set_title(crate::localized(
                    "Preview Pacery Backup",
                    "预览 Pacery 备份",
                ))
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
pub(crate) async fn preview_backup(
    window: WebviewWindow,
    store: State<'_, InboxStore>,
) -> Result<Option<BackupPreview>, String> {
    let Some(path) = choose_backup(window, false).await? else {
        return Ok(None);
    };
    let (staged, preview) = tauri::async_runtime::spawn_blocking(move || stage(&path))
        .await
        .map_err(|_| "Couldn’t finish checking the backup.")??;
    inbox::stage_restore(store, staged).await?;
    Ok(Some(preview))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;

    fn remove_heading_schema(connection: &Connection) {
        connection
            .execute_batch(
                "DROP TRIGGER project_delete_headings;
             DROP TRIGGER task_heading_insert;
             DROP TRIGGER task_heading_update;
             DROP INDEX tasks_heading_id;
             ALTER TABLE tasks DROP COLUMN heading_id;
             ALTER TABLE tasks DROP COLUMN position;
             ALTER TABLE tasks DROP COLUMN standalone;
             ALTER TABLE tasks DROP COLUMN paused;
             DROP TABLE today_order;
             DROP TABLE headings;",
            )
            .unwrap();
    }

    #[test]
    fn backup_preserves_wal_records_rowids_tombstones_and_original_database() {
        let source_dir = tempfile::tempdir().unwrap();
        let source = persistence::open(&source_dir.path().join("pacery.sqlite3")).unwrap();
        source.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
        source.execute_batch(
            r#"INSERT INTO areas (id, name, position) VALUES ('work', '工作', 4);
                INSERT INTO projects (id, title, notes, position, area_id, archived_at, paused, status, ended_at)
                  VALUES ('project', '计划', 'note', 3, 'work', 'archived', 1, 'completed', '2026-11-30T00:00:00.000Z');
                UPDATE projects SET deadline = '2028-03-01' WHERE id = 'project';
                INSERT INTO headings (id, project_id, title, position) VALUES ('heading','project','小节',1);
                INSERT INTO tasks (rowid, id, title, checklist) VALUES
                  (2, 'a', '待办', '[{"id":"check","text":"复核","done":true}]'),
                  (25, 'b', 'Finished', '[]'), (42, 'c', 'Canceled', '[]'), (55, 'd', 'Trash', '[]');
                UPDATE tasks SET status = 'completed', ended_at = created_at WHERE id IN ('b','d');
                UPDATE tasks SET status = 'canceled', ended_at = created_at WHERE id = 'c';
                UPDATE tasks SET trashed_at = created_at WHERE id = 'd';
                UPDATE tasks SET standalone = 1, paused = 1 WHERE id = 'c';
                INSERT INTO today_order VALUES ('2028-02-29', '["task:a","project:project"]');
                UPDATE tasks SET area_id = 'work', start_date = '2028-02-29', tonight_date = '2028-02-29' WHERE id = 'a';
                UPDATE tasks SET project_id = 'project', heading_id = 'heading', position = -12 WHERE id = 'b';
                INSERT INTO purged_task_ids VALUES ('purged');
                INSERT INTO tags VALUES ('office', 'Office', 'office');
                INSERT INTO task_tags VALUES ('office', 'b');
                INSERT INTO project_tags VALUES ('office', 'project');
                INSERT INTO restore_receipts VALUES ('a-previous-restore');"#,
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
        assert_eq!((preview.areas, preview.area_tasks), (1, 1));
        assert_eq!(preview.projects, 1);
        assert_eq!(preview.headings, 1);
        assert_eq!(
            (
                preview.inbox,
                preview.completed,
                preview.canceled,
                preview.trash
            ),
            (0, 1, 1, 1)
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
        let (staged, _) = stage(&path).unwrap();
        let mut restored = persistence::open(&source_dir.path().join("restored.sqlite3")).unwrap();
        let transaction = restored.transaction().unwrap();
        replace_tasks(&transaction, &staged).unwrap();
        transaction.commit().unwrap();
        assert_eq!(
            crate::tags::Catalog::read(&restored).unwrap(),
            crate::tags::Catalog::read(&source).unwrap()
        );
        assert_eq!(
            today_order::read(&restored, "2028-02-29").unwrap(),
            ["task:a", "project:project"]
        );
        assert!(
            restored
                .query_row(
                    "SELECT standalone AND paused FROM tasks WHERE id = 'c'",
                    [],
                    |row| row.get::<_, bool>(0)
                )
                .unwrap()
        );
        let dates = |table, id| {
            restored
                .query_row(
                    &format!(
                        "SELECT start_date, deadline, tonight_date FROM {table} WHERE id = ?1"
                    ),
                    [id],
                    |row| crate::schedule::Schedule::read(row, 0),
                )
                .unwrap()
        };
        assert_eq!(
            dates("projects", "project"),
            crate::schedule::Schedule {
                deadline: Some("2028-03-01".into()),
                ..Default::default()
            }
        );
        assert_eq!(
            dates("tasks", "a"),
            crate::schedule::Schedule {
                start_date: Some("2028-02-29".into()),
                tonight_date: Some("2028-02-29".into()),
                ..Default::default()
            }
        );
        let area: (String, i64) = restored.query_row(
            "SELECT areas.name, areas.position FROM tasks JOIN areas ON tasks.area_id = areas.id WHERE tasks.id = 'a'",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        assert_eq!(area, ("工作".to_owned(), 4));
        let project: (String, String, i64, String, bool) = restored
            .query_row(
                "SELECT projects.notes, projects.area_id, projects.position, projects.archived_at, projects.paused FROM tasks
             JOIN projects ON tasks.project_id = projects.id WHERE tasks.id = 'b'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            project,
            ("note".into(), "work".into(), 3, "archived".into(), true)
        );
        let restored_heading: (String, i64) = restored.query_row(
            "SELECT h.title, h.position FROM tasks t JOIN headings h ON h.id=t.heading_id WHERE t.id='b'",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        assert_eq!(restored_heading, ("小节".into(), 1));
        let position: i64 = restored
            .query_row("SELECT position FROM tasks WHERE id='b'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(position, -12);
        let completed = projects::read(&restored, true).unwrap().remove(0);
        assert_eq!(completed.status, "completed");
        assert_eq!(
            completed.ended_at.as_deref(),
            Some("2026-11-30T00:00:00.000Z")
        );
        let purged: String = saved
            .query_row("SELECT id FROM purged_task_ids", [], |row| row.get(0))
            .unwrap();
        assert_eq!(purged, "purged");
        let receipt_count: i64 = saved
            .query_row("SELECT count(*) FROM restore_receipts", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(receipt_count, 0);
        let count: i64 = source
            .query_row("SELECT count(*) FROM tasks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 5);
        assert!(inspect(&source_dir.path().join("pacery.sqlite3")).is_err());
    }

    #[test]
    fn stages_a_version_six_backup_and_restores_the_preview_even_if_file_changes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("version-six.pacery-backup");
        let old = persistence::open(&path).unwrap();
        remove_heading_schema(&old);
        old.execute_batch(
            "DROP INDEX tasks_project_id;
             ALTER TABLE tasks DROP COLUMN project_id;
             DROP VIEW active_projects;
             DROP TABLE projects;
             DROP TABLE restore_receipts;
             DROP INDEX tasks_area_id;
             ALTER TABLE tasks DROP COLUMN area_id;
             DROP TABLE areas;
             INSERT INTO tasks (rowid, id, title) VALUES (21, 'staged', 'Originally previewed');",
        )
        .unwrap();
        old.pragma_update(None, "user_version", FIRST_BACKUP_VERSION)
            .unwrap();
        old.pragma_update(None, "application_id", BACKUP_APPLICATION_ID)
            .unwrap();
        drop(old);

        let (staged, preview) = stage(&path).unwrap();
        assert_eq!(preview.summary.inbox, 1);
        fs::write(&path, "replacement file").unwrap();
        let mut live = persistence::open(&directory.path().join("live.sqlite3")).unwrap();
        let transaction = live.transaction().unwrap();
        replace_tasks(&transaction, &staged).unwrap();
        transaction.commit().unwrap();
        let row: (i64, String) = live
            .query_row(
                "SELECT rowid, title FROM tasks WHERE id = 'staged'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(row, (21, "Originally previewed".to_owned()));
        assert_eq!(fs::read_to_string(path).unwrap(), "replacement file");
    }

    #[test]
    fn restores_version_eight_area_tasks_into_the_project_schema() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("version-eight.pacery-backup");
        let previous = persistence::open(&path).unwrap();
        remove_heading_schema(&previous);
        previous
            .execute_batch(
                "DROP INDEX tasks_project_id;
             ALTER TABLE tasks DROP COLUMN project_id;
             DROP VIEW active_projects;
             DROP TABLE projects;
             INSERT INTO areas (id, name, position) VALUES ('area', 'Area', 2);
             INSERT INTO tasks (id, title, area_id) VALUES ('child', 'Direct task', 'area');",
            )
            .unwrap();
        previous
            .pragma_update(None, "user_version", AREA_SCHEMA_VERSION)
            .unwrap();
        seal(previous).unwrap();

        let (staged, preview) = stage(&path).unwrap();
        assert_eq!(
            (
                preview.summary.areas,
                preview.summary.area_tasks,
                preview.summary.projects
            ),
            (1, 1, 0)
        );
        let mut live = persistence::open(&directory.path().join("live.sqlite3")).unwrap();
        live.execute(
            "INSERT INTO projects (id, title, position) VALUES ('old', 'Old', 0)",
            [],
        )
        .unwrap();
        let transaction = live.transaction().unwrap();
        replace_tasks(&transaction, &staged).unwrap();
        transaction.commit().unwrap();
        assert!(projects::read(&live, true).unwrap().is_empty());
        let (area, project): (String, Option<String>) = live
            .query_row(
                "SELECT area_id, project_id FROM tasks WHERE id = 'child'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((area.as_str(), project), ("area", None));
    }

    #[test]
    fn restores_version_nine_projects_as_unpaused_and_keeps_archive_state() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("version-nine.pacery-backup");
        let previous = persistence::open(&path).unwrap();
        remove_heading_schema(&previous);
        previous.execute_batch(
            "ALTER TABLE projects DROP COLUMN paused;
             INSERT INTO projects (id,title,position,archived_at) VALUES ('project','Older',3,'archived');",
        ).unwrap();
        previous
            .pragma_update(None, "user_version", PROJECT_SCHEMA_VERSION)
            .unwrap();
        seal(previous).unwrap();
        let (staged, summary) = stage(&path).unwrap();
        assert_eq!(summary.summary.projects, 1);
        let mut live = persistence::open(&directory.path().join("live.sqlite3")).unwrap();
        let transaction = live.transaction().unwrap();
        replace_tasks(&transaction, &staged).unwrap();
        transaction.commit().unwrap();
        let projects = projects::read(&live, true).unwrap();
        assert!(!projects[0].paused);
        assert_eq!(projects[0].archived_at.as_deref(), Some("archived"));
    }

    #[test]
    fn restores_version_ten_project_availability_without_end_fields() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("version-ten.pacery-backup");
        let previous = persistence::open(&path).unwrap();
        remove_heading_schema(&previous);
        previous
            .execute_batch(
                "DROP VIEW active_projects;
             ALTER TABLE projects DROP COLUMN ended_at;
             ALTER TABLE projects DROP COLUMN status;
             INSERT INTO projects (id,title,position,paused) VALUES ('project','Older',2,1);",
            )
            .unwrap();
        previous
            .pragma_update(
                None,
                "user_version",
                crate::persistence::PROJECT_PAUSE_SCHEMA_VERSION,
            )
            .unwrap();
        seal(previous).unwrap();
        let (staged, _) = stage(&path).unwrap();
        let mut live = persistence::open(&directory.path().join("live.sqlite3")).unwrap();
        let transaction = live.transaction().unwrap();
        replace_tasks(&transaction, &staged).unwrap();
        transaction.commit().unwrap();
        let projects = projects::read(&live, false).unwrap();
        assert!(projects[0].paused);
        assert_eq!(
            (projects[0].status.as_str(), projects[0].ended_at.as_ref()),
            ("pending", None)
        );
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
