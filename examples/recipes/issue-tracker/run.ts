import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { publishPending } from "./publish.ts";

const keyFile = process.env.ISSUE_TRACKER_SOURCE_KEY_FILE;
const url = process.env.ISSUE_TRACKER_HUB_URL;
const adapter = process.env.ISSUE_TRACKER_ADAPTER_EXTENSION;
if (!keyFile || !url || !adapter) throw new Error("Missing trusted issue tracker source configuration");
const key = readFileSync(keyFile, "utf8").trim();
if (!key) throw new Error("Missing issue tracker source key");
const environment = { ...process.env };
delete environment.ISSUE_TRACKER_SOURCE_KEY_FILE;
const run = spawnSync(
  process.env.ISSUE_TRACKER_PI ?? "pi",
  [
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-session",
    "--no-tools",
    "-e",
    adapter,
    "-e",
    fileURLToPath(new URL("extension.ts", import.meta.url)),
    "--mode",
    "rpc",
  ],
  { encoding: "utf8", env: environment, timeout: 300_000, maxBuffer: 1024 * 1024 },
);
if (run.error || run.status !== 0) throw new Error("Issue tracker collection failed");
if (existsSync("issue-tracker-state.json")) await publishPending(url, key, "issue-tracker-state.json");
process.stdout.write(run.stdout);
