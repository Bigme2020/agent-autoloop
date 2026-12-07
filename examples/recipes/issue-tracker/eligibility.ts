export type WorkItem = {
  id: string;
  rootId: string;
  type: "ITEM" | "WORKGROUP" | "TASK";
  categoryId: string | null;
  ownerId: string;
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
  return items
    .filter(
      (item) =>
        roots.has(item.type === "ITEM" ? item.id : item.rootId) &&
        item.deletedAt === null &&
        (item.status === "TODO" || item.status === "IN_PROGRESS") &&
        (item.ownerId === memberId || item.collaborators.includes(memberId)) &&
        Boolean(item.description.trim() || item.titleDocumentUrl?.trim()),
    )
    .map((item) => item.id);
}
