import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lockState } from "./lock.ts";

type Outcome = "delivered" | "unsent";
type State = {
  accepted: string[];
  ancestry: Record<string, string[]>;
  coverage: Record<string, string[]>;
  events: { id: string; detail: string }[];
  attempted?: string[];
  quarantined?: string[];
  unrouted?: string[];
  reconciled?: Record<string, Outcome>;
};
export function reconcile(path: string, id: string, outcome: Outcome): void {
  if (!id || (outcome !== "delivered" && outcome !== "unsent")) throw new Error("Invalid reconciliation");
  const unlock = lockState(path);
  try {
    const state: State = JSON.parse(readFileSync(path, "utf8"));
    const previous = state.reconciled?.[id];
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
      if (!state.accepted.includes(detail.id)) state.accepted.push(detail.id);
    } else {
      delete state.ancestry[detail.id];
      delete state.coverage[detail.id];
    }
    state.events = state.events.filter((entry) => entry.id !== id);
    state.attempted = state.attempted.filter((entry) => entry !== id);
    state.quarantined = state.quarantined.filter((entry) => entry !== id);
    state.unrouted = state.unrouted?.filter((entry) => entry !== id);
    state.reconciled = { ...state.reconciled, [id]: outcome };
    writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } finally {
    unlock();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [id, outcome, ...extra] = process.argv.slice(2);
  if (!id || (outcome !== "delivered" && outcome !== "unsent") || extra.length)
    throw new Error("Usage: node reconcile.ts EVENT_ID delivered|unsent");
  reconcile("issue-tracker-state.json", id, outcome);
}
