use rusqlite::Connection;

pub(crate) struct Area {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) position: i64,
    pub(crate) archived_at: Option<String>,
}

pub(crate) fn read(connection: &Connection) -> rusqlite::Result<Vec<Area>> {
    let mut statement = connection.prepare(
        "SELECT id, name, position, archived_at FROM areas
         ORDER BY position, id",
    )?;
    statement
        .query_map([], |row| {
            Ok(Area {
                id: row.get(0)?,
                name: row.get(1)?,
                position: row.get(2)?,
                archived_at: row.get(3)?,
            })
        })?
        .collect()
}
