export type Selection = {
  ids: ReadonlySet<string>;
  anchor: string | null;
  active: string | null;
};

export const emptySelection: Selection = { ids: new Set(), anchor: null, active: null };

export function selectRow(
  selection: Selection,
  order: string[],
  id: string,
  extend: boolean,
  toggle: boolean,
): Selection {
  if (extend) {
    const anchor = selection.anchor ?? selection.active ?? id;
    const start = order.indexOf(anchor);
    const end = order.indexOf(id);
    if (start !== -1 && end !== -1) {
      return {
        ids: new Set(order.slice(Math.min(start, end), Math.max(start, end) + 1)),
        anchor,
        active: id,
      };
    }
  }
  const ids = toggle ? new Set(selection.ids) : new Set<string>();
  if (toggle && ids.has(id)) ids.delete(id);
  else ids.add(id);
  return { ids, anchor: id, active: id };
}

export function selectionAfterRemoval(
  selection: Selection,
  order: string[],
  removed: ReadonlySet<string>,
): Selection {
  const keep = order.filter((id) => !removed.has(id) && selection.ids.has(id));
  if (keep.length) {
    const active = selection.active && keep.includes(selection.active) ? selection.active : keep[0];
    const anchor = selection.anchor && keep.includes(selection.anchor) ? selection.anchor : active;
    return { ids: new Set(keep), anchor, active };
  }

  const index = order.indexOf(selection.active ?? "");
  const pivot = index === -1 ? order.findIndex((id) => removed.has(id)) : index;
  const neighbor = order.slice(Math.max(0, pivot)).find((id) => !removed.has(id))
    ?? order.slice(0, Math.max(0, pivot)).reverse().find((id) => !removed.has(id));
  return neighbor ? { ids: new Set([neighbor]), anchor: neighbor, active: neighbor } : emptySelection;
}

export function selectionAfterReplay(
  current: Selection,
  before: string[],
  after: string[],
  affected: string[],
  original: Selection | null,
): Selection {
  const affectedIds = new Set(affected);
  const visible = new Set(after);
  const previous = original ?? current;
  const originalIds = original && after.filter((id) => original.ids.has(id));
  const restoredIds = after.filter((id) => affectedIds.has(id));
  const ids = originalIds?.length ? originalIds : restoredIds;
  if (ids.length) {
    const selected = new Set(ids);
    const active = previous.active && selected.has(previous.active) ? previous.active : ids[0];
    const anchor = previous.anchor && selected.has(previous.anchor) ? previous.anchor : active;
    return { ids: selected, active, anchor };
  }
  const removed = new Set(before.filter((id) => !visible.has(id)));
  if (removed.size) return selectionAfterRemoval(current, before, removed);
  return current;
}
