use serde::Deserialize;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MoveDirection {
    Up,
    Down,
}

pub(crate) fn adjacent_swap<'a>(
    ids: impl Iterator<Item = &'a str>,
    id: &str,
    neighbor: &str,
    direction: MoveDirection,
) -> rusqlite::Result<Option<(usize, usize)>> {
    let ids: Vec<_> = ids.collect();
    let index = ids
        .iter()
        .position(|item| *item == id)
        .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let other = ids
        .iter()
        .position(|item| *item == neighbor)
        .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let (before, after) = match direction {
        MoveDirection::Up => (
            other.checked_add(1) == Some(index),
            index.checked_add(1) == Some(other),
        ),
        MoveDirection::Down => (
            index.checked_add(1) == Some(other),
            other.checked_add(1) == Some(index),
        ),
    };
    if after {
        return Ok(None);
    }
    if !before {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    Ok(Some((index, other)))
}
