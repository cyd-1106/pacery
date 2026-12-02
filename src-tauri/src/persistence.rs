use std::path::Path;

use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use tempfile::NamedTempFile;

const APPLICATION_ID: i32 = 0x5041_4345;
pub(crate) const AREA_SCHEMA_VERSION: i32 = 8;
pub(crate) const PROJECT_SCHEMA_VERSION: i32 = 9;
pub(crate) const PROJECT_PAUSE_SCHEMA_VERSION: i32 = 10;
pub(crate) const PROJECT_LIFECYCLE_SCHEMA_VERSION: i32 = 11;
pub(crate) const HEADING_SCHEMA_VERSION: i32 = 12;
pub(crate) const TASK_POSITION_SCHEMA_VERSION: i32 = 13;
pub(crate) const SCHEDULE_SCHEMA_VERSION: i32 = 14;
pub(crate) const DAY_PLAN_SCHEMA_VERSION: i32 = 15;
pub(crate) const TAG_SCHEMA_VERSION: i32 = 16;
pub(crate) const SCHEMA_VERSION: i32 = 17;

// Shared by in-place upgrades and backup restore. The legacy columns remain
// available to the older-format readers and are empty in the current model.
pub(crate) fn flatten_legacy_areas(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
        "WITH ordered AS MATERIALIZED (
             SELECT p.id, row_number() OVER (
                 ORDER BY p.area_id IS NOT NULL, a.position, a.id, p.position, p.id
             ) - 1 AS new_position
             FROM projects p LEFT JOIN areas a ON a.id = p.area_id
         )
         UPDATE projects SET
             position = (SELECT new_position FROM ordered WHERE ordered.id = projects.id),
             archived_at = coalesce(archived_at, (SELECT archived_at FROM areas WHERE id = projects.area_id)),
             area_id = NULL
         WHERE EXISTS (SELECT 1 FROM areas);
         WITH legacy_tasks AS MATERIALIZED (
             SELECT t.rowid, row_number() OVER (
                 ORDER BY a.position, a.id, coalesce(t.position, t.rowid) DESC, t.rowid DESC
             ) AS sequence
             FROM tasks t JOIN areas a ON a.id = t.area_id
         ), inbox AS MATERIALIZED (
             SELECT coalesce(min(coalesce(position, rowid)), 0) AS last_position
             FROM tasks WHERE area_id IS NULL AND project_id IS NULL AND NOT standalone
         )
         UPDATE tasks SET position = inbox.last_position - legacy_tasks.sequence, area_id = NULL
         FROM legacy_tasks, inbox WHERE tasks.rowid = legacy_tasks.rowid;
         DELETE FROM areas;",
    )
}

fn snapshot_before_upgrade(path: &Path, version: i32) -> Result<(), Box<dyn std::error::Error>> {
    let parent = path
        .parent()
        .ok_or("Workspace database has no parent directory")?;
    let snapshot = NamedTempFile::new_in(parent)?;
    let mut destination = Connection::open(snapshot.path())?;
    // The caller holds the write reservation. A separate reader sees the complete
    // pre-migration state, including any committed pages still in the WAL.
    let source = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    crate::backup::copy(&source, &mut destination)?;
    let mode: String =
        destination.query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))?;
    if mode != "delete" {
        return Err("Could not seal the pre-upgrade workspace copy".into());
    }
    destination.close().map_err(|(_, error)| error)?;
    snapshot.as_file().sync_all()?;
    snapshot.persist(path.with_extension(format!("v{version}.sqlite3")))?;
    std::fs::File::open(parent)?.sync_all()?;
    Ok(())
}

