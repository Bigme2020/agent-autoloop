import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { WorkItem } from "./eligibility.ts";
import { HubError } from "../../../protocol/client.ts";
import {
  beginStopAttempt,
  finishReceiptedStopAttempt,
  finishStopAttempt,
  stopFencePath,
  StopFencePausedError,
  durableMarker,
  withStopFence,
  withStopFenceAsync,
} from "./stop-fence.ts";
import { resumeEventId, resumeSubject, stoppedResume, validChallenge } from "./stopped-resume.ts";
import { lockStopNotification } from "./stop-notification.ts";

type RunEvent = { source: string; type: string };
type CancelCondition = { issued: number; events: number[] };
type ActiveRun = { id: number; state: string; rule: string; events: RunEvent[]; cancelCondition?: unknown };
type Fact = { type?: string; meta?: unknown; changes: { table: string; key: string; row: unknown }[] };
export type StopActiveDependencies = {
  state(): Promise<{ runs: ActiveRun[] }>;
  why(run: number): Promise<Fact[]>;
  detail(id: string): Promise<unknown>;
  cancel(run: number, condition: CancelCondition, attempt: string): Promise<unknown>;
  // This callback sends the notification itself; it must not call stopWorkspace.
  notify(id: string, title: string): void | Promise<void>;
  stateDirectory: string;
  rule: string;
  categoryId: string;
  memberId: string;
};

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
function claimedItem(run: ActiveRun): { event: RunEvent } | null {
  if (
    !Number.isSafeInteger(run.id) ||
    run.id < 1 ||
    run.state !== "claimed" ||
    !Array.isArray(run.events) ||
    run.events.length !== 1
  )
    return null;
  const [event] = run.events;
  if (event.source !== "issue-tracker" || !["issue.ready", "issue.resume"].includes(event.type)) return null;
  return { event };
}
function runEventBinding(
  runId: number,
  event: RunEvent,
  facts: Fact[],
  condition: CancelCondition,
): { id: string; challenge?: string } | null {
  const linked = facts.flatMap((fact) =>
    fact.changes
      .filter((change) => change.table === "run_events")
      .flatMap((change) => {
        const row = object(change.row);
        return row?.run_id === runId && typeof row.event_id === "number" && change.key === `${runId}:${row.event_id}`
          ? [String(row.event_id)]
          : [];
      }),
  );
  const events = facts.flatMap((fact) =>
    fact.changes
      .filter((change) => change.table === "events")
      .flatMap((change) => {
        const row = object(change.row);
        return row &&
          linked.includes(change.key) &&
          change.key === String(row.id) &&
          row.source === event.source &&
          row.type === event.type
          ? [row]
          : [];
      }),
  );
  const hasRun = facts.some((fact) =>
    fact.changes.some((change) => {
      const row = object(change.row);
      return change.table === "runs" && change.key === String(runId) && row?.id === runId;
    }),
  );
  if (!hasRun || linked.length !== 1 || events.length !== 1 || linked[0] !== String(condition.events[0])) return null;
  try {
    const detail = object(JSON.parse(String(events[0].detail)));
    if (!detail || typeof detail.id !== "string" || !detail.id) return null;
    if (event.type === "issue.resume") {
      const { id, challenge } = detail;
      return validChallenge(challenge) &&
        events[0].key === resumeEventId(id, challenge) &&
        events[0].subject === resumeSubject(id)
        ? { id, challenge }
        : null;
    }
    if (
      !Array.isArray(detail.excluded) ||
      !detail.excluded.every((id) => typeof id === "string") ||
      !Array.isArray(detail.unassigned) ||
      !detail.unassigned.every((id) => typeof id === "string")
    )
      return null;
    return { id: detail.id };
  } catch {
    return null;
  }
}
function cancelCondition(value: unknown): CancelCondition | null {
  const condition = object(value);
  if (
    !condition ||
    !Number.isSafeInteger(condition.issued) ||
    Number(condition.issued) < 1 ||
    !Array.isArray(condition.events) ||
    condition.events.length !== 1 ||
    !Number.isSafeInteger(condition.events[0]) ||
    condition.events[0] < 1
  )
    return null;
  return { issued: Number(condition.issued), events: [condition.events[0]] };
}
function isWorkItem(value: unknown): value is WorkItem {
  const row = object(value);
  return (
    !!row &&
    typeof row.id === "string" &&
    typeof row.rootId === "string" &&
    (row.parentId === null || typeof row.parentId === "string") &&
    typeof row.type === "string" &&
    ["ITEM", "WORKGROUP", "TASK"].includes(row.type) &&
    (row.categoryId === null || typeof row.categoryId === "string") &&
    (row.ownerId === null || typeof row.ownerId === "string") &&
    typeof row.status === "string" &&
    ["TODO", "IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(row.status) &&
    (row.deletedAt === null || (typeof row.deletedAt === "number" && Number.isFinite(row.deletedAt))) &&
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
    if (!root || root.type !== "ITEM" || root.parentId !== null || root.rootId !== root.id)
      return { status: "unknown" };
    if (root.deletedAt !== null || root.categoryId !== deps.categoryId) return { status: "ineligible", item: first };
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
function recordCancellation(directory: string, path: string, contents: string) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || readFileSync(path, "utf8") !== contents) throw error;
    }
  } finally {
    unlinkSync(temporary);
  }
  const fdDirectory = openSync(directory, "r");
  try {
    fsyncSync(fdDirectory);
  } finally {
    closeSync(fdDirectory);
  }
}

