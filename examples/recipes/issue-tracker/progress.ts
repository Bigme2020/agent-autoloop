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

type Request = { id: string; key: string; content: string };
export function publishProgress(
  stateDir: string,
  id: string,
  milestone: "agreement" | "commit" | `realignment:${string}`,
  content: string,
  publish: (request: Request) => void,
): void {
  const digest = createHash("sha256")
    .update(JSON.stringify([id, milestone]))
    .digest("hex");
  const directory = join(stateDir, "progress");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `${digest}.json`);
  const expected = { id, key: `issue-progress-${digest}`, content };
  let state: { request: Request; acknowledged: boolean };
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
    state = { request: expected, acknowledged: false };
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
  previousText: string,
  confirmedText: string,
  publish: (request: Request) => void,
): void {
  const previous = confirmedSections(previousText);
  const confirmed = confirmedSections(confirmedText);
  const changes = ["范围", "验收项", "待验项"].flatMap((label) => {
    const before = previous.get(label) ?? "未列明";
    const after = confirmed.get(label) ?? "未列明";
    return before === after ? [] : [`${label}变化：${before} → ${after}`];
  });
  if (!changes.length) return;
  const revision = createHash("sha256")
    .update(JSON.stringify([previousText, confirmedText]))
    .digest("hex");
  publishProgress(stateDir, id, `realignment:${revision}`, `需求已更新\n${changes.join("\n")}`, publish);
}
