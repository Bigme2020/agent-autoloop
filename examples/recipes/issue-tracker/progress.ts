import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

type Request = { id: string; key: string; content: string };
export function publishProgress(
  stateDir: string,
  id: string,
  milestone: "agreement" | "commit" | `commit:${string}` | `realignment:${string}`,
  content: string,
  publish: (request: Request) => void,
  checkpointKind?: "realignment",
): void {
  const digest = createHash("sha256")
    .update(JSON.stringify([id, milestone]))
    .digest("hex");
  const directory = join(stateDir, "progress");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `${digest}.json`);
  const expected = { id, key: `issue-progress-${digest}`, content };
  let state: { request: Request; acknowledged: boolean; checkpointKind?: "realignment" };
  if (existsSync(path)) {
    state = JSON.parse(readFileSync(path, "utf8"));
    if (
      state.request.id !== id ||
      state.request.key !== expected.key ||
      typeof state.request.content !== "string" ||
      typeof state.acknowledged !== "boolean"
    )
      throw new Error("Invalid progress checkpoint");
  } else {
    state = { request: expected, acknowledged: false, ...(checkpointKind ? { checkpointKind } : {}) };
    save();
  }
  if (state.acknowledged) return;
  publish(state.request);
  state.acknowledged = true;
  save();

  function save() {
    const temporary = `${path}.${process.pid}.tmp`;
    const file = openSync(temporary, "w", 0o600);
    try {
      writeFileSync(file, JSON.stringify(state));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, path);
    const dir = openSync(directory, "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  }
}

function confirmedSections(text: string): Map<string, string> {
  const sections = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^(范围|验收项|待验项)[：:]\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    sections.set(match[1], match[2].replace(/\s+/g, " ").trim());
  }
  return sections;
}

export function publishRealignmentProgress(
  stateDir: string,
  id: string,
  occurrenceId: string,
  previousText: string,
  confirmedText: string,
  previousDesign: { reference: string; revision: string } | undefined,
  confirmedDesign: { reference: string; revision: string } | undefined,
  publish: (request: Request) => void,
): void {
  const previous = confirmedSections(previousText);
  const confirmed = confirmedSections(confirmedText);
  const changes = ["范围", "验收项", "待验项"].flatMap((label) => {
    const before = previous.get(label) ?? "未列明";
    const after = confirmed.get(label) ?? "未列明";
    return before === after ? [] : [`${label}变化：${before} → ${after}`];
  });
  const designChanged = JSON.stringify(previousDesign ?? null) !== JSON.stringify(confirmedDesign ?? null);
  if (designChanged) {
    if (previousDesign?.reference !== confirmedDesign?.reference) changes.push("已确认的设计资料引用发生变化");
    if (previousDesign?.revision !== confirmedDesign?.revision)
      changes.push(`已确认的设计版本变化：${previousDesign?.revision ?? "无"} → ${confirmedDesign?.revision ?? "无"}`);
  }
  if (!changes.length) return;
  if (!occurrenceId) throw new Error("Missing confirmation occurrence");
  const occurrence = createHash("sha256").update(occurrenceId).digest("hex");
  publishProgress(
    stateDir,
    id,
    `realignment:${occurrence}`,
    `需求已更新\n${changes.join("\n")}`,
    publish,
    "realignment",
  );
}

export function retryPendingRealignmentProgress(
  stateDir: string,
  id: string,
  occurrenceId: string,
  publish: (request: Request) => void,
): void {
  const occurrence = createHash("sha256").update(occurrenceId).digest("hex");
  const expectedKey = `issue-progress-${createHash("sha256")
    .update(JSON.stringify([id, `realignment:${occurrence}`]))
    .digest("hex")}`;
  const directory = join(stateDir, "progress");
  if (!existsSync(directory)) return;
  for (const name of readdirSync(directory)) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const path = join(directory, name);
    const state = JSON.parse(readFileSync(path, "utf8"));
    if (
      state.checkpointKind !== "realignment" ||
      state.acknowledged !== false ||
      state.request?.id !== id ||
      state.request.key !== expectedKey ||
      typeof state.request.content !== "string" ||
      !state.request.content.startsWith("需求已更新\n")
    )
      continue;
    publish(state.request);
    state.acknowledged = true;
    const temporary = `${path}.${process.pid}.tmp`;
    const file = openSync(temporary, "w", 0o600);
    try {
      writeFileSync(file, JSON.stringify(state));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, path);
    const dir = openSync(directory, "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  }
}
