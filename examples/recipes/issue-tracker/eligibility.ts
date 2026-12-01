export type WorkItem = {
  id: string;
  rootId: string;
  parentId: string | null;
  title: string;
  type: "ITEM" | "WORKGROUP" | "TASK";
  categoryId: string | null;
  ownerId: string | null;
  collaborators: readonly string[];
  description: string;
  titleDocumentUrl?: string | null;
  status: "TODO" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
  deletedAt: number | null;
};

export function eligibleItemIds(
  items: readonly WorkItem[],
  { categoryId, memberId }: { categoryId: string; memberId: string },
): string[] {
  const roots = new Set(
    items
      .filter((item) => item.type === "ITEM" && item.deletedAt === null && item.categoryId === categoryId)
      .map((item) => item.id),
  );
  const byId = new Map(items.map((item) => [item.id, item]));
  const eligible = items.filter(
    (item) =>
      roots.has(item.type === "ITEM" ? item.id : item.rootId) &&
      item.deletedAt === null &&
      (item.status === "TODO" || item.status === "IN_PROGRESS") &&
      item.ownerId === memberId &&
      Boolean(item.description.trim() || item.titleDocumentUrl?.trim()),
  );
  const blockedParents = new Set<string>();
  for (const item of eligible) {
    let parentId = item.parentId;
    const seen = new Set<string>();
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      blockedParents.add(parentId);
      parentId = byId.get(parentId)?.parentId ?? null;
    }
  }
  return eligible.filter((item) => !blockedParents.has(item.id)).map((item) => item.id);
}
