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
