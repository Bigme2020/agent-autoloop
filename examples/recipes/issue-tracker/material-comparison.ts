type MaterialItem = { title: string; description: string; titleDocumentUrl?: string };
type Materials = {
  item: MaterialItem;
  parents: MaterialItem[];
  excluded: unknown;
  unassigned: unknown;
  documents: unknown;
};

export function materialContent(materials: Materials) {
  const content = (item: MaterialItem) => ({
    title: item.title,
    description: item.description,
    titleDocumentUrl: item.titleDocumentUrl,
  });
  return {
    item: content(materials.item),
    parents: materials.parents.map(content),
    excluded: materials.excluded,
    unassigned: materials.unassigned,
    documents: materials.documents,
  };
}

export function materialsChanged(previous: Materials, current: Materials) {
  return JSON.stringify(materialContent(previous)) !== JSON.stringify(materialContent(current));
}
