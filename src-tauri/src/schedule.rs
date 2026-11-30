use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Serialize};

use crate::persistence::SCHEDULE_SCHEMA_VERSION;

pub(crate) const COLUMNS: &str = "start_date, deadline, tonight_date";

pub(crate) fn valid_date(column: &str) -> String {
    format!(
        "({column} IS NULL OR (
            {column} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
            AND {column} >= '0001-01-01' AND date({column}, '+0 days') IS {column}
        ))"
    )
}

pub(crate) fn backup_columns(version: i32) -> &'static str {
    if version >= SCHEDULE_SCHEMA_VERSION {
        COLUMNS
    } else {
        "NULL, NULL, NULL"
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Schedule {
    pub(crate) start_date: Option<String>,
    pub(crate) deadline: Option<String>,
    pub(crate) tonight_date: Option<String>,
}

impl Schedule {
    pub(crate) fn read(row: &Row<'_>, offset: usize) -> rusqlite::Result<Self> {
        Ok(Self {
            start_date: row.get(offset)?,
            deadline: row.get(offset + 1)?,
            tonight_date: row.get(offset + 2)?,
        })
    }

    pub(crate) fn validate(&self, connection: &Connection) -> rusqlite::Result<bool> {
        connection.query_row(
            &format!(
                "SELECT {} AND {} AND {}",
                valid_date("?1"),
                valid_date("?2"),
                valid_date("?3")
            ),
            params![self.start_date, self.deadline, self.tonight_date],
            |row| row.get(0),
        )
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Target {
    Task { id: String },
    Project { id: String },
}

impl Target {
    fn table_and_scope(&self) -> (&'static str, &'static str, &str) {
        match self {
            Self::Task { id } => (
                "tasks",
                "status = 'pending' AND trashed_at IS NULL
                 AND (area_id IS NULL OR area_id IN (SELECT id FROM areas WHERE archived_at IS NULL))
                 AND (project_id IS NULL OR project_id IN (SELECT id FROM active_projects))",
                id,
            ),
            Self::Project { id } => ("projects", "id IN (SELECT id FROM active_projects)", id),
        }
    }

    pub(crate) fn update(
        &self,
        connection: &Connection,
        expected: &Schedule,
        dates: &Schedule,
    ) -> rusqlite::Result<ScheduleResult> {
        let (table, scope, id) = self.table_and_scope();
        let current = connection.query_row(
            &format!("SELECT {COLUMNS} FROM {table} WHERE id = ?1 AND {scope}"),
            [id],
            |row| Schedule::read(row, 0),
        )?;
        if current == *dates {
            return Ok(ScheduleResult::Saved);
        }
        if current != *expected {
            return Ok(ScheduleResult::Changed { dates: current });
        }
        if !dates.validate(connection)? {
            return Ok(ScheduleResult::InvalidDate);
        }
        connection.execute(
            &format!(
                "UPDATE {table} SET start_date = ?2, deadline = ?3, tonight_date = ?4 WHERE id = ?1"
            ),
            params![id, dates.start_date, dates.deadline, dates.tonight_date],
        )?;
        Ok(ScheduleResult::Saved)
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum ScheduleResult {
    Saved,
    Changed { dates: Schedule },
    InvalidDate,
}
