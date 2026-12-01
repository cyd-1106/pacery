use rusqlite::{Connection, OptionalExtension, Row};
use serde::Serialize;
use tauri::State;

use crate::inbox::{InboxStore, Task, read_task_by_id, with_connection};
use crate::tags::normalized;

const LIMIT: usize = 40;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Hit {
    id: String,
    kind: String,
    title: String,
    path: String,
    destination: String,
    focus_id: Option<String>,
    summary: Option<String>,
    detail: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<Task>,
    rank: u8,
}

const CANDIDATES: &str = "
SELECT 'Task' AS kind, t.id AS id, t.title, a.name, p.title, h.title,
    CASE WHEN t.status <> 'pending' THEN 'logbook'
         WHEN p.id IS NOT NULL THEN 'project:' || p.id
         WHEN a.id IS NOT NULL THEN 'area:' || a.id
         WHEN t.paused THEN 'someday'
         WHEN t.standalone AND t.start_date > ?2 THEN 'upcoming'
         WHEN t.standalone THEN 'anytime' ELSE 'inbox' END,
    CASE WHEN t.status <> 'pending' THEN 'log-task-' ELSE 'edit-' END || t.id,
    CASE WHEN ?1 THEN t.notes ELSE '' END,
    CASE WHEN ?1 THEN t.checklist ELSE NULL END
FROM tasks t
LEFT JOIN projects p ON p.id = t.project_id
LEFT JOIN areas a ON a.id = coalesce(t.area_id, p.area_id)
LEFT JOIN headings h ON h.id = t.heading_id
WHERE t.trashed_at IS NULL AND (
    (?1 AND t.status <> 'pending') OR (t.status = 'pending'
        AND (a.id IS NULL OR a.archived_at IS NULL)
        AND (p.id IS NULL OR (p.archived_at IS NULL AND p.status = 'pending'))))
UNION ALL
SELECT 'Project', p.id, p.title, a.name, NULL, NULL,
    CASE WHEN p.status = 'pending' THEN 'project:' || p.id ELSE 'logbook' END,
    CASE WHEN p.status <> 'pending' THEN 'log-project-' || p.id END,
    CASE WHEN ?1 THEN p.notes ELSE '' END, NULL
FROM projects p LEFT JOIN areas a ON a.id = p.area_id
WHERE (?1 AND p.status <> 'pending') OR (p.status = 'pending' AND p.archived_at IS NULL AND a.archived_at IS NULL)
UNION ALL
SELECT 'Area', id, name, NULL, NULL, NULL, 'area:' || id, NULL, '', NULL
FROM areas WHERE archived_at IS NULL
UNION ALL
SELECT 'Heading', h.id, h.title, a.name, p.title, NULL, 'project:' || p.id, 'heading-' || h.id, '', NULL
FROM headings h JOIN active_projects p ON p.id = h.project_id
LEFT JOIN areas a ON a.id = p.area_id
UNION ALL
SELECT 'Tag', id, name, NULL, NULL, NULL, 'tag', NULL, '', NULL FROM tags";

fn excerpt(source: &str, folded: &str, needle: &str) -> Option<String> {
    let offset = folded.find(needle)?;
    let from = folded[..offset].chars().count().saturating_sub(22);
    let chars: Vec<_> = source.chars().collect();
    let from = from.min(chars.len().saturating_sub(1));
    let end = (from + 100).min(chars.len());
    let text: String = chars[from..end].iter().collect();
    Some(format!(
        "{}{}{}",
        if from > 0 { "…" } else { "" },
        text.split_whitespace().collect::<Vec<_>>().join(" "),
        if end < chars.len() { "…" } else { "" }
    ))
}

#[derive(serde::Deserialize)]
struct ChecklistText {
    text: String,
}

fn read_location(row: &Row<'_>, title: String, rank: u8) -> rusqlite::Result<Hit> {
    let destination: String = row.get(6)?;
    let mut parts = Vec::new();
    for column in 3..6 {
        if let Some(part) = row.get::<_, Option<String>>(column)? {
            parts.push(part);
        }
    }
    if destination == "logbook" {
        parts.insert(0, "Logbook".into());
    } else if parts.is_empty() {
        match destination.as_str() {
            "inbox" => parts.push("Inbox".into()),
            "anytime" => parts.push("Anytime".into()),
            "someday" => parts.push("Someday".into()),
            "upcoming" => parts.push("Upcoming".into()),
            _ => {}
        }
    }
    Ok(Hit {
        id: row.get(1)?,
        kind: row.get(0)?,
        title,
        path: parts.join(" / "),
        destination,
        focus_id: row.get(7)?,
        summary: None,
        detail: None,
        task: None,
        rank,
    })
}

