// Failure mode: interrupting Pi loses the transition or settles the round.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("alignment lifecycle reports start, interruption, resume and pause", () => {
  const extension = new URL("../examples/recipes/issue-tracker/alignment-lifecycle.ts", import.meta.url).href;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import install from ${JSON.stringify(extension)};
    const handlers = new Map();
    let pause;
    let exits = 0;
    install({on:(name, fn)=>handlers.set(name, fn), registerCommand:(name, command)=>{ if(name === 'pause') pause=command.handler; }});
    const ctx = { shutdown(){ exits++; }, abort(){}, sessionManager:{getEntries:()=>[]} };
    handlers.get('agent_start')({}, ctx);
    handlers.get('agent_settled')({aborted:true}, ctx);
    handlers.get('agent_start')({}, ctx);
    pause('', ctx);
    if (exits !== 1) process.exitCode = 2;
  `,
    ],
    { stdio: ["ignore", "pipe", "pipe", "ignore", "pipe"], encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.ok(child.output[4]);
  assert.deepEqual(
    child.output[4]
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).kind),
    ["started", "interrupted", "resumed", "paused"],
  );
});
