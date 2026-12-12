import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { WorkItem } from "./eligibility.ts";
import { withStopFence } from "./stop-fence.ts";

type RunEvent = { id: string | number; source: string; type: string; detail: string };
type ActiveRun = { id: number; state: string; rule: string; events: RunEvent[] };
type Fact = { changes: { table: string; key: string; row: unknown }[] };
export type StopActiveDependencies = {
  state(): Promise<{ runs: ActiveRun[] }>;
  why(run: number): Promise<Fact[]>;
  detail(id: string): Promise<WorkItem | null>;
  cancel(run: number): Promise<unknown>;
  notify(id: string, title: string): void | Promise<void>;
  stateDirectory: string;
  rule: string;
  categoryId: string;
  memberId: string;
};

const digest = (id: string) => createHash("sha256").update(id).digest("hex");
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
function claimedItem(run: ActiveRun): { id: string; event: RunEvent } | null {
  if (
    !Number.isSafeInteger(run.id) ||
    run.id < 1 ||
    run.state !== "claimed" ||
    !Array.isArray(run.events) ||
    run.events.length !== 1
  )
    return null;
  const [event] = run.events;
  if (event.source !== "issue-tracker" || event.type !== "issue.ready" || typeof event.detail !== "string") return null;
  let detail: unknown;
  try {
    detail = JSON.parse(event.detail);
  } catch {
    return null;
  }
  const dispatch = object(detail);
  if (
    !dispatch ||
    typeof dispatch.id !== "string" ||
    !dispatch.id ||
    !Array.isArray(dispatch.excluded) ||
    !dispatch.excluded.every((id) => typeof id === "string") ||
    !Array.isArray(dispatch.unassigned) ||
    !dispatch.unassigned.every((id) => typeof id === "string")
  )
    return null;
  return { id: dispatch.id, event };
}
function sameEvent(a: RunEvent, b: Record<string, unknown>): boolean {
  return String(a.id) === String(b.id) && a.source === b.source && a.type === b.type && a.detail === b.detail;
}
function runIsBound(runId: number, event: RunEvent, facts: Fact[]): boolean {
  const rows = facts.flatMap((fact) =>
    fact.changes.filter((change) => change.table === "events").map((change) => change.row),
  );
  return (
    rows.some((row) => {
      const value = object(row);
      return value !== null && sameEvent(event, value);
    }) && facts.some((fact) => fact.changes.some((change) => change.table === "runs" && change.key === String(runId)))
  );
}
function isWorkItem(value: unknown): value is WorkItem {
  const row = object(value);
  return (
    !!row &&
    typeof row.id === "string" &&
    typeof row.rootId === "string" &&
    (row.parentId === null || typeof row.parentId === "string") &&
    ["ITEM", "WORKGROUP", "TASK"].includes(String(row.type)) &&
    (row.categoryId === null || typeof row.categoryId === "string") &&
    (row.ownerId === null || typeof row.ownerId === "string") &&
    ["TODO", "IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(String(row.status)) &&
    (row.deletedAt === null || typeof row.deletedAt === "number") &&
    Array.isArray(row.collaborators) &&
    row.collaborators.every((member) => typeof member === "string")
  );
}
async function eligibility(
  deps: StopActiveDependencies,
  id: string,
): Promise<{ status: "eligible" | "ineligible" | "unknown"; item?: WorkItem }> {
  const rows = new Map<string, WorkItem>();
  try {
    const first = await deps.detail(id);
    if (!isWorkItem(first) || first.id !== id) return { status: "unknown" };
    rows.set(first.id, first);
    for (let cursor: WorkItem | undefined = first; cursor?.parentId;) {
      if (rows.has(cursor.parentId)) return { status: "unknown" };
      const parent = await deps.detail(cursor.parentId);
      if (!isWorkItem(parent) || parent.id !== cursor.parentId || parent.rootId !== first.rootId)
        return { status: "unknown" };
      rows.set(parent.id, parent);
      cursor = parent;
    }
    const root = rows.get(first.rootId);
    if (!root || root.type !== "ITEM" || root.deletedAt !== null || root.categoryId !== deps.categoryId)
      return { status: "ineligible", item: first };
    if (
      first.deletedAt !== null ||
      (first.status !== "TODO" && first.status !== "IN_PROGRESS") ||
      first.ownerId !== deps.memberId ||
      [...rows.values()].some(
        (parent) =>
          parent.id !== first.id &&
          (parent.deletedAt !== null || (parent.status !== "TODO" && parent.status !== "IN_PROGRESS")),
      )
    )
      return { status: "ineligible", item: first };
    return { status: "eligible", item: first };
  } catch {
    return { status: "unknown" };
  }
}
function persistFence(path: string, marker: { id: string; title: string; run: number }) {
  const target = join(path, `${digest(marker.id)}.stopped.json`);
  if (!existsSync(target)) {
    const temporary = `${target}.${process.pid}.tmp`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(marker));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, target);
  } else {
    const existing = JSON.parse(readFileSync(target, "utf8"));
    if (existing.id !== marker.id || existing.run !== marker.run) throw new Error("Conflicting stop fence");
  }
}

export async function stopActiveRuns(deps: StopActiveDependencies): Promise<{ stopped: string[]; paused: string[] }> {
  const state = await deps.state();
  if (!state || !Array.isArray(state.runs)) throw new Error("Invalid owner state");
  const candidates: { run: ActiveRun; id: string; event: RunEvent }[] = [];
  const paused: string[] = [];
  for (const run of state.runs) {
    if (run.rule !== deps.rule || run.state !== "claimed") continue;
    const binding = claimedItem(run);
    if (!binding) continue;
    const facts = await deps.why(run.id);
    if (!runIsBound(run.id, binding.event, facts)) {
      paused.push(binding.id);
      continue;
    }
    candidates.push({ run, ...binding });
  }
  const counts = new Map<string, number>();
  for (const candidate of candidates) counts.set(candidate.id, (counts.get(candidate.id) ?? 0) + 1);
  const stopped: string[] = [];
  for (const candidate of candidates) {
    if (counts.get(candidate.id) !== 1) {
      paused.push(candidate.id);
      continue;
    }
    const current = await eligibility(deps, candidate.id);
    if (current.status === "unknown") {
      paused.push(candidate.id);
      continue;
    }
    if (current.status === "eligible" || !current.item) continue;
    const rechecked = await eligibility(deps, candidate.id);
    if (rechecked.status === "unknown") {
      paused.push(candidate.id);
      continue;
    }
    const item = rechecked.item;
    if (rechecked.status === "eligible" || !item) continue;
    const fence = withStopFence(
      deps.stateDirectory,
      candidate.id,
      (markerPath) => {
        persistFence(deps.stateDirectory, { id: candidate.id, title: item.title, run: candidate.run.id });
        return markerPath;
      },
      true,
    );
    const cancelReceipt = `${fence}.cancelled`;
    if (!existsSync(cancelReceipt)) {
      await deps.cancel(candidate.run.id);
      writeFileSync(cancelReceipt, `${candidate.run.id}\n`, { flag: "wx", mode: 0o600 });
    }
    const notified = `${fence}.notified`;
    if (!existsSync(notified)) {
      await deps.notify(candidate.id, current.item.title);
      writeFileSync(notified, "notified\n", { flag: "wx", mode: 0o600 });
    }
    if (!existsSync(`${fence}.reported`)) {
      writeFileSync(`${fence}.reported`, "reported\n", { flag: "wx", mode: 0o600 });
      stopped.push(candidate.id);
    }
  }
  return { stopped, paused };
}
