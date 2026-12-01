import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { hubClient } from "../../../protocol/client.ts";

type Event = { id: string; type: string; subject: string; summary: string; detail: string };
type State = {
  baseline: string[];
  pending: string[];
  accepted: string[];
  ancestry: Record<string, string[]>;
  events: Event[];
  unrouted?: string[];
};
export async function publishPending(url: string, key: string, path: string): Promise<void> {
  const state: State = JSON.parse(readFileSync(path, "utf8"));
  const client = hubClient(url, key);
  for (const event of [...state.events]) {
    if (state.unrouted?.includes(event.id)) throw new Error("Issue event has no matching rule");
    const response = await client.event(event);
    if (typeof response?.duplicate !== "boolean" || !Array.isArray(response.routed))
      throw new Error("Invalid hub event response");
    if (!response.duplicate && response.routed.length === 0) {
      state.unrouted = [...(state.unrouted ?? []), event.id];
      writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
      throw new Error("Issue event has no matching rule");
    }
    const data: unknown = JSON.parse(event.detail);
    if (!data || typeof data !== "object" || !("id" in data) || typeof data.id !== "string")
      throw new Error("Invalid pending event");
    if (!state.accepted.includes(data.id)) state.accepted.push(data.id);
    state.events = state.events.filter((item) => item.id !== event.id);
    writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }
}
