// Failure mode: a restricted terminal acknowledges stop while its non-cooperative tool is alive.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const launcher = process.env.ISSUE_TRACKER_TEST_LAUNCHER;
test(
  "installed launcher recovers after the restricted supervisor is killed",
  { skip: !launcher, timeout: 8000 },
  async () => {
    if (!launcher) return;
    const dir = mkdtempSync("/private/tmp/alignment-stop-");
    const launch = join(dir, "launch");
    const input = join(dir, "input");
    const external = join(dir, "external");
    const tool = 'process.on("SIGTERM",()=>{}); console.log(process.pid); setInterval(()=>{},1000)';
    const fixture = `if(process.getuid()!==561) process.exit(4); console.log("supervisor:"+process.ppid); const {spawn}=require('node:child_process'); spawn(process.execPath,['-e',${JSON.stringify(tool)}],{stdio:'inherit',detached:true}).unref(); const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)','AGENT_AUTOLOOP_ALIGNMENT_RUN='+process.env.AGENT_AUTOLOOP_ALIGNMENT_RUN],{stdio:'ignore',detached:true,env:{}}); unrelated.unref(); console.log('unrelated:'+unrelated.pid); console.log(process.pid); setInterval(()=>{},1000)`;
    writeFileSync(input, "fixture");
    writeFileSync(
      launch,
      JSON.stringify({
        launcher,
        external,
        material: input,
        cwd: "/private/tmp",
        args: ["alignment", process.execPath, "-e", fixture],
      }),
    );
    const runner = spawn(process.execPath, [
      new URL("../examples/recipes/issue-tracker/alignment-terminal.ts", import.meta.url).pathname,
      launch,
    ]);
    let output = "";
    runner.stdout.on("data", (chunk) => {
      output += chunk;
    });
    const pids = () =>
      output
        .split("\n")
        .filter((line) => /^\d+$/.test(line))
        .map(Number);
    try {
      for (let i = 0; i < 100 && pids().length < 2; i++) await delay(25);
      assert.equal(pids().length, 2);
      const unrelated = Number(/unrelated:(\d+)/.exec(output)?.[1]);
      assert.ok(unrelated > 1);
      const supervisor = Number(/supervisor:(\d+)/.exec(output)?.[1]);
      assert.ok(supervisor > 1);
      assert.equal(spawnSync(launcher, ["alignment", "/bin/kill", "-KILL", String(supervisor)]).status, 0);
      for (let i = 0; i < 100 && !existsSync(`${external}.done`); i++) await delay(25);
      assert.ok(existsSync(`${external}.done`));
      assert.equal(JSON.parse(readFileSync(`${launch}.result`, "utf8")).status, null);
      const decoy = spawnSync("/bin/ps", ["-p", String(unrelated), "-o", "stat="], { encoding: "utf8" });
      assert.equal(decoy.status, 0);
      assert.match(decoy.stdout.trim(), /^[^Z]/);
      for (const pid of pids()) {
        const result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
        assert.ifError(result.error);
        assert.equal(result.stderr, "");
        assert.ok(result.status === 1 || (result.status === 0 && result.stdout.trim().startsWith("Z")));
      }
    } finally {
      const unrelated = Number(/unrelated:(\d+)/.exec(output)?.[1]);
      const cleanup = unrelated > 1 ? [...pids(), unrelated] : pids();
      for (const pid of cleanup.reverse()) spawnSync(launcher, ["alignment", "/bin/kill", "-KILL", String(pid)]);
      runner.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