export async function stopActiveRuns(deps: StopActiveDependencies): Promise<{ stopped: string[]; paused: string[] }> {
  const state = await deps.state();
  if (!state || !Array.isArray(state.runs)) throw new Error("Invalid owner state");
  const candidates: { run: ActiveRun; id: string; condition: CancelCondition; challenge?: string }[] = [];
  const paused: string[] = [];
  for (const run of state.runs) {
    if (run.rule !== deps.rule || run.state !== "claimed") continue;
    const binding = claimedItem(run);
    if (!binding) continue;
    const condition = cancelCondition(run.cancelCondition);
    if (!condition) {
      paused.push(String(run.id));
      continue;
    }
    const facts = await deps.why(run.id);
    const item = runEventBinding(run.id, binding.event, facts, condition);
    if (!item || (item.challenge && stoppedResume(deps.stateDirectory, item.id)?.challenge !== item.challenge)) {
      paused.push(String(run.id));
      continue;
    }
    candidates.push({ run, ...item, condition });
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
    if (candidate.challenge) {
      try {
        const cancelled = await withStopFenceAsync(
          deps.stateDirectory,
          candidate.id,
          async (path) => {
            const binding = stoppedResume(deps.stateDirectory, candidate.id);
            if (!binding || binding.challenge !== candidate.challenge) return false;
            const attempt = randomUUID();
            try {
              await deps.cancel(candidate.run.id, candidate.condition, attempt);
            } catch (error) {
              if (error instanceof HubError && error.status === 409) return false;
              const facts = await deps.why(candidate.run.id);
              if (
                facts.filter((fact) => {
                  const meta = object(fact.meta);
                  const condition = cancelCondition(meta?.condition);
                  return (
                    fact.type === "cancel" &&
                    meta?.run === candidate.run.id &&
                    meta?.attempt === attempt &&
                    condition?.issued === candidate.condition.issued &&
                    condition.events[0] === candidate.condition.events[0]
                  );
                }).length !== 1
              )
                throw error;
            }
            durableMarker(`${path}.resume`, { ...binding, challenge: randomBytes(32).toString("hex") });
            return true;
          },
          true,
        );
        (cancelled ? stopped : paused).push(candidate.id);
      } catch (error) {
        if (!(error instanceof StopFencePausedError)) throw error;
        paused.push(candidate.id);
      }
      continue;
    }
    let reservation: ReturnType<typeof beginStopAttempt>;
    try {
      reservation = beginStopAttempt(deps.stateDirectory, {
        id: candidate.id,
        title: item.title,
        run: candidate.run.id,
        condition: candidate.condition,
      });
    } catch (error) {
      if (!(error instanceof StopFencePausedError)) throw error;
      paused.push(candidate.id);
      continue;
    }
    if (!reservation) {
      paused.push(candidate.id);
      continue;
    }
    const fence = reservation.path;
    const cancelReceipt = `${fence}.cancelled`;
    const { attempt: reservationAttempt } = reservation;
    if (reservationAttempt) {
      const { attempt } = JSON.parse(reservationAttempt.contents);
      try {
        await deps.cancel(candidate.run.id, candidate.condition, attempt);
      } catch (error) {
        if (error instanceof HubError && error.status === 409) {
          finishStopAttempt(deps.stateDirectory, candidate.id, reservationAttempt, false);
          paused.push(candidate.id);
          continue;
        }
        throw error;
      }
      recordCancellation(deps.stateDirectory, cancelReceipt, `${candidate.run.id}\n${attempt}\n`);
    }
    const finalize = () => {
      if (reservationAttempt) finishStopAttempt(deps.stateDirectory, candidate.id, reservationAttempt, true);
    };
    let unlock: (() => void) | null;
    try {
      unlock = lockStopNotification(deps.stateDirectory, candidate.id);
    } catch (error) {
      finalize();
      throw error;
    }
    if (!unlock) {
      finalize();
      paused.push(candidate.id);
      continue;
    }
    try {
      if (!existsSync(fence)) continue;
      const binding = object(JSON.parse(readFileSync(fence, "utf8")));
      if (binding?.id !== candidate.id || binding.run !== candidate.run.id) continue;
      const notified = `${fence}.notified`;
      if (!existsSync(notified)) {
        await deps.notify(candidate.id, current.item.title);
        writeFileSync(notified, "notified\n", { flag: "wx", mode: 0o600 });
      }
      if (!existsSync(`${fence}.reported`)) {
        writeFileSync(`${fence}.reported`, "reported\n", { flag: "wx", mode: 0o600 });
        stopped.push(candidate.id);
      }
    } finally {
      unlock();
      finalize();
    }
  }
  // A known failed send remains retryable even after the hub stops listing the run.
  // A crash after an external send but before .notified is written can still duplicate it.
  if (existsSync(deps.stateDirectory)) {
    for (const name of readdirSync(deps.stateDirectory)) {
      if (!/^[a-f0-9]{64}\.stopped\.json$/.test(name)) continue;
      const fence = join(deps.stateDirectory, name);
      let marker: Record<string, unknown> | null;
      let contents: string;
      try {
        contents = readFileSync(fence, "utf8");
        marker = object(JSON.parse(contents));
      } catch {
        continue;
      }
      if (
        !marker ||
        typeof marker.id !== "string" ||
        !marker.id ||
        typeof marker.title !== "string" ||
        typeof marker.run !== "number" ||
        !Number.isSafeInteger(marker.run) ||
        marker.run < 1 ||
        stopFencePath(deps.stateDirectory, marker.id) !== fence ||
        state.runs.some((run) => run.id === marker.run && run.state === "claimed")
      )
        continue;
      const { id, run, attempt } = marker;
      const receiptPath = `${fence}.cancelled`;
      if (!existsSync(receiptPath)) {
        const condition = cancelCondition(marker.condition);
        if (typeof attempt !== "string" || !condition) continue;
        try {
          const facts = await deps.why(run);
          const matching = facts.filter((fact) => {
            const meta = object(fact.meta);
            const recorded = cancelCondition(meta?.condition);
            return (
              fact.type === "cancel" &&
              meta?.run === run &&
              meta.attempt === attempt &&
              recorded?.issued === condition.issued &&
              recorded.events[0] === condition.events[0]
            );
          });
          if (matching.length !== 1) {
            paused.push(id);
            continue;
          }
          const persisted = withStopFence(
            deps.stateDirectory,
            id,
            (path) => {
              if (!existsSync(path) || readFileSync(path, "utf8") !== contents) return false;
              recordCancellation(deps.stateDirectory, receiptPath, `${run}\n${attempt}\n`);
              return true;
            },
            true,
          );
          if (!persisted) continue;
        } catch {
          paused.push(id);
          continue;
        }
      }
      const receipt = readFileSync(receiptPath, "utf8");
      const matchingReceipt =
        receipt === `${marker?.run}\n` ||
        (typeof marker?.attempt === "string" && receipt === `${marker.run}\n${marker.attempt}\n`) ||
        (!marker?.attempt && new RegExp(`^${marker?.run}\\n[0-9a-f-]{36}\\n$`).test(receipt));
      if (!matchingReceipt || (attempt && receipt !== `${run}\n${attempt}\n`)) continue;
      if (
        typeof marker.attempt === "string" &&
        !finishReceiptedStopAttempt(deps.stateDirectory, marker.id, contents, receipt)
      )
        continue;
      if (existsSync(`${fence}.reported`)) continue;
      const unlock = lockStopNotification(deps.stateDirectory, marker.id);
      if (!unlock) {
        paused.push(marker.id);
        continue;
      }
      try {
        if (!existsSync(fence)) continue;
        const current = object(JSON.parse(readFileSync(fence, "utf8")));
        if (
          current?.run !== marker.run ||
          current.id !== marker.id ||
          !existsSync(receiptPath) ||
          readFileSync(receiptPath, "utf8") !== receipt
        )
          continue;
        if (!existsSync(`${fence}.notified`)) {
          await deps.notify(marker.id, marker.title);
          writeFileSync(`${fence}.notified`, "notified\n", { flag: "wx", mode: 0o600 });
        }
        if (!existsSync(`${fence}.reported`)) {
          writeFileSync(`${fence}.reported`, "reported\n", { flag: "wx", mode: 0o600 });
          stopped.push(marker.id);
        }
      } finally {
        unlock();
      }
    }
  }
  return { stopped, paused };
}
