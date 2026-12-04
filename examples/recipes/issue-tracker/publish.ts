import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hubClient } from "../../../protocol/client.ts";

type Event = { id: string; type: string; subject: string; summary: string; detail: string };
type State = {
  baseline: string[];
  pending: string[];
  accepted: string[];
  ancestry: Record<string, string[]>;
  reservations?: Record<string, string[]>;
  events: Event[];
  unrouted?: string[];
  quarantined?: string[];
  attempted?: string[];
  attempts?: Record<string, number>;
};
export async function publishPending(url: string, key: string, path: string): Promise<boolean> {
  const state: State = JSON.parse(readFileSync(path, "utf8"));
  if (state.accepted.some((id) => !Object.hasOwn(state.reservations ?? {}, id))) return false;
  const client = hubClient(url, key);
  let unrouted = false;
  for (const event of [...state.events]) {
    if (state.quarantined?.includes(event.id)) continue;
    if (state.unrouted?.includes(event.id)) {
      unrouted = true;
      continue;
    }
    if (!state.attempted?.includes(event.id)) {
      state.attempted = [...(state.attempted ?? []), event.id];
      state.attempts = { ...state.attempts, [event.id]: (state.attempts?.[event.id] ?? 0) + 1 };
      const file = openSync(`${path}.tmp`, "w", 0o600);
      try {
        writeFileSync(file, JSON.stringify(state));
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      renameSync(`${path}.tmp`, path);
    }
    const durable = openSync(path, "r");
    try {
      fsyncSync(durable);
    } finally {
      closeSync(durable);
    }
    const directory = openSync(dirname(path), "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
    const response = await client.event(event);
    if (typeof response?.duplicate !== "boolean" || !Array.isArray(response.routed))
      throw new Error("Invalid hub event response");
    if (response.routed.length === 0) {
      state.unrouted = [...(state.unrouted ?? []), event.id];
      writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
      unrouted = true;
      continue;
    }
    const data: unknown = JSON.parse(event.detail);
    if (!data || typeof data !== "object" || !("id" in data) || typeof data.id !== "string")
      throw new Error("Invalid pending event");
    if (!state.accepted.includes(data.id)) state.accepted.push(data.id);
    state.events = state.events.filter((item) => item.id !== event.id);
    state.attempted = state.attempted?.filter((id) => id !== event.id);
    writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }
  return unrouted;
}
