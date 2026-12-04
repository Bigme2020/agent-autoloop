import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lockState } from "./lock.ts";

type Outcome = "delivered" | "unsent";
type State = {
  accepted: string[];
  ancestry: Record<string, string[]>;
  coverage: Record<string, string[]>;
  reservations?: Record<string, string[]>;
  events: { id: string; detail: string }[];
  attempted?: string[];
  attempts?: Record<string, number>;
  quarantined?: string[];
  unrouted?: string[];
  reconciled?: Record<string, Outcome>;
};
export function importReservations(path: string, facts: unknown): void {
  const unlock = lockState(path);
  try {
    const state: State = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(facts)) throw new Error("Invalid fact export");
    const keys = new Map(
      state.accepted.map((id) => [createHash("sha256").update(`issue-tracker:${id}`).digest("hex"), id]),
    );
    const found = new Map<string, string[]>();
    const runRules = new Map<string, string>();
    for (const fact of facts) {
      if (
        !fact ||
        typeof fact !== "object" ||
        fact.version !== 1 ||
        !Number.isSafeInteger(fact.seq) ||
        fact.seq < 1 ||
        typeof fact.at !== "number" ||
        !Number.isFinite(fact.at) ||
        typeof fact.type !== "string" ||
        !Array.isArray(fact.changes)
      )
        throw new Error("Invalid fact export");
      for (const change of fact.changes) {
        if (!change || typeof change !== "object" || change.table !== "runs" || typeof change.key !== "string")
          continue;
        if (
          change.row &&
          typeof change.row === "object" &&
          String(change.row.id) === change.key &&
          typeof change.row.rule === "string"
        )
          runRules.set(change.key, change.row.rule);
        else runRules.delete(change.key);
      }
      for (const change of fact.changes) {
        if (
          !change ||
          typeof change !== "object" ||
          change.table !== "events" ||
          !change.row ||
          typeof change.row !== "object"
        )
          continue;
        const row = change.row;
        if (row.source !== "issue-tracker" || typeof row.key !== "string" || !keys.has(row.key)) continue;
        const id = keys.get(row.key)!;
        if (
          !Number.isSafeInteger(row.id) ||
          row.id < 1 ||
          change.key !== String(row.id) ||
          typeof row.routed !== "string" ||
          typeof row.detail !== "string"
        )
          throw new Error("Invalid event evidence");
        let routed: unknown;
        let detail: unknown;
        try {
          routed = JSON.parse(row.routed);
          detail = JSON.parse(row.detail);
        } catch {
          throw new Error("Invalid event evidence");
        }
        if (
          fact.type !== "ingest" ||
          row.type !== "issue.ready" ||
          !Array.isArray(routed) ||
          !routed.length ||
          !routed.every((name) => typeof name === "string" && name.trim()) ||
          new Set(routed).size !== routed.length ||
          !detail ||
          typeof detail !== "object" ||
          !("id" in detail) ||
          detail.id !== id ||
          !("unassigned" in detail) ||
          !Array.isArray(detail.unassigned) ||
          !detail.unassigned.every((child) => typeof child === "string" && child.trim() && child !== id) ||
          new Set(detail.unassigned).size !== detail.unassigned.length
        )
          throw new Error("Invalid event evidence");
        const links = fact.changes.filter(
          (entry: { table?: unknown; row?: { event_id?: unknown } }) =>
            entry &&
            typeof entry === "object" &&
            entry.table === "run_events" &&
            entry.row &&
            typeof entry.row === "object" &&
            entry.row.event_id === row.id,
        ) as { key?: unknown; row: { run_id: number } }[];
        if (
          links.length !== routed.length ||
          links.some(
            (link) =>
              !Number.isSafeInteger(link.row.run_id) ||
              link.row.run_id < 1 ||
              link.key !== `${link.row.run_id}:${row.id}`,
          ) ||
          new Set(links.map((link) => link.row.run_id)).size !== links.length ||
          new Set(links.map((link) => runRules.get(String(link.row.run_id)))).size !== routed.length ||
          links.some((link) => !routed.includes(runRules.get(String(link.row.run_id))))
        )
          throw new Error("Invalid routing evidence");
        const children: string[] = detail.unassigned;
        const previous = found.get(id) ?? state.reservations?.[id];
        if (previous && (previous.length !== children.length || previous.some((child) => !children.includes(child))))
          throw new Error("Conflicting reservation evidence");
        found.set(id, children);
      }
    }
    if (state.accepted.some((id) => !Object.hasOwn(state.reservations ?? {}, id) && !found.has(id)))
      throw new Error("Incomplete reservation evidence");
    state.reservations = Object.assign(Object.create(null), state.reservations);
    for (const [id, children] of found) state.reservations![id] ??= children;
    writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } finally {
    unlock();
  }
}

export function reconcile(path: string, id: string, attempt: number, outcome: Outcome): void {
  if (!id || !Number.isSafeInteger(attempt) || attempt < 1 || (outcome !== "delivered" && outcome !== "unsent"))
    throw new Error("Invalid reconciliation");
  const unlock = lockState(path);
  try {
    const state: State = JSON.parse(readFileSync(path, "utf8"));
    if (state.attempts?.[id] !== attempt) throw new Error("Stale attempt");
    const ledgerKey = `${id}:${attempt}`;
    const previous = state.reconciled?.[ledgerKey];
    const event = state.events.find((entry) => entry.id === id);
    if (previous) {
      if (previous === outcome && !event) return;
      throw new Error("Event already reconciled or changed");
    }
    if (!event || !state.quarantined?.includes(id) || !state.attempted?.includes(id) || state.unrouted?.includes(id))
      throw new Error("Event is not a quarantined attempt");
    const detail: unknown = JSON.parse(event.detail);
    if (!detail || typeof detail !== "object" || !("id" in detail) || typeof detail.id !== "string")
      throw new Error("Invalid pending event");
    if (outcome === "delivered") {
      if (
        "unassigned" in detail &&
        Array.isArray(detail.unassigned) &&
        detail.unassigned.every((id) => typeof id === "string")
      ) {
        state.reservations ??= Object.create(null);
        state.reservations![detail.id] ??= detail.unassigned;
      }
      if (!state.accepted.includes(detail.id)) state.accepted.push(detail.id);
    } else {
      delete state.ancestry[detail.id];
      delete state.coverage[detail.id];
      if (state.reservations) delete state.reservations[detail.id];
    }
    state.events = state.events.filter((entry) => entry.id !== id);
    state.attempted = state.attempted.filter((entry) => entry !== id);
    state.quarantined = state.quarantined.filter((entry) => entry !== id);
    state.unrouted = state.unrouted?.filter((entry) => entry !== id);
    state.reconciled = { ...state.reconciled, [ledgerKey]: outcome };
    writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } finally {
    unlock();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [id, attemptText, outcome, ...extra] = process.argv.slice(2);
  if (id === "import-reservations" && attemptText && !outcome && !extra.length) {
    importReservations("issue-tracker-state.json", JSON.parse(readFileSync(attemptText, "utf8")));
  } else {
    const attempt = Number(attemptText);
    if (
      !id ||
      !/^[1-9]\d*$/.test(attemptText ?? "") ||
      !Number.isSafeInteger(attempt) ||
      (outcome !== "delivered" && outcome !== "unsent") ||
      extra.length
    )
      throw new Error("Usage: node reconcile.ts EVENT_ID ATTEMPT delivered|unsent");
    reconcile("issue-tracker-state.json", id, attempt, outcome);
  }
}
