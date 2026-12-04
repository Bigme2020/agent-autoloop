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
