use std::collections::HashSet;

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
    Standalone,
    #[serde(skip_deserializing)]
    Area {
        id: String,
    },
    Project {
        id: String,
        heading_id: Option<String>,
    },
}

impl Destination {
    pub(crate) fn columns(&self) -> (Option<&str>, Option<&str>, Option<&str>, bool) {
        match self {
            Self::Inbox => (None, None, None, false),
            Self::Standalone => (None, None, None, true),
            Self::Area { id } => (Some(id), None, None, false),
            Self::Project { id, heading_id } => (None, Some(id), heading_id.as_deref(), false),
        }
    }

    pub(crate) fn is_available(&self, connection: &Connection) -> rusqlite::Result<bool> {
        match self {
            Self::Inbox | Self::Standalone => Ok(true),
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
            "SELECT area_id, project_id, heading_id, standalone FROM tasks WHERE id = ?1
             AND status = 'pending' AND trashed_at IS NULL",
            [id],
            |row| {
                let area_id = row.get(0)?;
                let project_id = row.get(1)?;
                let heading_id = row.get(2)?;
                Ok(match (area_id, project_id) {
                    (_, Some(id)) => Self::Project { id, heading_id },
                    (Some(id), None) => Self::Area { id },
                    (None, None) if row.get::<_, bool>(3)? => Self::Standalone,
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Placement {
    task_id: String,
    side: PlacementSide,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum PlacementSide {
    Before,
    After,
}

pub(crate) fn ordered_ids(
    connection: &Connection,
    destination: &Destination,
) -> rusqlite::Result<Vec<String>> {
    let (area, project, heading, standalone) = destination.columns();
    connection
        .prepare(
            "SELECT id FROM tasks WHERE area_id IS ?1 AND project_id IS ?2 AND heading_id IS ?3 AND standalone = ?4
             AND status = 'pending' AND trashed_at IS NULL
             ORDER BY coalesce(position, rowid) DESC, rowid DESC",
        )?
        .query_map(params![area, project, heading, standalone], |row| row.get(0))?
        .collect()
}

pub(crate) fn insert(
    connection: &Connection,
    sources: &[MoveSource],
    destination: &Destination,
    placement: &Placement,
    original: &[String],
) -> rusqlite::Result<usize> {
    if !destination.is_available(connection)? || ordered_ids(connection, destination)? != original {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    for source in sources {
        let current = Destination::read(connection, &source.id)?;
        if current != *destination
            && (current != source.from || !current.is_available(connection)?)
        {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
    }
    let moving: HashSet<_> = sources.iter().map(|source| source.id.as_str()).collect();
    let mut ordered: Vec<_> = original
        .iter()
        .map(String::as_str)
        .filter(|id| !moving.contains(id))
        .collect();
    let anchor = ordered
        .iter()
        .position(|id| *id == placement.task_id)
        .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let index = anchor + usize::from(matches!(placement.side, PlacementSide::After));
    ordered.splice(
        index..index,
        sources.iter().map(|source| source.id.as_str()),
    );
    if ordered == original {
        return Ok(0);
    }

    let (area, project, heading, standalone) = destination.columns();
    let mut update = connection.prepare(
        "UPDATE tasks SET area_id = ?2, project_id = ?3, heading_id = ?4, standalone = ?5, position = ?6
         WHERE id = ?1 AND (area_id IS NOT ?2 OR project_id IS NOT ?3 OR heading_id IS NOT ?4 OR standalone IS NOT ?5 OR position IS NOT ?6)",
    )?;
    for (index, id) in ordered.iter().enumerate() {
        let position = -i64::try_from(index).map_err(|_| rusqlite::Error::InvalidQuery)?;
        update.execute(params![id, area, project, heading, standalone, position])?;
    }
    Ok(sources.len())
}

pub(crate) fn apply(
    connection: &Connection,
    sources: &[MoveSource],
    destination: &Destination,
) -> rusqlite::Result<usize> {
    if !destination.is_available(connection)? {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    let (area, project, heading, standalone) = destination.columns();
    let mut position: i64 = connection.query_row(
        "SELECT coalesce(min(coalesce(position, rowid)), 0) FROM tasks
         WHERE area_id IS ?1 AND project_id IS ?2 AND heading_id IS ?3 AND standalone = ?4",
        params![area, project, heading, standalone],
        |row| row.get(0),
    )?;
    let mut update = connection.prepare(
        "UPDATE tasks SET area_id = ?2, project_id = ?3, heading_id = ?4, standalone = ?5, position = ?6 WHERE id = ?1",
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
        if update.execute(params![
            source.id, area, project, heading, standalone, position
        ])? != 1
        {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        moved += 1;
    }
    Ok(moved)
}