pub(crate) fn open(path: &Path) -> Result<Connection, Box<dyn std::error::Error>> {
    let mut connection = Connection::open(path)?;
    connection.pragma_update(None, "foreign_keys", true)?;

    let migration = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let application_id: i32 =
        migration.pragma_query_value(None, "application_id", |row| row.get(0))?;
    let version: i32 = migration.pragma_query_value(None, "user_version", |row| row.get(0))?;

    match (application_id, version) {
        (APPLICATION_ID, 1..=SCHEMA_VERSION) => {}
        (0, 0) => {
            let has_schema: bool =
                migration.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema)", [], |row| {
                    row.get(0)
                })?;
            if has_schema {
                return Err(
                    "The database has an existing schema and is not a Pacery database".into(),
                );
            }
            migration.execute_batch(
                "CREATE TABLE tasks (
                    id TEXT PRIMARY KEY NOT NULL,
                    title TEXT NOT NULL CHECK (length(title) > 0),
                    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                ) STRICT;",
            )?;
            migration.pragma_update(None, "application_id", APPLICATION_ID)?;
        }
        (APPLICATION_ID, _) => {
            return Err(format!("Unsupported Pacery database schema version: {version}").into());
        }
        _ => return Err("The file is not a Pacery database".into()),
    }

    if (1..SCHEMA_VERSION).contains(&version) {
        snapshot_before_upgrade(path, version)?;
    }

    if version < 2 {
        migration.execute_batch("ALTER TABLE tasks ADD COLUMN notes TEXT NOT NULL DEFAULT '';")?;
    }
    if version < 3 {
        migration.execute_batch(
            "ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'completed', 'canceled'));
             ALTER TABLE tasks ADD COLUMN ended_at TEXT
                CHECK ((status = 'pending') = (ended_at IS NULL));",
        )?;
    }
    if version < 4 {
        migration.execute_batch("ALTER TABLE tasks ADD COLUMN trashed_at TEXT;")?;
    }
    if version < 5 {
        migration
            .execute_batch("CREATE TABLE purged_task_ids (id TEXT PRIMARY KEY NOT NULL) STRICT;")?;
    }
    if version < 6 {
        migration.execute_batch(
            "ALTER TABLE tasks ADD COLUMN checklist TEXT NOT NULL DEFAULT '[]'
             CHECK (json_valid(checklist) AND json_type(checklist) = 'array');",
        )?;
    }
    if version < 7 {
        migration.execute_batch(
            "CREATE TABLE restore_receipts (id TEXT PRIMARY KEY NOT NULL) STRICT;",
        )?;
    }
    if version < AREA_SCHEMA_VERSION {
        migration.execute_batch(
            "CREATE TABLE areas (
                 id TEXT PRIMARY KEY NOT NULL,
                 name TEXT NOT NULL CHECK (length(trim(name)) > 0),
                 position INTEGER NOT NULL,
                 archived_at TEXT
             ) STRICT;
             ALTER TABLE tasks ADD COLUMN area_id TEXT REFERENCES areas(id) ON DELETE SET NULL;
             CREATE INDEX tasks_area_id ON tasks(area_id);",
        )?;
    }
    if version < PROJECT_SCHEMA_VERSION {
        migration.execute_batch(
            "CREATE TABLE projects (
                 id TEXT PRIMARY KEY NOT NULL,
                 title TEXT NOT NULL CHECK (length(trim(title)) > 0),
                 notes TEXT NOT NULL DEFAULT '',
                 area_id TEXT REFERENCES areas(id) ON DELETE SET NULL,
                 position INTEGER NOT NULL,
                 archived_at TEXT
             ) STRICT;
             CREATE INDEX projects_area_id ON projects(area_id);
             CREATE VIEW active_projects AS
                 SELECT p.* FROM projects p WHERE p.archived_at IS NULL
                 AND (p.area_id IS NULL OR EXISTS (
                     SELECT 1 FROM areas a WHERE a.id = p.area_id AND a.archived_at IS NULL
                 ));
             ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL
                 CHECK (project_id IS NULL OR area_id IS NULL);
             CREATE INDEX tasks_project_id ON tasks(project_id);",
        )?;
    }
    if version < PROJECT_PAUSE_SCHEMA_VERSION {
        migration.execute_batch(
            "ALTER TABLE projects ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1));",
        )?;
    }
    if version < PROJECT_LIFECYCLE_SCHEMA_VERSION {
        migration.execute_batch(
            "ALTER TABLE projects ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'completed', 'canceled'));
             ALTER TABLE projects ADD COLUMN ended_at TEXT CHECK ((status = 'pending') = (ended_at IS NULL));
             DROP VIEW active_projects;
             CREATE VIEW active_projects AS
                 SELECT p.* FROM projects p WHERE p.status = 'pending' AND p.archived_at IS NULL
                 AND (p.area_id IS NULL OR EXISTS (
                     SELECT 1 FROM areas a WHERE a.id = p.area_id AND a.archived_at IS NULL
                 ));",
        )?;
    }
    if version < HEADING_SCHEMA_VERSION {
        migration.execute_batch(
            "CREATE TABLE headings (
                 id TEXT PRIMARY KEY NOT NULL,
                 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                 title TEXT NOT NULL CHECK (length(trim(title)) > 0),
                 position INTEGER NOT NULL
             ) STRICT;
             CREATE INDEX headings_project_id ON headings(project_id);
             ALTER TABLE tasks ADD COLUMN heading_id TEXT REFERENCES headings(id) ON DELETE SET NULL;
             CREATE INDEX tasks_heading_id ON tasks(heading_id);
             CREATE TRIGGER task_heading_insert BEFORE INSERT ON tasks
             WHEN NEW.heading_id IS NOT NULL AND NOT EXISTS (
                 SELECT 1 FROM headings WHERE id = NEW.heading_id AND project_id = NEW.project_id
             ) BEGIN SELECT RAISE(ABORT, 'heading must belong to the task project'); END;
             CREATE TRIGGER task_heading_update BEFORE UPDATE OF heading_id, project_id ON tasks
             WHEN NEW.heading_id IS NOT NULL AND NOT EXISTS (
                 SELECT 1 FROM headings WHERE id = NEW.heading_id AND project_id = NEW.project_id
             ) BEGIN SELECT RAISE(ABORT, 'heading must belong to the task project'); END;
             CREATE TRIGGER heading_project_fixed BEFORE UPDATE OF project_id ON headings
             WHEN NEW.project_id != OLD.project_id
             BEGIN SELECT RAISE(ABORT, 'heading project cannot change'); END;
             CREATE TRIGGER project_delete_headings BEFORE DELETE ON projects
             BEGIN UPDATE tasks SET heading_id = NULL WHERE project_id = OLD.id AND heading_id IS NOT NULL; END;",
        )?;
    }
    if version < TASK_POSITION_SCHEMA_VERSION {
        migration.execute_batch("ALTER TABLE tasks ADD COLUMN position INTEGER;")?;
    }
    if version < SCHEDULE_SCHEMA_VERSION {
        for table in ["tasks", "projects"] {
            for column in ["start_date", "deadline", "tonight_date"] {
                migration.execute_batch(&format!(
                    "ALTER TABLE {table} ADD COLUMN {column} TEXT CHECK ({predicate});",
                    predicate = crate::schedule::valid_date(column),
                ))?;
            }
        }
    }
    if version < DAY_PLAN_SCHEMA_VERSION {
        migration.execute_batch(&format!(
            "ALTER TABLE tasks ADD COLUMN standalone INTEGER NOT NULL DEFAULT 0
                CHECK (standalone IN (0, 1) AND (NOT standalone OR (area_id IS NULL AND project_id IS NULL)));
             ALTER TABLE tasks ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1));
             CREATE TABLE today_order (
                 day TEXT NOT NULL PRIMARY KEY CHECK ({}),
                 entries TEXT NOT NULL CHECK (json_valid(entries))
             ) STRICT;",
            crate::schedule::valid_date("day"),
        ))?;
    }
    if version < TAG_SCHEMA_VERSION {
        migration.execute_batch(
            "CREATE TABLE tags (
                 id TEXT PRIMARY KEY NOT NULL,
                 name TEXT NOT NULL CHECK (length(name) > 0),
                 name_key TEXT NOT NULL UNIQUE CHECK (length(name_key) > 0)
             ) STRICT;
             CREATE TABLE task_tags (
                 tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
                 member_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                 PRIMARY KEY (tag_id, member_id)
             ) STRICT;
             CREATE INDEX task_tags_member ON task_tags(member_id);
             CREATE TABLE project_tags (
                 tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
                 member_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                 PRIMARY KEY (tag_id, member_id)
             ) STRICT;
             CREATE INDEX project_tags_member ON project_tags(member_id);",
        )?;
    }
    if version < SCHEMA_VERSION {
        if version >= AREA_SCHEMA_VERSION {
            flatten_legacy_areas(&migration)?;
        }
        migration.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }

    migration.commit()?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    Ok(connection)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_13_upgrades_existing_rows_with_empty_dates_and_checks_calendar_days() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let old = open(&path).unwrap();
        old.execute_batch(
            "INSERT INTO projects (id, title, position) VALUES ('project', 'Old project', 1);
             INSERT INTO tasks (id, title, project_id, position) VALUES ('task', 'Old task', 'project', 42);",
        ).unwrap();
        old.execute_batch("ALTER TABLE tasks DROP COLUMN standalone; ALTER TABLE tasks DROP COLUMN paused; DROP TABLE today_order; DROP TABLE task_tags; DROP TABLE project_tags; DROP TABLE tags;")
            .unwrap();
        for table in ["tasks", "projects"] {
            for column in ["start_date", "deadline", "tonight_date"] {
                old.execute_batch(&format!("ALTER TABLE {table} DROP COLUMN {column};"))
                    .unwrap();
            }
        }
        old.pragma_update(None, "user_version", TASK_POSITION_SCHEMA_VERSION)
            .unwrap();
        drop(old);

        let connection = open(&path).unwrap();
        let task = connection.query_row(
            "SELECT project_id, position, start_date, deadline, tonight_date FROM tasks WHERE id = 'task'",
            [],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, crate::schedule::Schedule::read(row, 2)?)),
        ).unwrap();
        assert_eq!(task, ("project".into(), 42, Default::default()));
        let projects = crate::projects::read(&connection, false).unwrap();
        assert_eq!(projects[0].id, "project");
        assert_eq!(projects[0].dates, Default::default());
        for table in ["tasks", "projects"] {
            for column in ["start_date", "deadline", "tonight_date"] {
                let sql = format!("UPDATE {table} SET {column} = ?1");
                for invalid in [
                    "2029-02-29",
                    "2028-04-31",
                    "2028-13-01",
                    "2028-2-01",
                    "0000-01-01",
                    "2028-02-29T00:00Z",
                    "2028-02-29 ",
                ] {
                    assert!(
                        connection.execute(&sql, [invalid]).is_err(),
                        "{column} accepted {invalid}"
                    );
                }
                for valid in [
                    "1900-02-28",
                    "2000-02-29",
                    "2028-02-29",
                    "2028-04-30",
                    "2028-05-01",
                ] {
                    assert_eq!(connection.execute(&sql, [valid]).unwrap(), 1);
                }
            }
        }
    }

    #[test]
    fn initializes_an_empty_store_and_reopens_without_recreating_data() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let store = open(&path).unwrap();
        let count: i64 = store
            .query_row("SELECT count(*) FROM tasks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
        let mode: String = store
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        store
            .execute(
                "INSERT INTO tasks (id, title) VALUES ('one', 'Capture')",
                [],
            )
            .unwrap();
        drop(store);

        let reopened = open(&path).unwrap();
        let title: String = reopened
            .query_row("SELECT title FROM tasks WHERE id = 'one'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "Capture");
    }

    #[test]
    fn rejects_unknown_databases_without_stamping_them() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("old.sqlite3");
        let store = Connection::open(&path).unwrap();
        store.execute("CREATE TABLE legacy (id TEXT)", []).unwrap();
        drop(store);

        assert!(open(&path).is_err());
        let store = Connection::open(&path).unwrap();
        let application_id: i32 = store
            .pragma_query_value(None, "application_id", |row| row.get(0))
            .unwrap();
        assert_eq!(application_id, 0);
    }

    #[test]
    fn adds_notes_to_v1_without_changing_a_captured_task() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let store = Connection::open(&path).unwrap();
        store
            .pragma_update(None, "application_id", APPLICATION_ID)
            .unwrap();
        store.pragma_update(None, "user_version", 1).unwrap();
        store
            .execute_batch(
                "CREATE TABLE tasks (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL,
                created_at TEXT NOT NULL) STRICT;
             INSERT INTO tasks VALUES ('stable', 'Captured', '2026-11-30T00:00:00.000Z');",
            )
            .unwrap();
        drop(store);

        let store = open(&path).unwrap();
        let fields: (String, String, String, String) = store
            .query_row(
                "SELECT id, title, notes, created_at FROM tasks",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(
            fields,
            (
                "stable".into(),
                "Captured".into(),
                String::new(),
                "2026-11-30T00:00:00.000Z".into()
            )
        );
    }

    #[test]
    fn workspace_upgrade_keeps_a_rollback_copy_and_retries_after_a_failed_migration() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let old = Connection::open(&path).unwrap();
        old.pragma_update(None, "journal_mode", "WAL").unwrap();
        old.pragma_update(None, "application_id", APPLICATION_ID)
            .unwrap();
        old.pragma_update(None, "user_version", 1).unwrap();
        old.execute_batch(
            "CREATE TABLE tasks (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
             INSERT INTO tasks VALUES ('stable', 'Captured', '2026-11-30T00:00:00.000Z');
             CREATE TABLE purged_task_ids (id TEXT PRIMARY KEY) STRICT;",
        ).unwrap();

        // A conflict after the first ALTER must roll back the entire upgrade.
        assert!(open(&path).is_err());
        let columns = |connection: &Connection| {
            connection
                .query_row(
                    "SELECT count(*) FROM pragma_table_info('tasks')",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap()
        };
        assert_eq!(columns(&old), 3);
        assert_eq!(
            old.pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0))
                .unwrap(),
            1
        );
        let rollback = path.with_extension("v1.sqlite3");
        assert!(rollback.is_file());
        let read_capture = |connection: &Connection| {
            connection
                .query_row("SELECT title FROM tasks WHERE id = 'stable'", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap()
        };
        assert_eq!(
            read_capture(&Connection::open(&rollback).unwrap()),
            "Captured"
        );

        old.execute_batch("DROP TABLE purged_task_ids; UPDATE tasks SET title = 'Current draft' WHERE id = 'stable';").unwrap();
        let upgraded = open(&path).unwrap();
        assert_eq!(
            upgraded
                .pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
        assert_eq!(read_capture(&upgraded), "Current draft");
        let rollback = Connection::open(&rollback).unwrap();
        assert_eq!(columns(&rollback), 3);
        assert_eq!(read_capture(&rollback), "Current draft");
        assert_eq!(
            rollback
                .pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0))
                .unwrap(),
            1
        );
    }

    #[test]
    fn rejects_future_schema_versions_without_downgrading() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pacery.sqlite3");
        let store = open(&path).unwrap();
        let future_version = SCHEMA_VERSION + 1;
        store
            .pragma_update(None, "user_version", future_version)
            .unwrap();
        drop(store);

        assert!(open(&path).is_err());
        let store = Connection::open(&path).unwrap();
        let version: i32 = store
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, future_version);
    }
}

