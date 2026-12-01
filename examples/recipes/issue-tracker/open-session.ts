import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { lockWorkspace } from "./workspace-lock.ts";

const [configPath, adapter, stateDir, itemId, session, sessions] = process.argv.slice(2);
if (!configPath || !adapter || !stateDir || !itemId || !session || !sessions)
  throw new Error("Missing session details");
const config = JSON.parse(readFileSync(configPath, "utf8"));
if (
  typeof config.alignmentSkill !== "string" ||
  typeof config.alignmentTools !== "string" ||
  typeof config.mcpConfig !== "string"
)
  throw new Error("Invalid receiver configuration");
const unlock = lockWorkspace(stateDir, `alignment:${itemId}`);
try {
  const env: NodeJS.ProcessEnv = { ...process.env, PI_MCP_CONFIG_MODE: "exclusive" };
  delete env.ISSUE_TRACKER_SOURCE_KEY_FILE;
  const run = spawnSync(
    process.env.ISSUE_TRACKER_PI ?? "pi",
    [
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "-e",
      adapter,
      "--mcp-config",
      config.mcpConfig,
      "--skill",
      config.alignmentSkill,
      "--tools",
      config.alignmentTools,
      "--session-dir",
      sessions,
      "--session-id",
      session,
    ],
    { env, stdio: "inherit" },
  );
  if (run.error || run.status !== 0) process.exitCode = run.status ?? 1;
} finally {
  unlock();
}
