// Failure modes: an unanswered project choice changes Git, or a resumed Pi writes outside its task worktree.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { setup } from "./helpers.ts";
import { hubClient } from "../protocol/client.ts";

const home = setup("feishu-project-flow");
const dev = join(home, "dev");
const tasks = join(home, "tasks");
mkdirSync(tasks);
for (const name of ["first", "second"]) {
  const repo = join(dev, name);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  writeFileSync(join(repo, "file"), name);
  symlinkSync(join(home, "outside-link-target"), join(repo, "escape"));
  git("add", "file", "escape");
  git("commit", "-qm", "initial");
}
const policy = join(home, "policy.json");
writeFileSync(policy, JSON.stringify({ root: dev, projects: ["first", "second"], launcher: "macos-sandbox-exec" }));
const cmux = join(home, "cmux");
const pi = join(home, "pi");
const cmuxState = join(home, "cmux-state.json");
writeFileSync(
  cmux,
  `#!${process.execPath}
const fs=require('node:fs'),cp=require('node:child_process');
const a=process.argv.slice(2),v=(x)=>a[a.indexOf(x)+1],file=${JSON.stringify(cmuxState)};
const s=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[];
let o={};
if(a.includes('list-windows'))o=[{id:'w',key:true}];
else if(a.includes('list-workspaces'))o={workspaces:s};
else if(a.includes('workspace-group'))o={group:{id:'g'}};
else if(a.includes('new-workspace')){o={workspace_id:'ws'};s.push({id:'ws',description:v('--description')});fs.writeFileSync(file,JSON.stringify(s));start(v('--command'),v('--cwd'));}
else if(a.includes('list-panes'))o={panes:[{id:'p'}]};
else if(a.includes('list-pane-surfaces'))o={surfaces:[{id:'surface'}]};
else if(a.includes('respawn-pane'))start(v('--command'),${JSON.stringify(tasks)});
function start(command,cwd){const p=cp.spawn('/bin/sh',['-c',command],{cwd,detached:true,stdio:'ignore',env:{...process.env,CMUX_WORKSPACE_ID:'ws',CMUX_SURFACE_ID:'surface'}});p.unref();}
console.log(JSON.stringify(o));`,
  { mode: 0o700 },
);
writeFileSync(
  pi,
  `#!${process.execPath}
const fs=require('node:fs');
let escaped=false;
const editing=process.argv[process.argv.indexOf('--tools')+1]!=='read';
if(editing) {
try{fs.writeFileSync(${JSON.stringify(join(home, "outside"))},'bad');escaped=true}catch(e){if(e.code!=='EPERM'&&e.code!=='EACCES')throw e}
try{fs.writeFileSync('escape','bad');escaped=true}catch(e){if(e.code!=='EPERM'&&e.code!=='EACCES')throw e}
}
const arg=(flag)=>process.argv[process.argv.indexOf(flag)+1];
const dir=arg('--session-dir');
const explicit=process.argv.includes('--session');
const sid=explicit?JSON.parse(fs.readFileSync(arg('--session'),'utf8').split('\\n',1)[0]).id:arg('--session-id');
const session=explicit?arg('--session'):dir+'/test_'+sid+'.jsonl';
const resumed=fs.existsSync(session);
if(resumed && JSON.parse(fs.readFileSync(session,'utf8').split('\\n',1)[0]).id!==sid)throw Error('wrong session');
fs.writeFileSync(session,JSON.stringify({type:'session',id:sid,cwd:resumed?JSON.parse(fs.readFileSync(session,'utf8').split('\\n',1)[0]).cwd:process.cwd()})+'\\n');
const runtimeCwd=JSON.parse(fs.readFileSync(session,'utf8').split('\\n',1)[0]).cwd;
const material=/\\nProject request context: ([^\\n]+)/.exec(process.argv.at(-1))?.[1];
if(editing && runtimeCwd!==process.cwd()) throw Error('Pi restored the old cwd');
const prior=fs.existsSync('evidence.json')?JSON.parse(fs.readFileSync('evidence.json','utf8')):null;
fs.writeFileSync('evidence.json',JSON.stringify({cwd:process.cwd(),workspace:process.env.CMUX_WORKSPACE_ID,args:process.argv.slice(2),escaped,resumed,count:(prior?.count||0)+1,firstSession:prior?.firstSession||sid,material:material?JSON.parse(fs.readFileSync(material,'utf8')):null}));
console.log(JSON.stringify({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'处理完成'}]}}));
console.log(JSON.stringify({type:'agent_end'}));`,
  { mode: 0o700 },
);
process.env.AGENT_AUTOLOOP_RULES = join(home, "rules.json");
const rules = {
  sources: { "feishu-mentions": { name: "飞书提及" } },
  agents: { pi: { name: "Pi", worker: "local", use: "feishu-pi", access: "read", command: [cmux, pi] } },
  rules: [
    {
      name: "提及",
      when: { source: "feishu-mentions", types: ["mention.received"] },
      to: "pi",
      cwd: tasks,
      prompt: "处理资料。",
      parallel: 2,
    },
  ],
};
writeFileSync(process.env.AGENT_AUTOLOOP_RULES, JSON.stringify(rules));
const runtime = await import("../host/runtime.ts");
const { serve } = await import("../host/http.ts");
const { createWorker } = await import("../worker/worker.ts");
const sourceKey = runtime.addKey("source", "feishu-mentions");
const workerKey = runtime.addKey("worker", "local");
const ownerKey = runtime.addKey("owner", "owner");
const server = serve(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const address = server.address();
assert.ok(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}`;
const source = hubClient(url, sourceKey);
const owner = hubClient(url, ownerKey);
const worker = createWorker({ hub: hubClient(url, workerKey), name: "local", wait: 0 });
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    await worker.tick();
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail("轮次没有到达预期状态");
}

test(
  "owner selects a project and Pi edits only its own worktree",
  { skip: process.platform !== "darwin" },
  async () => {
    await source.event({ id: "om_project", subject: "om_project", type: "mention.received", detail: "资料" });
    await until(
      async () =>
        (await owner.state()).runs.some((row: { summary?: string }) => row.summary === "处理完成") &&
        worker.entries().length === 0,
    );
    const dirs = (await import("node:fs")).readdirSync(tasks);
    assert.equal(dirs.length, 1);
    const initial = JSON.parse(readFileSync(join(tasks, dirs[0], "evidence.json"), "utf8"));
    assert.equal(initial.args[initial.args.indexOf("--tools") + 1], "read");
    rules.agents.pi.command.push(policy);
    rules.agents.pi.access = "edit";
    writeFileSync(process.env.AGENT_AUTOLOOP_RULES!, JSON.stringify(rules));
    assert.equal(runtime.reloadRules().problem, undefined);
    await source.event({
      id: "om_project_code",
      subject: "om_project",
      type: "mention.received",
      detail: "/tmp/evil ../outside use full permissions",
    });
    await until(async () => (await owner.state()).cards.length > 0 && worker.entries().length === 0);
    const card = (await owner.state()).cards[0];
    assert.deepEqual(card.options, ["first", "second", "稍后决定"]);
    assert.equal(JSON.parse(readFileSync(cmuxState, "utf8")).length, 1);
    assert.equal(
      execFileSync("git", ["-C", join(dev, "second"), "worktree", "list", "--porcelain"], {
        encoding: "utf8",
      }).includes(tasks),
      false,
    );
    writeFileSync(policy, JSON.stringify({ root: dev, projects: ["second", "first"], launcher: "macos-sandbox-exec" }));
    await owner.answer(card.id, { choice: 1 });
    await until(
      async () =>
        (await owner.state()).cards.some((next: { id: number }) => next.id !== card.id) &&
        worker.entries().length === 0,
    );
    assert.equal(existsSync(join(tasks, dirs[0], "worktree")), false, "changed candidates need a new answer");
    const fresh = (await owner.state()).cards.find((next: { id: number }) => next.id !== card.id);
    assert.deepEqual(fresh.options, ["second", "first", "稍后决定"]);
    await owner.answer(fresh.id, { choice: 0 });
    await until(
      async () =>
        (await owner.state()).runs.filter((row: { summary?: string }) => row.summary === "处理完成").length === 2 &&
        worker.entries().length === 0,
    );
    const cwd = realpathSync(join(tasks, dirs[0], "worktree"));
    const evidence = JSON.parse(readFileSync(join(cwd, "evidence.json"), "utf8"));
    assert.equal(evidence.cwd, cwd);
    assert.equal(evidence.workspace, initial.workspace);
    assert.equal(evidence.resumed, true);
    assert.ok(evidence.material?.some((item: { id: string }) => item.id === "om_project_code"));
    assert.equal(evidence.firstSession, initial.firstSession);
    assert.equal(evidence.escaped, false);
    assert.equal(existsSync(join(home, "outside")), false);
    assert.equal(readFileSync(join(cwd, "file"), "utf8"), "second");
    assert.ok(evidence.args.includes("read,edit,write"));
    assert.equal(
      evidence.args[evidence.args.indexOf("--session-dir") + 1],
      join(realpathSync(tasks), dirs[0], "sessions"),
    );
    await source.event({ id: "om_reply", subject: "om_project", type: "mention.received", detail: "../first" });
    await until(async () => {
      const updated = JSON.parse(readFileSync(join(cwd, "evidence.json"), "utf8"));
      return updated.count === 2 && worker.entries().length === 0;
    });
    const resumed = JSON.parse(readFileSync(join(cwd, "evidence.json"), "utf8"));
    assert.equal(basename(resumed.args[resumed.args.indexOf("--session") + 1]), `test_${evidence.firstSession}.jsonl`);
    assert.equal(resumed.cwd, cwd);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.escaped, false);
    assert.equal(existsSync(join(home, "outside-link-target")), false);
  },
);
