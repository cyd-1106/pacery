use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProjectEnd {
    Complete,
    Cancel,
}

impl ProjectEnd {
    pub(crate) fn status(self) -> &'static str {
        match self {
            Self::Complete => "completed",
            Self::Cancel => "canceled",
        }
    }
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub(crate) struct ProjectEndImpact {
    title: String,
    pub(crate) tasks: Vec<PendingTask>,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub(crate) struct PendingTask {
    pub(crate) id: String,
    title: String,
}

pub(crate) fn impact(connection: &Connection, id: &str) -> rusqlite::Result<ProjectEndImpact> {
    let title = connection.query_row(
        "SELECT title FROM active_projects WHERE id = ?1",
        [id],
        |row| row.get(0),
    )?;
    let mut statement = connection.prepare(
        "SELECT id, title FROM tasks WHERE project_id = ?1 AND status = 'pending' AND trashed_at IS NULL
         ORDER BY coalesce(position, rowid) DESC, rowid DESC",
    )?;
    let tasks = statement
        .query_map([id], |row| {
            Ok(PendingTask {
                id: row.get(0)?,
                title: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ProjectEndImpact { title, tasks })
}

pub(crate) fn end(connection: &Connection, id: &str, status: &str) -> rusqlite::Result<()> {
    let timestamp: String = connection.query_row(
        "UPDATE projects SET status = ?2, ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?1 AND id IN (SELECT id FROM active_projects) RETURNING ended_at",
        params![id, status],
        |row| row.get(0),
    )?;
    connection.execute(
        "UPDATE tasks SET status = ?2, ended_at = ?3 WHERE project_id = ?1 AND status = 'pending' AND trashed_at IS NULL",
        params![id, status, timestamp],
    )?;
    Ok(())
}

pub(crate) fn reopen(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    let count = connection.execute(
        "UPDATE projects SET status = 'pending', ended_at = NULL
         WHERE id = ?1 AND archived_at IS NULL AND (
            area_id IS NULL OR EXISTS (SELECT 1 FROM areas WHERE id = projects.area_id AND archived_at IS NULL)
         )",
        [id],
    )?;
    if count == 1 {
        Ok(())
    } else {
        Err(rusqlite::Error::QueryReturnedNoRows)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectLog {
    id: String,
    title: String,
    status: String,
    ended_at: String,
    can_reopen: bool,
}

pub(crate) fn history(connection: &Connection) -> rusqlite::Result<Vec<ProjectLog>> {
    let mut statement = connection.prepare(
        "SELECT p.id, p.title, p.status, p.ended_at, p.archived_at IS NULL AND a.archived_at IS NULL
         FROM projects p LEFT JOIN areas a ON a.id = p.area_id
         WHERE p.status IN ('completed', 'canceled') ORDER BY p.ended_at DESC, p.id",
    )?;
    statement
        .query_map([], |row| {
            Ok(ProjectLog {
                id: row.get(0)?,
                title: row.get(1)?,
                status: row.get(2)?,
                ended_at: row.get(3)?,
                can_reopen: row.get(4)?,
            })
        })?
        .collect()
}
