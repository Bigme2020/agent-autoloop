// Failure modes: manual resume races an automatic round or loads broader ambient Pi resources.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
      config = join(dir, "config.json"),
      launcher = join(dir, "launcher"),
      launchLog = join(dir, "launch.json");
    writeFileSync(
      pi,
      `#!${process.execPath}\nconst fs=require('node:fs'); if(process.argv.includes('rpc')) {if(process.env.FAKE_VERIFY_FAIL) process.exit(1); fs.writeFileSync(process.env.ISSUE_TRACKER_RECEIVER_OUTPUT,JSON.stringify({item:{id:'ABC-1'},path:process.cwd(),materials:{fresh:true}}));} else fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({argv:process.argv, mode:process.env.PI_MCP_CONFIG_MODE, cwd:process.cwd()}));`,
      { mode: 0o700 },
    );
    writeFileSync(
      config,
      JSON.stringify({
        repo: dir,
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
    const materials = join(dir, `${createHash("sha256").update("ABC-1").digest("hex")}.materials.json`);
    writeFileSync(materials, JSON.stringify({ events: [], answers: [] }));
    assert.notEqual(
      spawnSync(process.execPath, args, { ...opts, env: { ...opts.env, FAKE_VERIFY_FAIL: "1" } }).status,
      0,
    );
    const missing = spawnSync(process.execPath, args, opts);
    assert.notEqual(missing.status, 0, "manual alignment must not start without the trusted launcher");
    writeFileSync(
      launcher,
      `#!${process.execPath}\nconst fs=require('node:fs'), cp=require('node:child_process'); fs.writeFileSync(${JSON.stringify(launchLog)}, JSON.stringify({args:process.argv,secret:process.env.ISSUE_TRACKER_RECEIVER_CONFIG})); const r=cp.spawnSync(process.argv[3], process.argv.slice(4), {stdio:'inherit',env:{...process.env,FAKE_LOG:${JSON.stringify(log)}}}); process.exit(r.status ?? 1);`,
      { mode: 0o700 },
    );
    writeFileSync(
      config,
      JSON.stringify({
        repo: dir,
        alignmentSkill: "/trusted/skill",
        alignmentTools: "read,bash,mcp",
        mcpConfig: "/trusted/mcp.json",
        alignmentMcpConfig: "/trusted/narrow.json",
        developmentLauncher: launcher,
        alignmentSessionDir: dir,
      }),
    );
    assert.equal(spawnSync(process.execPath, args, opts).status, 0);
    const launch = JSON.parse(readFileSync(launchLog, "utf8"));
    assert.equal(launch.args[2], "alignment");
    assert.equal(launch.secret, undefined);
    assert.equal(JSON.parse(readFileSync(materials, "utf8")).tracker.fresh, true);
    const recorded = JSON.parse(readFileSync(log, "utf8"));
    assert.ok(recorded.argv.includes("--no-approve"));
    assert.ok(recorded.argv.includes("--system-prompt"));
    assert.ok(recorded.argv.includes("--append-system-prompt"));
    assert.equal(recorded.argv[recorded.argv.indexOf("--tools") + 1], "read,bash,mcp");
    assert.equal(recorded.argv[recorded.argv.indexOf("--mcp-config") + 1], "/trusted/narrow.json");
    assert.equal(recorded.mode, "exclusive");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
