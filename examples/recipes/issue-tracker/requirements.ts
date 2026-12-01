import type { WorkItem } from "./eligibility.ts";

type Dependencies = {
  read(url: string): Promise<string>;
  classify(child: WorkItem, source: WorkItem, text: string): Promise<unknown>;
};
const body = (item: WorkItem) => {
  const description = item.description.trim();
  const markdownLink = /^\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+(?:["'][^"']*["']|\([^)]*\)))?\s*\)$/.exec(
    description,
  );
  return item.titleDocumentUrl &&
    (description === item.titleDocumentUrl ||
      description === `<${item.titleDocumentUrl}>` ||
      (markdownLink?.[1] ?? markdownLink?.[2]) === item.titleDocumentUrl)
    ? ""
    : description;
};
export async function assessRequirements(
  child: WorkItem,
  parents: WorkItem[],
  deps: Dependencies,
): Promise<"yes" | "no" | "unknown"> {
  if (body(child)) return "yes";
  if (child.titleDocumentUrl?.trim()) {
    try {
      if ((await deps.read(child.titleDocumentUrl)).trim()) return "yes";
    } catch {
      return "unknown";
    }
  }
  let unknown = false;
  for (const source of parents) {
    const documents = [body(source)];
    if (source.titleDocumentUrl?.trim()) {
      try {
        documents.push(await deps.read(source.titleDocumentUrl));
      } catch {
        unknown = true;
      }
    }
    for (const text of documents.filter((value) => value.trim())) {
      try {
        const result = await deps.classify(child, source, text);
        if (
          !result ||
          typeof result !== "object" ||
          !("result" in result) ||
          !("childId" in result) ||
          !("sourceId" in result) ||
          result.childId !== child.id ||
          result.sourceId !== source.id
        ) {
          unknown = true;
          continue;
        }
        if (result.result === "covered") {
          if (
            "excerpt" in result &&
            typeof result.excerpt === "string" &&
            result.excerpt.trim() &&
            text.includes(result.excerpt)
          )
            return "yes";
          unknown = true;
        } else if (result.result !== "not-covered") unknown = true;
      } catch {
        unknown = true;
      }
    }
  }
  return unknown ? "unknown" : "no";
}
