type MaterialItem = {
  id?: string;
  parentId?: string | null;
  rootId?: string;
  title: string;
  description: string;
  titleDocumentUrl?: string | null;
};
type Materials = {
  item: MaterialItem;
  parents: MaterialItem[];
  excluded: unknown;
  unassigned: unknown;
  eligibleChildren?: unknown;
  children?: (MaterialItem & { id: string })[];
  reservedChildren?: string[];
  childAllocations?: { id: string; ownerId: string | null; parentId: string | null; active: boolean }[];
  documents: unknown;
};

export function childScope(agreement?: string) {
  const lines = agreement?.split(/\r?\n/).filter((line) => /^范围[：:]/.test(line)) ?? [];
  const scope = { inside: new Set<string>(), outside: new Set<string>() };
  if (lines.length !== 1) return scope;
  for (const [, kind, id] of lines[0].matchAll(/〔范围([内外])子项：([^〔〕\n]+)〕/g)) {
    if (id === id.trim()) (kind === "内" ? scope.inside : scope.outside).add(id);
  }
  for (const id of scope.inside) scope.outside.delete(id);
  return scope;
}

export function unresolvedScopeExpansion(ids: unknown, agreement?: string) {
  const { outside } = childScope(agreement);
  return Array.isArray(ids) && ids.some((id) => !outside.has(id));
}

export function includedChildUnavailable(materials: Materials, agreement?: string) {
  const { inside } = childScope(agreement);
  return [...inside].some(
    (id) =>
      !materials.reservedChildren?.includes(id) ||
      !Array.isArray(materials.unassigned) ||
      !materials.unassigned.includes(id) ||
      !materials.childAllocations?.some((child) => child.id === id && child.active),
  );
}

export function materialContent(materials: Materials) {
  const text = (value: string) => {
    const normalized = value.replace(/\r\n/g, "\n");
    if (/[<`~\u2028\u2029]/.test(normalized)) return normalized;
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
    childAllocations: materials.childAllocations ?? [],
    documents: Array.isArray(materials.documents)
      ? materials.documents.map((document: unknown) =>
          document && typeof document === "object" && "text" in document && typeof document.text === "string"
            ? { ...document, text: text(document.text) }
            : document,
        )
      : materials.documents,
  };
}

export function materialLineage({ item, parents }: Materials) {
  return [item, ...parents].map(({ id, parentId, rootId }) => [id, parentId, rootId]);
}

export function documentUrls(items: MaterialItem[]) {
  return new Set(items.flatMap(({ titleDocumentUrl }) => titleDocumentUrl?.trim() || []));
}

export function scopedMaterials(source: Materials, agreement?: string) {
  const { outside } = childScope(agreement);
  if (!outside.size) return source;
  const relevant = (id: string) => !outside.has(id);
  const filter = (value: unknown) =>
    Array.isArray(value) && value.every((id) => typeof id === "string") ? value.filter(relevant) : value;
  const children = source.children ?? [];
  const outsideUrls = documentUrls(children.filter(({ id }) => !relevant(id)));
  const retainedUrls = documentUrls([source.item, ...source.parents, ...children.filter(({ id }) => relevant(id))]);
  const scopeItem = (item: MaterialItem) => {
    const scoped = { ...item };
    // The tracker already uses this counter to validate each read. Compare the retained evidence across reads.
    if ("treeVersion" in scoped && Number.isSafeInteger(scoped.treeVersion)) delete scoped.treeVersion;
    if ("children" in scoped && Array.isArray(scoped.children))
      scoped.children = scoped.children.filter(
        (child: unknown) =>
          !child || typeof child !== "object" || !("id" in child) || typeof child.id !== "string" || relevant(child.id),
      );
    return scoped;
  };
  return {
    ...source,
    item: scopeItem(source.item),
    parents: source.parents.map(scopeItem),
    excluded: filter(source.excluded),
    unassigned: filter(source.unassigned),
    eligibleChildren: filter(source.eligibleChildren),
    reservedChildren: source.reservedChildren?.filter(relevant),
    children: source.children?.filter(({ id }) => relevant(id)),
    childAllocations: source.childAllocations?.filter(({ id }) => relevant(id)),
    documents:
      outsideUrls.size && Array.isArray(source.documents)
        ? source.documents.filter(
            (document: unknown) =>
              !document ||
              typeof document !== "object" ||
              !("url" in document) ||
              typeof document.url !== "string" ||
              !outsideUrls.has(document.url) ||
              retainedUrls.has(document.url) ||
              agreement?.includes(`〔文档范围：${document.url} | `),
          )
        : source.documents,
  };
}

export function materialsChanged(previous: Materials, current: Materials, agreement?: string) {
  const before = materialContent(scopedMaterials(previous, agreement));
  const after = materialContent(scopedMaterials(current, agreement));
  if (previous.childAllocations === undefined || current.childAllocations === undefined) {
    before.childAllocations = [];
    after.childAllocations = [];
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  const marker = agreement?.match(/〔文档范围：(https?:\/\/[^\s|〕]+) \| (# [^\n〕]+)〕/g);
  const scopeLines = agreement?.split(/\r?\n/).filter((line) => /^范围[：:]/.test(line)) ?? [];
  if (
    marker?.length !== 1 ||
    scopeLines.length !== 1 ||
    !scopeLines[0].includes(marker[0]) ||
    !Array.isArray(previous.documents) ||
    !Array.isArray(current.documents) ||
    !Array.isArray(before.documents) ||
    !Array.isArray(after.documents)
  )
    return true;
  const match = /^〔文档范围：(https?:\/\/[^\s|〕]+) \| (# [^\n〕]+)〕$/.exec(marker[0]);
  if (!match) return true;
  const [url, heading] = match.slice(1);
  const section = (document: unknown) => {
    if (!document || typeof document !== "object" || !("url" in document) || !("text" in document)) return;
    if (document.url !== url || typeof document.text !== "string" || /[<`~\[\]\\&\r\u2028\u2029]/.test(document.text))
      return;
    // Only plain paragraphs and unambiguous ATX headings can safely exclude other sections.
    const lines = document.text.split("\n");
    if (
      lines.some(
        (line) =>
          /^[ \t>+*\-]/.test(line) ||
          /^\d+[.)] /.test(line) ||
          /^=+\s*$/.test(line) ||
          (line.startsWith("#") && !/^#{1,6} [\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u.test(line)),
      )
    )
      return;
    const matches = [...document.text.matchAll(/^# [^\n]*$/gm)];
    const headings = matches.map((entry) => entry[0]);
    if (headings.filter((value) => value === heading).length !== 1) return;
    const index = headings.indexOf(heading);
    return {
      headings,
      body: document.text.slice(matches[index].index, matches[index + 1]?.index),
      prefix: document.text.slice(0, matches[0].index),
    };
  };
  const oldIndex = previous.documents.findIndex((document) => section(document));
  const newIndex = current.documents.findIndex((document) => section(document));
  if (oldIndex < 0 || oldIndex !== newIndex) return true;
  const oldSection = section(previous.documents[oldIndex]);
  const newSection = section(current.documents[newIndex]);
  if (JSON.stringify(oldSection) !== JSON.stringify(newSection)) return true;
  before.documents[oldIndex] = after.documents[newIndex];
  return JSON.stringify(before) !== JSON.stringify(after);
}