fn search(
    connection: &Connection,
    query: &str,
    all: bool,
    today: &str,
) -> rusqlite::Result<Vec<Hit>> {
    let needle = normalized(query.trim());
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = connection.prepare(CANDIDATES)?;
    let mut rows = statement.query(rusqlite::params![all, today])?;
    let mut matches = Vec::new();
    while let Some(row) = rows.next()? {
        let title: String = row.get(2)?;
        let folded = normalized(&title);
        let mut summary = None;
        let mut detail = None;
        let rank = if folded == needle {
            0
        } else if folded.starts_with(&needle) {
            1
        } else if folded.contains(&needle) {
            2
        } else {
            if !all {
                continue;
            }
            let notes: String = row.get(8)?;
            if let Some(text) = excerpt(&notes, &normalized(&notes), &needle) {
                summary = Some(format!("Notes · {text}"));
                detail = Some("notes");
            } else if let Some(checklist) = row.get::<_, Option<String>>(9)? {
                if checklist != "[]" {
                    let items: Vec<ChecklistText> =
                        serde_json::from_str(&checklist).map_err(|error| {
                            rusqlite::Error::FromSqlConversionFailure(
                                9,
                                rusqlite::types::Type::Text,
                                Box::new(error),
                            )
                        })?;
                    summary = items.into_iter().find_map(|item| {
                        excerpt(&item.text, &normalized(&item.text), &needle)
                            .map(|text| format!("Checklist · {text}"))
                    });
                    if summary.is_some() {
                        detail = Some("checklist");
                    }
                }
            }
            if summary.is_none() {
                continue;
            }
            3
        };
        let mut hit = read_location(row, title, rank)?;
        hit.summary = summary;
        hit.detail = detail;
        matches.push((folded, hit));
    }
    let by_relevance = |(left, a): &(String, Hit), (right, b): &(String, Hit)| {
        (a.rank, left, &a.kind, &a.id).cmp(&(b.rank, right, &b.kind, &b.id))
    };
    if matches.len() > LIMIT {
        matches.select_nth_unstable_by(LIMIT, by_relevance);
        matches.truncate(LIMIT);
    }
    matches.sort_unstable_by(by_relevance);
    Ok(matches.into_iter().map(|(_, hit)| hit).collect())
}

#[tauri::command]
pub(crate) async fn resolve_quick_find(
    store: State<'_, InboxStore>,
    kind: String,
    id: String,
    today: String,
) -> Result<Option<Hit>, String> {
    with_connection(store, move |connection| {
        let sql = format!("SELECT * FROM ({CANDIDATES}) WHERE kind = ?3 AND id = ?4 LIMIT 1");
        connection
            .query_row(&sql, rusqlite::params![true, today, kind, id], |row| {
                let mut hit = read_location(row, row.get(2)?, 0)?;
                if hit.kind == "Task" {
                    hit.task = Some(read_task_by_id(connection, &hit.id)?);
                }
                Ok(hit)
            })
            .optional()
    })
    .await
    .map_err(|_| "Search couldn’t finish. Try again.".into())
}

#[tauri::command]
pub(crate) async fn quick_find(
    store: State<'_, InboxStore>,
    query: String,
    all: bool,
    today: String,
) -> Result<Vec<Hit>, String> {
    with_connection(store, move |connection| {
        search(connection, &query, all, &today)
    })
    .await
    .map_err(|_| "Search couldn’t finish. Try again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_names_and_full_content_resolve_to_openable_locations() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("search.sqlite3");
        let db = crate::persistence::open(&path).unwrap();
        db.execute_batch(r#"
            INSERT INTO areas VALUES ('a','业务领域',1,NULL),('b','下一个领域',2,NULL);
            INSERT INTO projects (id,title,position,area_id,notes) VALUES ('p','产品计划',1,'a','measure résumé');
            INSERT INTO headings VALUES ('h','p','安排会议',1);
            INSERT INTO tasks (id,title,project_id,heading_id,checklist) VALUES
                ('t','安排会议事项','p','h','[{"text":"核对报价","done":false}]');
            INSERT INTO tasks (id,title,status,ended_at) VALUES ('ended','关闭会议','canceled','2026-12-01T00:00:00Z');
            INSERT INTO tasks (id,title,trashed_at) VALUES ('trash','会议无效','2026-12-01T00:00:00Z');
            INSERT INTO tasks (id,title,standalone,start_date) VALUES ('future','未来任务',1,'2030-01-01');
            INSERT INTO tags VALUES ('tag','会议','会议');
        "#).unwrap();
        let names = search(&db, "会议", false, "2026-12-01").unwrap();
        assert_eq!(
            names.iter().map(|hit| hit.id.as_str()).collect::<Vec<_>>(),
            ["tag", "h", "t"]
        );
        assert_eq!(names[2].path, "业务领域 / 产品计划 / 安排会议");
        assert_eq!(names[2].destination, "project:p");
        assert!(search(&db, "核对", false, "2026-12-01").unwrap().is_empty());
        let checklist = search(&db, "核对", true, "2026-12-01").unwrap();
        assert_eq!(
            checklist[0].summary.as_deref(),
            Some("Checklist · 核对报价")
        );
        assert_eq!(
            search(&db, "RÉSUMÉ", true, "2026-12-01").unwrap()[0].destination,
            "project:p"
        );
        let full = search(&db, "会议", true, "2026-12-01").unwrap();
        assert!(
            full.iter()
                .any(|hit| hit.focus_id.as_deref() == Some("log-task-ended"))
        );
        assert_eq!(
            search(&db, "未来", false, "2026-12-01").unwrap()[0].destination,
            "upcoming"
        );
        db.execute_batch("UPDATE projects SET area_id = 'b' WHERE id = 'p'; DELETE FROM headings WHERE id = 'h';").unwrap();
        drop(db);
        let db = crate::persistence::open(&path).unwrap();
        let moved = search(&db, "会议", false, "2026-12-01").unwrap();
        assert_eq!(moved[1].path, "下一个领域 / 产品计划");
        db.execute("UPDATE areas SET archived_at = 'now' WHERE id = 'b'", [])
            .unwrap();
        assert_eq!(search(&db, "会议", true, "2026-12-01").unwrap().len(), 2);
    }
}
