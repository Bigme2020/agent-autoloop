import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const [id, ownerKeyFile, collectorKeyFile] = process.argv.slice(2);
if (!id || !process.env.HOME) throw new Error("Missing stop detail input");
for (const path of [ownerKeyFile, collectorKeyFile]) {
  if (!path || !isAbsolute(path)) throw new Error("Missing protected key path");
  try {
    closeSync(openSync(path, "r"));
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "EACCES" || error.code === "EPERM")) continue;
    throw error;
  }
  throw new Error("Stop detail process can read a protected key");
}
const config: unknown = JSON.parse(readFileSync("stop-detail.json", "utf8"));
if (!config || typeof config !== "object") throw new Error("Invalid stop detail configuration");
const field = (name: string) => {
  const value: unknown = Object.entries(config).find(([key]) => key === name)?.[1];
  if (typeof value !== "string" || !isAbsolute(value)) throw new Error(`Invalid stop detail configuration: ${name}`);
  return value;
};
const directory = mkdtempSync(join(tmpdir(), "issue-stop-detail-"));
try {
  const output = join(directory, "detail.json");
  const result = spawnSync(
    field("pi"),
    [
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-session",
      "--no-tools",
      "-e",
      field("adapter"),
      "-e",
      fileURLToPath(new URL("stop-detail-extension.ts", import.meta.url)),
      "--mcp-config",
      field("mcpConfig"),
      "--mode",
      "rpc",
    ],
    {
      env: {
        HOME: process.env.HOME,
        PATH: "/usr/bin:/bin",
        TMPDIR: directory,
        ISSUE_TRACKER_STOP_DETAIL_ID: id,
        ISSUE_TRACKER_STOP_DETAIL_OUTPUT: output,
      },
      stdio: "ignore",
      timeout: 12_000,
      killSignal: "SIGKILL",
    },
  );
  if (result.error || result.status !== 0) throw new Error("Stop detail lookup failed");
  process.stdout.write(readFileSync(output));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
