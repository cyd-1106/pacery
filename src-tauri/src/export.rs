use std::io::{self, BufWriter, Write};
use std::path::Path;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

use crate::areas::{self, Area};
use crate::headings::{self, Heading};
use crate::inbox::{self, InboxStore, Task};
use crate::projects::{self, Project};
use crate::today_order::{self, DayOrder};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    format: &'static str,
    format_version: u32,
    areas: Vec<Area>,
    projects: Vec<Project>,
    headings: Vec<Heading>,
    tasks: Vec<ExportTask>,
    today_order: Vec<DayOrder>,
    #[serde(flatten)]
    tags: crate::tags::Catalog,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportTask {
    #[serde(flatten)]
    task: Task,
    created_at: String,
    position: Option<i64>,
}

impl Snapshot {
    pub(crate) fn read(connection: &Connection) -> rusqlite::Result<Self> {
        let transaction = connection.unchecked_transaction()?;
        let areas = areas::read(&transaction, true)?;
        let projects = projects::read(&transaction, true)?;
        let headings = headings::read(&transaction, true)?;
        let today_order = today_order::all(&transaction)?;
        let tasks = {
            let mut statement = transaction.prepare(
                "SELECT id, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, start_date, deadline, tonight_date, standalone, paused, created_at, position
                 FROM tasks ORDER BY coalesce(position, rowid) DESC, rowid DESC",
            )?;
            statement
                .query_map([], |row| {
                    Ok(ExportTask {
                        task: Task::read(row)?,
                        created_at: row.get(15)?,
                        position: row.get(16)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?
        };
        let tags = crate::tags::Catalog::read(&transaction)?;
        transaction.commit()?;
        Ok(Self {
            format: "pacery-export",
            format_version: 10,
            areas,
            projects,
            headings,
            tasks,
            today_order,
            tags,
        })
    }

    fn save(&self, destination: &Path) -> io::Result<()> {
        let parent = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
        // Publish the completed file in one rename, preserving any previous file on failure.
        let mut file = NamedTempFile::new_in(parent)?;
        {
            let mut output = BufWriter::new(file.as_file_mut());
            serde_json::to_writer_pretty(&mut output, self)?;
            output.write_all(b"\n")?;
            output.flush()?;
        }
        file.as_file().sync_all()?;
        file.persist(destination).map_err(|error| error.error)?;
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn export_tasks(
    window: WebviewWindow,
    store: State<'_, InboxStore>,
) -> Result<Option<usize>, String> {
    let destination = tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(crate::localized("Export Pacery Data", "导出 Pacery 数据"))
            .set_file_name("Pacery Export.json")
            .add_filter("JSON", &["json"])
            .blocking_save_file()
    })
    .await
    .map_err(|_| "Couldn’t open the save dialog.")?;
    let Some(destination) = destination else {
        return Ok(None);
    };
    let destination = destination
        .into_path()
        .map_err(|_| "Choose a local file.")?;
    if !destination
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
    {
        return Err("Choose a file name ending in .json.".into());
    }

    let snapshot = inbox::export_snapshot(store)
        .await
        .map_err(|_| "Couldn’t read Pacery data. Try exporting again.")?;
    tauri::async_runtime::spawn_blocking(move || {
        snapshot.save(&destination).map_err(|error| {
            eprintln!("Could not write Pacery export: {:?}", error.kind());
            "Couldn’t save the export. Try again or choose another location."
        })?;
        Ok(Some(snapshot.tasks.len()))
    })
    .await
    .map_err(|_| "Couldn’t finish the export. Try again.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence;
    use serde_json::{Value, json};

    #[test]
    fn exports_only_current_records_in_inbox_order_with_original_fields() {
        let directory = tempfile::tempdir().unwrap();
        let connection = persistence::open(&directory.path().join("pacery.sqlite3")).unwrap();
        let destination = directory.path().join("Pacery Export.json");
        Snapshot::read(&connection)
            .unwrap()
            .save(&destination)
            .unwrap();
        let empty: Value =
            serde_json::from_reader(std::fs::File::open(&destination).unwrap()).unwrap();
        assert_eq!(
            empty,
            json!({ "format": "pacery-export", "formatVersion": 10, "areas": [], "projects": [], "headings": [], "tasks": [], "todayOrder": [], "tags": [], "memberships": [] })
        );

        connection.execute_batch(
            r#"INSERT INTO areas (id, name, position) VALUES ('work', '工作', 3);
               INSERT INTO projects (id, title, notes, position, area_id, paused, status, ended_at)
                 VALUES ('project', '研究', 'notes', 1, 'work', 1, 'canceled', '2026-11-30T14:00:00.000Z');
               UPDATE projects SET deadline = '2028-03-01' WHERE id = 'project';
               INSERT INTO headings (id, project_id, title, position) VALUES ('heading','project','小节',2);
               INSERT INTO tasks (id, title, created_at) VALUES
                ('first', '待办', '2026-11-30T11:00:00.000Z'),
                ('second', '计划', '2026-11-30T10:00:00.000Z'),
                ('third', '历史', '2026-11-30T09:00:00.000Z');
               INSERT INTO purged_task_ids VALUES ('deleted');
               UPDATE tasks SET position = -10 WHERE id = 'first';
               UPDATE tasks SET status = 'completed', ended_at = '2026-11-30T12:00:00.000Z',
                 trashed_at = '2026-11-30T13:00:00.000Z',
                 start_date = '2028-02-29', tonight_date = '2028-02-29',
                 notes = '第一行' || char(10) || 'Second line', area_id = 'work',
                 checklist = '[{"id":"a","text":"准备","done":true},{"id":"b","text":"复核","done":false}]'
               WHERE id = 'second';"#,
        ).unwrap();
        connection
            .execute(
                "UPDATE tasks SET status = 'canceled', ended_at = '2026-11-30T14:00:00.000Z', project_id = 'project', heading_id = 'heading'
             WHERE id = 'third'",
                [],
            )
            .unwrap();
        Snapshot::read(&connection)
            .unwrap()
            .save(&destination)
            .unwrap();

        let raw = std::fs::read_to_string(destination).unwrap();
        let export: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            export["areas"],
            json!([
                {"id": "work", "name": "工作", "position": 3, "archivedAt": null}
            ])
        );
        assert_eq!(
            export["projects"],
            json!([
            {"id": "project", "title": "研究", "notes": "notes", "areaId": "work", "position": 1, "archivedAt": null, "paused": true, "status": "canceled", "endedAt": "2026-11-30T14:00:00.000Z", "startDate": null, "deadline": "2028-03-01", "tonightDate": null}
            ])
        );
        assert!(raw.contains("\n  \"tasks\": [\n"));
        assert!(raw.contains("计划"));
        let tasks = export["tasks"].as_array().unwrap();
        assert_eq!(
            tasks
                .iter()
                .map(|task| task["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["third", "second", "first"]
        );
        assert_eq!(tasks[0]["status"], "canceled");
        assert_eq!(tasks[0]["projectId"], "project");
        assert_eq!(tasks[0]["headingId"], "heading");
        assert_eq!(
            export["headings"],
            json!([
                {"id": "heading", "title": "小节", "projectId": "project", "position": 2}
            ])
        );
        assert_eq!(
            tasks[1],
            json!({
                "id": "second", "title": "计划", "notes": "第一行\nSecond line",
                "status": "completed", "createdAt": "2026-11-30T10:00:00.000Z",
                "areaId": "work",
                "projectId": null,
                "headingId": null,
                "position": null,
                "standalone": false,
                "paused": false,
                "startDate": "2028-02-29", "deadline": null, "tonightDate": "2028-02-29",
                "endedAt": "2026-11-30T12:00:00.000Z",
                "trashedAt": "2026-11-30T13:00:00.000Z",
                "checklist": [
                    { "id": "a", "text": "准备", "done": true },
                    { "id": "b", "text": "复核", "done": false }
                ]
            })
        );
        assert_eq!(tasks[2]["status"], "pending");
        assert_eq!(tasks[2]["position"], -10);
    }

    #[test]
    fn failed_publish_cleans_up_the_temporary_file_and_leaves_destination_intact() {
        let directory = tempfile::tempdir().unwrap();
        let store = crate::persistence::open(&directory.path().join("tasks.sqlite3")).unwrap();
        let snapshot = Snapshot::read(&store).unwrap();
        let destination = directory.path().join("export");
        std::fs::create_dir(&destination).unwrap();
        let protected = destination.join("original.json");
        std::fs::write(&protected, "original").unwrap();
        let before = directory.path().read_dir().unwrap().count();

        assert!(snapshot.save(&destination).is_err());
        assert_eq!(directory.path().read_dir().unwrap().count(), before);
        assert_eq!(std::fs::read_to_string(protected).unwrap(), "original");
    }
}
