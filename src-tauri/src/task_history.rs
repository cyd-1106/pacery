use std::collections::{HashSet, VecDeque};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::headings::Heading;
use crate::schedule::Schedule;
use crate::{tags, today_order};

const LIMIT: usize = 100;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SelectionContext {
    view: String,
    ids: Vec<String>,
    anchor: Option<String>,
    active: Option<String>,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Direction {
    Undo,
    Redo,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryState {
    pub(crate) revision: u64,
    pub(crate) can_undo: bool,
    pub(crate) can_redo: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WriteResult<T> {
    pub(crate) value: T,
    pub(crate) history: HistoryState,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Replayed<T> {
    ids: Vec<String>,
    selection: Option<SelectionContext>,
    project_id: Option<String>,
    projection: T,
}

#[derive(Clone, PartialEq)]
struct RowState {
    rowid: i64,
    created_at: String,
    title: String,
    notes: String,
    status: String,
    ended_at: Option<String>,
    trashed_at: Option<String>,
    area_id: Option<String>,
    project_id: Option<String>,
    heading_id: Option<String>,
    position: Option<i64>,
    dates: Schedule,
    standalone: bool,
    paused: bool,
}

impl RowState {
    fn read(connection: &Connection, id: &str) -> rusqlite::Result<Option<Self>> {
        connection
            .query_row(
                "SELECT rowid, created_at, title, notes, status, ended_at, trashed_at, area_id, project_id, heading_id, position, start_date, deadline, tonight_date, standalone, paused
                 FROM tasks WHERE id = ?1",
                [id],
                |row| {
                    Ok(Self {
                        rowid: row.get(0)?,
                        created_at: row.get(1)?,
                        title: row.get(2)?,
                        notes: row.get(3)?,
                        status: row.get(4)?,
                        ended_at: row.get(5)?,
                        trashed_at: row.get(6)?,
                        area_id: row.get(7)?,
                        project_id: row.get(8)?,
                        heading_id: row.get(9)?,
                        position: row.get(10)?,
                        dates: Schedule::read(row, 11)?,
                        standalone: row.get(14)?,
                        paused: row.get(15)?,
                    })
                },
            )
            .optional()
    }
}

#[derive(Clone)]
struct Change {
    id: String,
    before: Option<RowState>,
    after: Option<RowState>,
    checklist_on_removal: Option<String>,
}

impl Change {
    fn replay(&mut self, connection: &Connection, direction: Direction) -> rusqlite::Result<()> {
        let (expected, target) = match direction {
            Direction::Undo => (&self.after, &self.before),
            Direction::Redo => (&self.before, &self.after),
        };
        if RowState::read(connection, &self.id)? != *expected {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        match (expected, target) {
            (Some(_), Some(row)) => {
                let updated = connection.execute(
                    "UPDATE tasks SET title = ?2, notes = ?3, status = ?4, ended_at = ?5,
                        trashed_at = ?6, area_id = ?7, project_id = ?8, heading_id = ?9, position = ?10,
                        start_date = ?11, deadline = ?12, tonight_date = ?13, standalone = ?14, paused = ?15 WHERE id = ?1",
                    params![
                        self.id,
                        row.title,
                        row.notes,
                        row.status,
                        row.ended_at,
                        row.trashed_at,
                        row.area_id,
                        row.project_id,
                        row.heading_id,
                        row.position,
                        row.dates.start_date,
                        row.dates.deadline,
                        row.dates.tonight_date,
                        row.standalone,
                        row.paused
                    ],
                )?;
                if updated != 1 {
                    return Err(rusqlite::Error::QueryReturnedNoRows);
                }
            }
            (Some(_), None) => {
                self.checklist_on_removal = Some(connection.query_row(
                    "DELETE FROM tasks WHERE id = ?1 RETURNING checklist",
                    [&self.id],
                    |row| row.get(0),
                )?);
                // An old capture request must stay deduplicated, even after the session ends.
                connection.execute("INSERT INTO purged_task_ids (id) VALUES (?1)", [&self.id])?;
            }
            (None, Some(row)) => {
                if connection.execute("DELETE FROM purged_task_ids WHERE id = ?1", [&self.id])? != 1
                {
                    return Err(rusqlite::Error::QueryReturnedNoRows);
                }
                let checklist = self
                    .checklist_on_removal
                    .as_deref()
                    .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
                let inserted = connection.execute(
                    "INSERT INTO tasks (rowid, id, created_at, title, notes, status, ended_at, trashed_at, checklist, area_id, project_id, heading_id, position, start_date, deadline, tonight_date, standalone, paused)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                    params![row.rowid, self.id, row.created_at, row.title, row.notes, row.status, row.ended_at, row.trashed_at, checklist, row.area_id, row.project_id, row.heading_id, row.position, row.dates.start_date, row.dates.deadline, row.dates.tonight_date, row.standalone, row.paused],
                )?;
                if inserted != 1 {
                    return Err(rusqlite::Error::QueryReturnedNoRows);
                }
            }
            (None, None) => return Err(rusqlite::Error::QueryReturnedNoRows),
        }
        Ok(())
    }
}

#[derive(Clone)]
struct Entry {
    changes: Vec<Change>,
    project: Option<ProjectChange>,
    deleted_heading: Option<Heading>,
    selection: Option<SelectionContext>,
    moved_ids: Option<Vec<String>>,
    today: Option<TodayChange>,
    tags: Vec<tags::Change>,
}

impl Entry {
    fn response<T>(&self, projection: T) -> Replayed<T> {
        Replayed {
            ids: self.moved_ids.clone().unwrap_or_else(|| {
                self.changes
                    .iter()
                    .map(|change| change.id.clone())
                    .collect()
            }),
            selection: self.selection.clone(),
            project_id: self.project.as_ref().map(|change| change.id.clone()),
            projection,
        }
    }
}

#[derive(Default)]
pub(crate) struct TaskHistory {
    entries: VecDeque<Entry>,
    cursor: usize,
    revision: u64,
    last_replay: Option<(Direction, usize)>,
}

#[derive(Clone, PartialEq)]
struct ProjectState {
    status: String,
    ended_at: Option<String>,
    paused: bool,
    dates: Schedule,
}

impl ProjectState {
    fn read(connection: &Connection, id: &str) -> rusqlite::Result<Self> {
        connection.query_row(
            "SELECT status, ended_at, paused, start_date, deadline, tonight_date FROM projects WHERE id = ?1",
            [id],
            |row| {
                Ok(Self {
                    status: row.get(0)?,
                    ended_at: row.get(1)?,
                    paused: row.get(2)?,
                    dates: Schedule::read(row, 3)?,
                })
            },
        )
    }
}

#[derive(Clone)]
struct ProjectChange {
    id: String,
    before: ProjectState,
    after: ProjectState,
}

#[derive(Clone)]
struct TodayChange {
    day: String,
    before: Vec<String>,
    after: Vec<String>,
}

impl TodayChange {
    fn replay(&self, connection: &Connection, direction: Direction) -> rusqlite::Result<()> {
        let (expected, target) = match direction {
            Direction::Undo => (&self.after, &self.before),
            Direction::Redo => (&self.before, &self.after),
        };
        if today_order::read(connection, &self.day)? != *expected {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        today_order::write(connection, &self.day, target)
    }
}

enum RelatedChange<'a> {
    TaskInsertion(&'a [String]),
    Project(&'a str),
    HeadingDeletion(&'a str),
    Today(&'a str),
    Tags(&'a [String]),
}

impl ProjectChange {
    fn replay(&self, connection: &Connection, direction: Direction) -> rusqlite::Result<()> {
        let (expected, target) = match direction {
            Direction::Undo => (&self.after, &self.before),
            Direction::Redo => (&self.before, &self.after),
        };
        if ProjectState::read(connection, &self.id)? != *expected {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        connection.execute(
            "UPDATE projects SET status = ?2, ended_at = ?3, paused = ?4,
                start_date = ?5, deadline = ?6, tonight_date = ?7 WHERE id = ?1",
            params![
                self.id,
                target.status,
                target.ended_at,
                target.paused,
                target.dates.start_date,
                target.dates.deadline,
                target.dates.tonight_date,
            ],
        )?;
        Ok(())
    }
}

impl TaskHistory {
    pub(crate) fn clear(&mut self) {
        *self = Self {
            revision: self.revision + 1,
            ..Self::default()
        };
    }

    pub(crate) fn state(&self) -> HistoryState {
        HistoryState {
            revision: self.revision,
            can_undo: self.cursor > 0,
            can_redo: self.cursor < self.entries.len(),
        }
    }

    pub(crate) fn discard_redo(&mut self) {
        if self.cursor < self.entries.len() {
            self.entries.truncate(self.cursor);
            self.revision += 1;
            self.last_replay = None;
        }
    }

    pub(crate) fn record<T>(
        &mut self,
        connection: &mut Connection,
        ids: &[String],
        selection: Option<SelectionContext>,
        apply: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<WriteResult<T>> {
        self.record_with_project(connection, ids, None, selection, apply)
    }

    pub(crate) fn record_with_project<T>(
        &mut self,
        connection: &mut Connection,
        ids: &[String],
        project_id: Option<&str>,
        selection: Option<SelectionContext>,
        apply: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<WriteResult<T>> {
        self.record_changes(
            connection,
            ids,
            project_id.map(RelatedChange::Project),
            selection,
            apply,
        )
    }

    pub(crate) fn record_heading_deletion<T>(
        &mut self,
        connection: &mut Connection,
        ids: &[String],
        heading_id: &str,
        selection: Option<SelectionContext>,
        apply: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<WriteResult<T>> {
        self.record_changes(
            connection,
            ids,
            Some(RelatedChange::HeadingDeletion(heading_id)),
            selection,
            apply,
        )
    }

    pub(crate) fn record_task_insertion<T>(
        &mut self,
        connection: &mut Connection,
        ids: &[String],
        moved_ids: &[String],
        selection: Option<SelectionContext>,
        apply: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<WriteResult<T>> {
        self.record_changes(
            connection,
            ids,
            Some(RelatedChange::TaskInsertion(moved_ids)),
            selection,
            apply,
        )
    }

    pub(crate) fn record_today_order<T>(
        &mut self,
        connection: &mut Connection,
        day: &str,
        selection: Option<SelectionContext>,
        apply: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<WriteResult<T>> {
        self.record_changes(
            connection,
            &[],
            Some(RelatedChange::Today(day)),
            selection,
            apply,
        )
    }

    pub(crate) fn record_tags<T>(
        &mut self,
        connection: &mut Connection,
        ids: &[String],
        tag_ids: &[String],
        selection: Option<SelectionContext>,
        apply: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<WriteResult<T>> {
        self.record_changes(
            connection,
            ids,
            Some(RelatedChange::Tags(tag_ids)),
            selection,
            apply,
        )
    }

    fn record_changes<T>(
        &mut self,
        connection: &mut Connection,
        ids: &[String],
        related: Option<RelatedChange<'_>>,
        selection: Option<SelectionContext>,
        apply: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<WriteResult<T>> {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let project_before = match related {
            Some(RelatedChange::Project(id)) => Some((id, ProjectState::read(&transaction, id)?)),
            _ => None,
        };
        let heading_before = match related {
            Some(RelatedChange::HeadingDeletion(id)) => Heading::get(&transaction, id)?,
            _ => None,
        };
        let today_before = match related {
            Some(RelatedChange::Today(day)) => Some((day, today_order::read(&transaction, day)?)),
            _ => None,
        };
        let tags_before = match related {
            Some(RelatedChange::Tags(ids)) => ids
                .iter()
                .map(|id| Ok((id, tags::Snapshot::read(&transaction, id)?)))
                .collect::<rusqlite::Result<Vec<_>>>()?,
            _ => Vec::new(),
        };
        let before = ids
            .iter()
            .map(|id| RowState::read(&transaction, id))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let value = apply(&transaction)?;
        let project = if let Some((id, before)) = project_before {
            let after = ProjectState::read(&transaction, id)?;
            (before != after).then(|| ProjectChange {
                id: id.to_owned(),
                before,
                after,
            })
        } else {
            None
        };
        let today = if let Some((day, before)) = today_before {
            let after = today_order::read(&transaction, day)?;
            (before != after).then(|| TodayChange {
                day: day.to_owned(),
                before,
                after,
            })
        } else {
            None
        };
        let deleted_heading = match heading_before {
            Some(heading) if Heading::get(&transaction, &heading.id)?.is_none() => Some(heading),
            _ => None,
        };
        let mut changes = Vec::new();
        for (id, before) in ids.iter().zip(before) {
            let after = RowState::read(&transaction, id)?;
            if before != after {
                changes.push(Change {
                    id: id.clone(),
                    before,
                    after,
                    checklist_on_removal: None,
                });
            }
        }
        let mut tags = Vec::new();
        for (id, before) in tags_before {
            let after = tags::Snapshot::read(&transaction, id)?;
            if before != after {
                tags.push(tags::Change {
                    id: id.clone(),
                    before,
                    after,
                });
            }
        }
        transaction.commit()?;
        if !tags.is_empty()
            || !changes.is_empty()
            || project.is_some()
            || deleted_heading.is_some()
            || today.is_some()
        {
            self.entries.truncate(self.cursor);
            self.entries.push_back(Entry {
                changes,
                project,
                deleted_heading,
                today,
                tags,
                selection,
                moved_ids: match related {
                    Some(RelatedChange::TaskInsertion(ids)) => Some(ids.to_vec()),
                    _ => None,
                },
            });
            if self.entries.len() > LIMIT {
                self.entries.pop_front();
            }
            self.cursor = self.entries.len();
            self.revision += 1;
            self.last_replay = None;
        }
        Ok(WriteResult {
            value,
            history: self.state(),
        })
    }

    pub(crate) fn replay<T>(
        &mut self,
        connection: &mut Connection,
        direction: Direction,
        revision: u64,
        read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<WriteResult<Replayed<T>>> {
        if revision.checked_add(1) == Some(self.revision)
            && let Some((last, index)) = self.last_replay
            && direction == last
        {
            let value = self.entries[index].response(read(connection)?);
            return Ok(WriteResult {
                value,
                history: self.state(),
            });
        }
        if revision != self.revision {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        let index = match direction {
            Direction::Undo => self
                .cursor
                .checked_sub(1)
                .ok_or(rusqlite::Error::QueryReturnedNoRows)?,
            Direction::Redo => self.cursor,
        };
        let mut entry = self
            .entries
            .get(index)
            .ok_or(rusqlite::Error::QueryReturnedNoRows)?
            .clone();
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(heading) = &entry.deleted_heading {
            match direction {
                Direction::Undo => heading.insert(&transaction)?,
                Direction::Redo
                    if Heading::get(&transaction, &heading.id)?.as_ref() != Some(heading) =>
                {
                    return Err(rusqlite::Error::QueryReturnedNoRows);
                }
                Direction::Redo => {}
            }
        }
        if direction == Direction::Undo {
            for change in &entry.tags {
                change.replay(&transaction, direction)?;
            }
        }
        for change in &mut entry.changes {
            change.replay(&transaction, direction)?;
        }
        if let Some(project) = &entry.project {
            project.replay(&transaction, direction)?;
        }
        if let (Direction::Redo, Some(heading)) = (direction, &entry.deleted_heading) {
            let remaining: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM tasks WHERE heading_id = ?1)",
                [&heading.id],
                |row| row.get(0),
            )?;
            if remaining {
                return Err(rusqlite::Error::QueryReturnedNoRows);
            }
            transaction.execute("DELETE FROM headings WHERE id = ?1", [&heading.id])?;
        }
        if let Some(today) = &entry.today {
            today.replay(&transaction, direction)?;
        }
        if direction == Direction::Redo {
            for change in &entry.tags {
                change.replay(&transaction, direction)?;
            }
        }
        let value = entry.response(read(&transaction)?);
        transaction.commit()?;
        self.entries[index] = entry;
        self.cursor = match direction {
            Direction::Undo => index,
            Direction::Redo => index + 1,
        };
        self.revision += 1;
        self.last_replay = Some((direction, index));
        Ok(WriteResult {
            value,
            history: self.state(),
        })
    }

    pub(crate) fn forget_purged(&mut self, mut ids: HashSet<String>) {
        if ids.is_empty() {
            return;
        }
        self.entries.truncate(self.cursor);
        for entry in &mut self.entries {
            for change in &mut entry.tags {
                change.forget_purged(&ids);
            }
            entry.tags.retain(|change| change.before != change.after);
        }
        self.entries.retain(|entry| {
            !entry.tags.is_empty()
                || !entry.changes.is_empty()
                || entry.project.is_some()
                || entry.deleted_heading.is_some()
                || entry.today.is_some()
        });
        let mut projects = HashSet::new();
        // Skipping a batch leaves its changes on disk. Earlier entries for those
        // rows can no longer be replayed against the state they originally wrote.
        self.entries = self
            .entries
            .drain(..)
            .rev()
            .filter(|entry| {
                if entry.changes.iter().any(|change| ids.contains(&change.id))
                    || entry
                        .project
                        .as_ref()
                        .is_some_and(|change| projects.contains(&change.id))
                {
                    ids.extend(entry.changes.iter().map(|change| change.id.clone()));
                    projects.extend(entry.project.iter().map(|change| change.id.clone()));
                    return false;
                }
                true
            })
            .collect();
        self.entries.make_contiguous().reverse();
        self.cursor = self.entries.len();
        self.revision += 1;
        self.last_replay = None;
    }
}
