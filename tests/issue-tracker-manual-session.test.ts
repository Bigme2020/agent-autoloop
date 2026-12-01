// Failure modes: manual resume races an automatic round or loads broader ambient Pi resources.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lockWorkspace } from "../examples/recipes/issue-tracker/workspace-lock.ts";

test("manual resume uses the same lock and trusted Pi resources", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-manual-"));
  try {
    const pi = join(dir, "pi"),
      log = join(dir, "pi.json"),
      config = join(dir, "config.json");
    writeFileSync(
      pi,
      `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.FAKE_LOG, JSON.stringify({argv:process.argv, mode:process.env.PI_MCP_CONFIG_MODE, cwd:process.cwd()}));`,
      { mode: 0o700 },
    );
    writeFileSync(
      config,
      JSON.stringify({
        alignmentSkill: "/trusted/skill",
        alignmentTools: "read,bash,mcp",
        mcpConfig: "/trusted/mcp.json",
      }),
    );
    const args = [
      join(import.meta.dirname, "../examples/recipes/issue-tracker/open-session.ts"),
      config,
      "/trusted/adapter",
      dir,
      "ABC-1",
      "session-1",
      dir,
    ];
    const opts = { cwd: dir, encoding: "utf8" as const, env: { ...process.env, ISSUE_TRACKER_PI: pi, FAKE_LOG: log } };
    const unlock = lockWorkspace(dir, "alignment:ABC-1");
    assert.notEqual(spawnSync(process.execPath, args, opts).status, 0);
    unlock();
    assert.equal(spawnSync(process.execPath, args, opts).status, 0);
    const recorded = JSON.parse(readFileSync(log, "utf8"));
    assert.ok(recorded.argv.includes("--no-extensions"));
    assert.equal(recorded.argv[recorded.argv.indexOf("--tools") + 1], "read,bash,mcp");
    assert.equal(recorded.argv[recorded.argv.indexOf("--mcp-config") + 1], "/trusted/mcp.json");
    assert.equal(recorded.mode, "exclusive");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
