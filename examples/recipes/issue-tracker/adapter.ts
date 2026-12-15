import { lstatSync, readFileSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { WorkItem } from "./eligibility.ts";
import type { Tracker } from "./poll.ts";

type Request = {
  version: 1;
  server: string;
  tool: string;
  args: Record<string, unknown>;
  result?: Promise<{ ok: true; result: { details?: unknown } } | { ok: false; error: Error }>;
};
type Events = { emit(name: string, request: Request): void };
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid tracker response");
  return value as Record<string, unknown>;
};
export function parseWorkItem(value: unknown): WorkItem {
  const row = object(value);
  if (
    typeof row.id !== "string" ||
    !row.id ||
    typeof row.rootId !== "string" ||
    !(row.parentId === null || typeof row.parentId === "string") ||
    typeof row.title !== "string" ||
    typeof row.type !== "string" ||
    !["ITEM", "WORKGROUP", "TASK"].includes(row.type) ||
    !(row.categoryId === null || typeof row.categoryId === "string") ||
    !(row.ownerId === null || typeof row.ownerId === "string") ||
    typeof row.description !== "string" ||
    !(row.titleDocumentUrl === null || typeof row.titleDocumentUrl === "string") ||
    typeof row.status !== "string" ||
    !["TODO", "IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(row.status) ||
    !(row.deletedAt === null || (typeof row.deletedAt === "number" && Number.isFinite(row.deletedAt))) ||
    !Array.isArray(row.collaborators) ||
    !row.collaborators.every((x) => typeof x === "string")
  )
    throw new Error("Invalid tracker item");
  return row as WorkItem;
}
export function trackerFromEvents(events: Events): Tracker & {
  publishActivity(id: string, key: string, content: string): Promise<void>;
} {
  async function call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const request: Request = { version: 1, server: "tt-mcp", tool, args };
    events.emit("pi-mcp-adapter:runtime-tool-call:v1", request);
    if (!request.result) throw new Error("pi-mcp-adapter is unavailable");
    const outcome = await request.result;
    if (!outcome.ok) throw outcome.error;
    let result = object(object(outcome.result.details).mcpResult);
    if (result.omitted === true) {
      const path = result.fullResultPath;
      if (
        typeof path !== "string" ||
        !/^pi-mcp-output-[a-zA-Z0-9]+$/.test(basename(dirname(path))) ||
        !/^mcp-result-[a-f0-9]{8}\.txt$/.test(basename(path)) ||
        realpathSync(dirname(dirname(path))) !== realpathSync(tmpdir()) ||
        !lstatSync(dirname(path)).isDirectory() ||
        !lstatSync(path).isFile() ||
        realpathSync(path) !== join(realpathSync(dirname(path)), basename(path))
      )
        throw new Error("Tracker response was truncated");
      const raw = readFileSync(path);
      if (typeof result.rawResultBytes === "number" && raw.length !== result.rawResultBytes)
        throw new Error("Tracker response was truncated");
      result = object(JSON.parse(raw.toString("utf8")));
      unlinkSync(path);
      try {
        rmdirSync(dirname(path));
      } catch {
        /* The adapter may have saved other output there. */
      }
    }
    if (result.isError === true) throw new Error("Tracker request failed");
    const content = object(result.structuredContent);
    if (content.omitted === true) throw new Error("Tracker response was truncated");
    if (content.metadata !== undefined && object(content.metadata).error != null)
      throw new Error("Tracker request failed");
    return content;
  }
  return {
    async publishActivity(id, key, content) {
      const result = await call("issue_tracker_publish_activity", {
        metadata: { idempotencyKey: key },
        data: { target: { id }, activity: { type: "PROGRESS_UPDATE", content } },
      });
      object(result.data);
    },
    async search(offset) {
      const result = await call("issue_tracker_search", {
        data: { filter: { scope: "WORKSPACE" } },
        metadata: { page: { offset, limit: 1 } },
      });
      const page = object(object(result.metadata).page);
      const data = object(result.data);
      if (
        typeof page.offset !== "number" ||
        typeof page.total !== "number" ||
        !(page.nextOffset === null || typeof page.nextOffset === "number") ||
        !Array.isArray(data.items) ||
        !Array.isArray(data.treeItems)
      )
        throw new Error("Invalid tracker page");
      return {
        metadata: { page: { offset: page.offset, total: page.total, nextOffset: page.nextOffset } },
        data: { items: data.items.map(parseWorkItem), treeItems: data.treeItems.map(parseWorkItem) },
      };
    },
    async detail(id) {
      return { data: parseWorkItem((await call("issue_tracker_detail", { data: { target: { id } } })).data) };
    },
  };
}
