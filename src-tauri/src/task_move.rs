use rusqlite::{Connection, params};
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Destination {
    Inbox,
    Area {
        id: String,
    },
    Project {
        id: String,
        heading_id: Option<String>,
    },
}

impl Destination {
    fn columns(&self) -> (Option<&str>, Option<&str>, Option<&str>) {
        match self {
            Self::Inbox => (None, None, None),
            Self::Area { id } => (Some(id), None, None),
            Self::Project { id, heading_id } => (None, Some(id), heading_id.as_deref()),
        }
    }

    fn is_available(&self, connection: &Connection) -> rusqlite::Result<bool> {
        match self {
            Self::Inbox => Ok(true),
            Self::Area { id } => connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM areas WHERE id = ?1 AND archived_at IS NULL)",
                [id], |row| row.get(0),
            ),
            Self::Project { id, heading_id } => connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM active_projects WHERE id = ?1)
                 AND (?2 IS NULL OR EXISTS(SELECT 1 FROM headings WHERE id = ?2 AND project_id = ?1))",
                params![id, heading_id], |row| row.get(0),
            ),
        }
    }

    fn read(connection: &Connection, id: &str) -> rusqlite::Result<Self> {
        connection.query_row(
            "SELECT area_id, project_id, heading_id FROM tasks WHERE id = ?1
             AND status = 'pending' AND trashed_at IS NULL",
            [id],
            |row| {
                let area_id = row.get(0)?;
                let project_id = row.get(1)?;
                let heading_id = row.get(2)?;
                Ok(match (area_id, project_id) {
                    (_, Some(id)) => Self::Project { id, heading_id },
                    (Some(id), None) => Self::Area { id },
                    (None, None) => Self::Inbox,
                })
            },
        )
    }
}

#[derive(Deserialize)]
pub(crate) struct MoveSource {
    pub(crate) id: String,
    pub(crate) from: Destination,
}

pub(crate) fn apply(
    connection: &Connection,
    sources: &[MoveSource],
    destination: &Destination,
) -> rusqlite::Result<usize> {
    if !destination.is_available(connection)? {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    let (area, project, heading) = destination.columns();
    let mut position: i64 = connection.query_row(
        "SELECT coalesce(min(coalesce(position, rowid)), 0) FROM tasks
         WHERE area_id IS ?1 AND project_id IS ?2 AND heading_id IS ?3",
        params![area, project, heading],
        |row| row.get(0),
    )?;
    let mut update = connection.prepare(
        "UPDATE tasks SET area_id = ?2, project_id = ?3, heading_id = ?4, position = ?5 WHERE id = ?1",
    )?;
    let mut moved = 0;
    for source in sources {
        let current = Destination::read(connection, &source.id)?;
        if current == *destination {
            continue;
        }
        if current != source.from || !current.is_available(connection)? {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        position = position
            .checked_sub(1)
            .ok_or(rusqlite::Error::InvalidQuery)?;
        if update.execute(params![source.id, area, project, heading, position])? != 1 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        moved += 1;
    }
    Ok(moved)
}
