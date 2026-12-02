export type Tag = { id: string; name: string };
export type TagTarget = { kind: "task" | "project"; id: string };
export type TagCatalog = { tags: Tag[]; memberships: (TagTarget & { tagId: string })[] };
export type TagEdit =
  | { action: "save"; id: string; name: string; create: boolean }
  | { action: "delete"; id: string }
  | { action: "assign"; id: string; targets: TagTarget[]; present: boolean };

export const tagTargetKey = ({ kind, id }: TagTarget) => `${kind}:${id}`;

export function createTagFilter(catalog: TagCatalog, tagId: string | null, filterIds: string[], revealedTaskId: string | null) {
  const membershipByTarget = new Map<string, Set<string>>();
  for (const link of catalog.memberships) {
    const key = tagTargetKey(link);
    const existing = membershipByTarget.get(key);
    if (existing) existing.add(link.tagId);
    else membershipByTarget.set(key, new Set([link.tagId]));
  }

  const activeTagFilters = filterIds.filter((id) => catalog.tags.some((tag) => tag.id === id));
  function matchesTags(kind: TagTarget["kind"], id: string) {
    const assigned = membershipByTarget.get(tagTargetKey({ kind, id }));
    if (tagId) return assigned?.has(tagId) ?? false;
    if (kind === "task" && revealedTaskId === id) return true;
    return activeTagFilters.every((tag) => assigned?.has(tag));
  }
  return { membershipByTarget, activeTagFilters, matchesTags };
}
