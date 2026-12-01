use std::collections::HashSet;

use caseless::Caseless;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::task_history::Direction;

pub(crate) fn normalized(value: &str) -> String {
    if value.is_ascii() {
        return value.to_ascii_lowercase();
    }
    value.nfkc().default_case_fold().nfkc().collect()
}

pub(crate) fn name(value: &str) -> Result<(String, String), String> {
    let display = value.trim();
    let key = normalized(display).trim().to_owned();
    if key.is_empty() || display.chars().any(char::is_control) {
        return Err("Enter a tag name without control characters.".into());
    }
    Ok((display.to_owned(), key))
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Tag {
    pub(crate) id: String,
    pub(crate) name: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Task,
    Project,
}

impl Kind {
    pub(crate) fn links(self) -> &'static str {
        match self {
            Self::Task => "task_tags",
            Self::Project => "project_tags",
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Hash, Serialize)]
pub(crate) struct Target {
    pub(crate) kind: Kind,
    pub(crate) id: String,
}

impl Target {
    pub(crate) fn validate(&self, connection: &Connection) -> rusqlite::Result<()> {
        let sql = match self.kind {
            Kind::Task => "SELECT EXISTS(SELECT 1 FROM tasks t WHERE t.id = ?1
                AND t.status = 'pending' AND t.trashed_at IS NULL
                AND (t.area_id IS NULL OR EXISTS(SELECT 1 FROM areas a WHERE a.id = t.area_id AND a.archived_at IS NULL))
                AND (t.project_id IS NULL OR EXISTS(SELECT 1 FROM active_projects p WHERE p.id = t.project_id)))",
            Kind::Project => "SELECT EXISTS(SELECT 1 FROM active_projects WHERE id = ?1)",
        };
        let exists: bool = connection.query_row(sql, [&self.id], |row| row.get(0))?;
        if exists {
            Ok(())
        } else {
            Err(rusqlite::Error::QueryReturnedNoRows)
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Membership {
    tag_id: String,
    #[serde(flatten)]
    target: Target,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Catalog {
    pub(crate) tags: Vec<Tag>,
    memberships: Vec<Membership>,
}

impl Catalog {
    pub(crate) fn read_names(connection: &Connection) -> rusqlite::Result<Vec<Tag>> {
        connection
            .prepare("SELECT id, name FROM tags ORDER BY name_key, id")?
            .query_map([], |row| {
                Ok(Tag {
                    id: row.get(0)?,
                    name: row.get(1)?,
                })
            })?
            .collect()
    }

    pub(crate) fn read(connection: &Connection) -> rusqlite::Result<Self> {
        let tags = Self::read_names(connection)?;
        let mut memberships = Vec::new();
        for kind in [Kind::Task, Kind::Project] {
            let mut statement = connection.prepare(&format!(
                "SELECT tag_id, member_id FROM {} ORDER BY tag_id, member_id",
                kind.links()
            ))?;
            let links = statement.query_map([], |row| {
                Ok(Membership {
                    tag_id: row.get(0)?,
                    target: Target {
                        kind,
                        id: row.get(1)?,
                    },
                })
            })?;
            for link in links {
                memberships.push(link?);
            }
        }
        Ok(Self { tags, memberships })
    }

    pub(crate) fn validate(&self, connection: &Connection) -> rusqlite::Result<()> {
        let mut key = connection.prepare("SELECT name_key FROM tags WHERE id = ?1")?;
        for tag in &self.tags {
            let expected = name(&tag.name).map_err(|_| rusqlite::Error::InvalidQuery)?;
            let stored: String = key.query_row([&tag.id], |row| row.get(0))?;
            if (tag.name.as_str(), stored) != (expected.0.as_str(), expected.1) {
                return Err(rusqlite::Error::InvalidQuery);
            }
        }
        for link in &self.memberships {
            let table = match link.target.kind {
                Kind::Task => "tasks",
                Kind::Project => "projects",
            };
            if !connection
                .prepare(&format!("SELECT 1 FROM {table} WHERE id = ?1"))?
                .exists([&link.target.id])?
                || !key.exists([&link.tag_id])?
            {
                return Err(rusqlite::Error::InvalidQuery);
            }
        }
        Ok(())
    }

    pub(crate) fn restore(&self, connection: &Connection) -> rusqlite::Result<()> {
        for tag in &self.tags {
            let (_, key) = name(&tag.name).map_err(|_| rusqlite::Error::InvalidQuery)?;
            upsert(connection, &tag.id, &tag.name, &key)?;
        }
        for link in &self.memberships {
            set_membership(connection, &link.tag_id, &link.target, true)?;
        }
        Ok(())
    }
}

pub(crate) fn upsert(
    connection: &Connection,
    id: &str,
    name: &str,
    key: &str,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO tags (id, name, name_key) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, name_key = excluded.name_key",
        params![id, name, key],
    )?;
    Ok(())
}

pub(crate) fn set_membership(
    connection: &Connection,
    tag: &str,
    target: &Target,
    present: bool,
) -> rusqlite::Result<()> {
    let table = target.kind.links();
    let sql = if present {
        format!("INSERT INTO {table} (tag_id, member_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING")
    } else {
        format!("DELETE FROM {table} WHERE tag_id = ?1 AND member_id = ?2")
    };
    connection.prepare(&sql)?.execute(params![tag, target.id])?;
    Ok(())
}

#[derive(Clone, PartialEq)]
pub(crate) struct Snapshot {
    name: String,
    key: String,
    members: Vec<Target>,
}

impl Snapshot {
    pub(crate) fn read(connection: &Connection, id: &str) -> rusqlite::Result<Option<Self>> {
        let Some((name, key)) = connection
            .query_row(
                "SELECT name, name_key FROM tags WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
        else {
            return Ok(None);
        };
        let mut members = Vec::new();
        for kind in [Kind::Task, Kind::Project] {
            let mut statement = connection.prepare(&format!(
                "SELECT member_id FROM {} WHERE tag_id = ?1 ORDER BY member_id",
                kind.links()
            ))?;
            for member in statement.query_map([id], |row| {
                Ok(Target {
                    kind,
                    id: row.get(0)?,
                })
            })? {
                members.push(member?);
            }
        }
        Ok(Some(Self { name, key, members }))
    }
}

#[derive(Clone)]
pub(crate) struct Change {
    pub(crate) id: String,
    pub(crate) before: Option<Snapshot>,
    pub(crate) after: Option<Snapshot>,
}

impl Change {
    pub(crate) fn forget_purged(&mut self, ids: &HashSet<String>) {
        for snapshot in self.before.iter_mut().chain(self.after.iter_mut()) {
            snapshot
                .members
                .retain(|target| target.kind != Kind::Task || !ids.contains(&target.id));
        }
    }

    pub(crate) fn replay(
        &self,
        connection: &Connection,
        direction: Direction,
    ) -> rusqlite::Result<()> {
        let (expected, target) = match direction {
            Direction::Undo => (&self.after, &self.before),
            Direction::Redo => (&self.before, &self.after),
        };
        if Snapshot::read(connection, &self.id)? != *expected {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        let Some(target) = target else {
            connection.execute("DELETE FROM tags WHERE id = ?1", [&self.id])?;
            return Ok(());
        };
        upsert(connection, &self.id, &target.name, &target.key)?;
        let previous: HashSet<_> = expected.iter().flat_map(|state| &state.members).collect();
        let next: HashSet<_> = target.members.iter().collect();
        for member in previous.difference(&next) {
            set_membership(connection, &self.id, member, false)?;
        }
        for member in next.difference(&previous) {
            set_membership(connection, &self.id, member, true)?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(crate) enum Edit {
    Save {
        id: String,
        name: String,
        create: bool,
    },
    Delete {
        id: String,
    },
    Assign {
        id: String,
        targets: Vec<Target>,
        present: bool,
    },
}

impl Edit {
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::Save { id, .. } | Self::Delete { id } | Self::Assign { id, .. } => id,
        }
    }

    pub(crate) fn apply(
        &self,
        connection: &Connection,
    ) -> rusqlite::Result<Result<(), &'static str>> {
        match self {
            Self::Save {
                id,
                name: display,
                create,
            } => {
                let (display, key) = name(display).map_err(|_| rusqlite::Error::InvalidQuery)?;
                let conflict = connection
                    .prepare("SELECT 1 FROM tags WHERE name_key = ?1 AND id <> ?2")?
                    .exists(params![key, id])?;
                if conflict {
                    return Ok(Err("A tag with this name already exists."));
                }
                if !create && !exists(connection, id)? {
                    return Ok(Err("This tag is no longer available."));
                }
                upsert(connection, id, &display, &key)?;
            }
            Self::Delete { id } => {
                connection.execute("DELETE FROM tags WHERE id = ?1", [id])?;
            }
            Self::Assign {
                id,
                targets,
                present,
            } => {
                if !exists(connection, id)? {
                    return Ok(Err("This tag is no longer available."));
                }
                let targets: HashSet<_> = targets.iter().collect();
                for target in &targets {
                    match target.validate(connection) {
                        Err(rusqlite::Error::QueryReturnedNoRows) => {
                            return Ok(Err("A selected task or project is no longer available."));
                        }
                        result => result?,
                    }
                }
                for target in targets {
                    set_membership(connection, id, target, *present)?;
                }
            }
        }
        Ok(Ok(()))
    }
}

fn exists(connection: &Connection, id: &str) -> rusqlite::Result<bool> {
    connection
        .prepare("SELECT 1 FROM tags WHERE id = ?1")?
        .exists([id])
}

#[tauri::command]
pub(crate) async fn list_tags(
    store: tauri::State<'_, crate::inbox::InboxStore>,
) -> Result<Catalog, String> {
    crate::inbox::with_connection(store, |connection| Catalog::read(connection)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_history::TaskHistory;

    #[test]
    fn normalized_names_use_full_unicode_case_folding() {
        for (left, right) in [
            ("Straße", "STRASSE"),
            ("Ｃａｆé", "CAFE\u{301}"),
            ("Σ", "ς"),
            ("计划", "计划"),
        ] {
            assert_eq!(name(left).unwrap().1, name(right).unwrap().1);
        }
        assert!(name(" \t ").is_err());
        assert!(name("bad\nname").is_err());
    }

    #[test]
    fn mixed_assignment_is_atomic_and_tag_deletion_is_reversible() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tags.sqlite3");
        let mut connection = crate::persistence::open(&path).unwrap();
        connection
            .execute_batch(
                "INSERT INTO tasks(id, title) VALUES ('task', 'Task');
             INSERT INTO projects(id, title, position) VALUES ('project', 'Project', 1);",
            )
            .unwrap();
        let mut history = TaskHistory::default();
        let ids = ["tag".to_owned()];
        let apply = |history: &mut TaskHistory, connection: &mut Connection, edit: Edit| {
            history.record_tags(connection, &[], &ids, None, |connection| {
                edit.apply(connection)
            })
        };
        let edit = |id: &str, name: &str| Edit::Save {
            id: id.into(),
            name: name.into(),
            create: true,
        };
        assert!(
            apply(&mut history, &mut connection, edit("tag", "Café"))
                .unwrap()
                .value
                .is_ok()
        );
        assert!(
            edit("other", "ＣＡＦÉ")
                .apply(&connection)
                .unwrap()
                .is_err()
        );
        let targets = vec![
            Target {
                kind: Kind::Task,
                id: "task".into(),
            },
            Target {
                kind: Kind::Project,
                id: "project".into(),
            },
        ];
        let assign = || Edit::Assign {
            id: "tag".into(),
            targets: targets.clone(),
            present: true,
        };
        connection
            .execute_batch(
                "CREATE TRIGGER reject_tag BEFORE INSERT ON project_tags
            BEGIN SELECT RAISE(ABORT, 'test failure'); END;",
            )
            .unwrap();
        assert!(apply(&mut history, &mut connection, assign()).is_err());
        assert!(Catalog::read(&connection).unwrap().memberships.is_empty());
        connection.execute_batch("DROP TRIGGER reject_tag").unwrap();
        let assignment = apply(&mut history, &mut connection, assign()).unwrap();
        let repeat = apply(&mut history, &mut connection, assign()).unwrap();
        assert_eq!(assignment.history.revision, repeat.history.revision);
        let undo = history
            .replay(
                &mut connection,
                Direction::Undo,
                repeat.history.revision,
                Catalog::read,
            )
            .unwrap();
        assert!(Catalog::read(&connection).unwrap().memberships.is_empty());
        history
            .replay(
                &mut connection,
                Direction::Redo,
                undo.history.revision,
                Catalog::read,
            )
            .unwrap();
        assert_eq!(Catalog::read(&connection).unwrap().memberships.len(), 2);
        let deleted = apply(
            &mut history,
            &mut connection,
            Edit::Delete { id: "tag".into() },
        )
        .unwrap();
        assert!(Catalog::read(&connection).unwrap().tags.is_empty());
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM tasks", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            1
        );
        history
            .replay(
                &mut connection,
                Direction::Undo,
                deleted.history.revision,
                Catalog::read,
            )
            .unwrap();
        drop(connection);
        assert_eq!(
            Catalog::read(&crate::persistence::open(&path).unwrap())
                .unwrap()
                .memberships
                .len(),
            2
        );
    }
}
