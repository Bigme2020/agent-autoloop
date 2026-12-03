import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Event = { id: string; source: string; type: string; detail: string };
type Context = { events: Event[]; answers: { about?: unknown }[] };
const prefix = "issue-tracker-dispatch:";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function resumeDispatch<T extends Context>(
  context: T,
  directory: string,
): { context: T; reference: string; references: string[] } {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const events = context.events.filter((event) => event.source === "issue-tracker" && event.type === "issue.ready");
  if (events.length > 1) throw new Error("Multiple tracker dispatches");
  if (events.length === 1) {
    const text = JSON.stringify(events[0]);
    const key = digest(text);
    const path = join(directory, `${key}.json`);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
    const reference = prefix + key;
    return { context, reference, references: [reference] };
  }
  const references = context.answers
    .map((answer) => (typeof answer.about === "string" ? answer.about.split("\n", 1)[0] : ""))
    .filter((value) => /^issue-tracker-dispatch:[a-f0-9]{64}$/.test(value));
  const ordered = [...new Set(references)].sort();
  const [reference] = ordered;
  if (!reference) throw new Error("Missing dispatch reference");
  const [event, ...others] = ordered.map((saved) => readDispatch(directory, saved));
  if (others.some((other) => other.detail !== event.detail)) throw new Error("Conflicting tracker dispatches");
  return { context: { ...context, events: [...context.events, event] }, reference, references: ordered };
}

function readDispatch(directory: string, reference: string): Event {
  const key = reference.slice(prefix.length);
  const text = readFileSync(join(directory, `${key}.json`), "utf8");
  if (digest(text) !== key) throw new Error("Invalid saved dispatch");
  const event: unknown = JSON.parse(text);
  if (
    !event ||
    typeof event !== "object" ||
    !("source" in event) ||
    event.source !== "issue-tracker" ||
    !("type" in event) ||
    event.type !== "issue.ready" ||
    !("id" in event) ||
    typeof event.id !== "string" ||
    !("detail" in event) ||
    typeof event.detail !== "string"
  )
    throw new Error("Invalid saved dispatch");
  return { ...event, source: event.source, type: event.type, id: event.id, detail: event.detail };
}