#[cfg(test)]
mod area_upgrade_tests {
    use super::*;

    #[test]
    fn version_sixteen_flattens_areas_and_preserves_ids_order_and_inherited_archive() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("workspace.sqlite3");
        let legacy = open(&path).unwrap();
        legacy
            .pragma_update(None, "user_version", TAG_SCHEMA_VERSION)
            .unwrap();
        legacy.execute_batch(
            "INSERT INTO areas VALUES ('open', 'Open', 1, NULL), ('hidden', 'Hidden', 2, 'archived');
             INSERT INTO projects (id, title, area_id, position, paused) VALUES
               ('normal', 'Normal', NULL, 9, 0), ('nested', 'Nested', 'open', 0, 0),
               ('archived', 'Archived', 'hidden', 0, 1);
             INSERT INTO headings (id, project_id, title, position) VALUES ('h', 'nested', 'Heading', 0);
             INSERT INTO tasks (id, title, area_id, project_id, heading_id, position, start_date) VALUES
               ('inbox', 'Inbox', NULL, NULL, NULL, -2, NULL),
               ('direct1', 'First', 'open', NULL, NULL, 5, '2026-12-02'),
               ('direct2', 'Second', 'open', NULL, NULL, 10, NULL),
               ('direct3', 'Third', 'hidden', NULL, NULL, 15, NULL),
               ('nested-task', 'Nested task', NULL, 'nested', 'h', 3, NULL);
             INSERT INTO tags VALUES ('tag', 'Tag', 'tag');
             INSERT INTO task_tags VALUES ('tag', 'direct1');",
        ).unwrap();
        drop(legacy);

        let connection = open(&path).unwrap();
        let ids = |sql| {
            connection
                .prepare(sql)
                .unwrap()
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap()
        };
        assert_eq!(
            ids("SELECT id FROM active_projects ORDER BY position"),
            ["normal", "nested"]
        );
        assert_eq!(
            ids(
                "SELECT id FROM tasks WHERE project_id IS NULL AND area_id IS NULL ORDER BY position DESC"
            ),
            ["inbox", "direct2", "direct1", "direct3"]
        );
        assert_eq!(
            ids(
                "SELECT id FROM tasks WHERE project_id = 'nested' AND heading_id = 'h' AND position = 3"
            ),
            ["nested-task"]
        );
        assert_eq!(
            ids(
                "SELECT id FROM projects WHERE archived_at = 'archived' AND paused AND area_id IS NULL"
            ),
            ["archived"]
        );
        assert_eq!(
            ids(
                "SELECT member_id FROM task_tags JOIN tasks ON id = member_id WHERE start_date = '2026-12-02'"
            ),
            ["direct1"]
        );
        assert!(ids("SELECT id FROM areas").is_empty());
        assert!(path.with_extension("v16.sqlite3").is_file());
        drop(connection);
        assert!(open(&path).is_ok());
    }
}
