// A receipt must release the worker before Pi exits, and a later round must reach only that same session.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runInTerminal, TerminalInterruption } from "../examples/recipes/issue-tracker/run-in-terminal.ts";

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "native-pi-"));
  const command = join(cwd, "cmux");
  const launcher = join(cwd, "launcher");
  const pi = join(cwd, "pi.mjs");
  writeFileSync(
    command,
    `#!${process.execPath}\nconst args=process.argv; require('node:fs').appendFileSync('${cwd}/calls','launch\\n'); require('node:child_process').spawn('/bin/sh',['-c',args[args.indexOf('--command')+1].split('; exec')[0]],{stdio:'ignore',detached:true}).unref();`,
    { mode: 0o700 },
  );
  writeFileSync(launcher, '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o700 });
  return { cwd, pi, launcher, command };
}

test("a failed cmux launch releases its slot and a disappearing terminal cannot strand its successor", async () => {
  const { cwd, pi, launcher, command } = fixture();
  const run = (round: string) =>
    runInTerminal({
      command,
      launcher,
      path: join(cwd, round),
      cwd,
      args: ["alignment", process.execPath, pi, "prompt"],
      material: "{}",
      identity: { itemId: "item", session: "session", stage: "alignment", round },
      entry: { window: "w", workspace: "ws", surface: "s" },
    });
  try {
    writeFileSync(command, "#!/bin/sh\nexit 1\n");
    await assert.rejects(run("rejected"), /Cannot launch/);
    writeFileSync(
      command,
      `#!${process.execPath}\nconst fs=require('node:fs'); fs.writeFileSync('${cwd}/one.native','123');fs.writeFileSync('${cwd}/one.result', JSON.stringify({status:0, transcript:JSON.stringify({kind:'completed',text:'ok'})}));`,
    );
    assert.equal(await run("one"), "ok");
    const pending = run("two");
    writeFileSync(join(cwd, "one.closed"), "");
    await assert.rejects(pending, TerminalInterruption);
    assert.equal(existsSync(join(cwd, "two.materials")), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a crashed native session cannot be silently recreated on cold resume", async () => {
  const { cwd, pi, launcher, command } = fixture();
  writeFileSync(
    pi,
    `import {writeSync,appendFileSync} from 'node:fs';appendFileSync('runs','run');writeSync(4,JSON.stringify({kind:'native'})+'\\n');process.exit(1);`,
  );
  const run = (round: string) =>
    runInTerminal({
      command,
      launcher,
      path: join(cwd, round),
      cwd,
      args: ["development", process.execPath, pi, "--session-dir", cwd, "--session-id", "session", "prompt"],
      material: "{}",
      identity: { itemId: "item", session: "session", stage: "development", round },
      entry: { window: "w", workspace: "ws", surface: "s" },
      resume: round !== "first",
    });
  try {
    await assert.rejects(run("first"), TerminalInterruption);
    await assert.rejects(run("second"), /原会话/);
    assert.equal(readFileSync(join(cwd, "runs"), "utf8"), "run");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("native Pi settles while alive, ignores a late reply and accepts the next round without respawning", async () => {
  const { cwd, pi, launcher, command } = fixture();
  writeFileSync(
    pi,
    `import {Socket} from 'node:net'; import {createInterface} from 'node:readline'; import {writeFileSync,readFileSync} from 'node:fs';
  const channel = new Socket({fd:4,readable:true,writable:true});
  const send = data => channel.write(JSON.stringify(data)+'\\n');
  writeFileSync('pid',String(process.pid)); send({kind:'native'}); send({kind:'started'}); send({kind:'completed',text:readFileSync(3,'utf8')});
  setTimeout(()=>process.exit(1),3000);
  for await(const line of createInterface({input:channel})) { const data=JSON.parse(line); if(data.kind==='round') {send({kind:'completed',text:'late'});send({kind:'started',round:data.round});send({kind:'completed',round:data.round,text:data.prompt+data.material});} }`,
  );
  const run = (round: string) =>
    runInTerminal({
      command,
      launcher,
      path: join(cwd, round),
      cwd,
      args: ["alignment", process.execPath, pi, "prompt"],
      material: round,
      identity: { itemId: "item", session: "session", stage: "alignment", round },
      entry: { window: "w", workspace: "ws", surface: "s" },
    });
  try {
    assert.equal(await run("one"), "one");
    const pid = Number(readFileSync(join(cwd, "pid"), "utf8"));
    process.kill(pid, 0);
    assert.equal(await run("two"), "prompttwo");
    assert.equal(await run("two"), "prompttwo");
    assert.equal(readFileSync(join(cwd, "calls"), "utf8"), "launch\n");
  } finally {
    writeFileSync(join(cwd, "two.stop"), String(Date.now()));
    for (let i = 0; i < 80 && !existsSync(join(cwd, "two.closed")); i++) await delay(50);
    rmSync(cwd, { recursive: true, force: true });
  }
});
