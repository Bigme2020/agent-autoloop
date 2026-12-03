type MaterialItem = { title: string; description: string; titleDocumentUrl?: string };
type Materials = {
  item: MaterialItem;
  parents: MaterialItem[];
  excluded: unknown;
  unassigned: unknown;
  documents: unknown;
};

export function materialContent(materials: Materials) {
  const text = (value: string) => value.replace(/\r\n/g, "\n");
  const content = (item: MaterialItem) => ({
    title: text(item.title),
    description: text(item.description),
    titleDocumentUrl: item.titleDocumentUrl,
  });
  return {
    item: content(materials.item),
    parents: materials.parents.map(content),
    excluded: materials.excluded,
    unassigned: materials.unassigned,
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
