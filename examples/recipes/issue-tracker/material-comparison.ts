type MaterialItem = { title: string; description: string; titleDocumentUrl?: string | null };
type Materials = {
  item: MaterialItem;
  parents: MaterialItem[];
  excluded: unknown;
  unassigned: unknown;
  eligibleChildren?: unknown;
  children?: (MaterialItem & { id: string })[];
  documents: unknown;
};

export function materialContent(materials: Materials) {
  const text = (value: string) => {
    const normalized = value.replace(/\r\n/g, "\n");
    if (/[<`~]/.test(normalized)) return normalized;
    return normalized.replace(/^(#{1,6}) +([\p{L}\p{N} ]*[\p{L}\p{N}])(?: +#+)? *$/gmu, "$1 $2");
  };
  const content = (item: MaterialItem) => ({
    title: item.title.replace(/\r\n/g, "\n"),
    description: text(item.description),
    titleDocumentUrl: item.titleDocumentUrl,
  });
  const ids = (value: unknown) =>
    Array.isArray(value) && value.every((id) => typeof id === "string") ? [...value].sort() : value;
  return {
    item: content(materials.item),
    parents: materials.parents.map(content),
    excluded: ids(materials.excluded),
    unassigned: ids(materials.unassigned),
    eligibleChildren: ids(materials.eligibleChildren ?? []),
    children: (materials.children ?? []).map((child) => ({ id: child.id, ...content(child) })),
    documents: Array.isArray(materials.documents)
      ? materials.documents.map((document: unknown) =>
          document && typeof document === "object" && "text" in document && typeof document.text === "string"
            ? { ...document, text: text(document.text) }
            : document,
        )
      : materials.documents,
  };
}

export function materialsChanged(previous: Materials, current: Materials) {
  return JSON.stringify(materialContent(previous)) !== JSON.stringify(materialContent(current));
}
