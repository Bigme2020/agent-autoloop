// Failure mode: a received mention creates an empty terminal or returns a receipt without running Pi in that workspace.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { setup } from "./helpers.ts";
import { hubClient } from "../protocol/client.ts";

const home = setup("feishu-pi");
const tasks = join(home, "tasks");
mkdirSync(tasks);
const cmux = join(home, "cmux");
const pi = join(home, "pi");
const calls = join(home, "cmux-calls");
const piCall = join(home, "pi-call");
const childPid = join(home, "fake-terminal-pid");
afterEach(() => {
  if (!existsSync(childPid)) return;
  for (const line of readFileSync(childPid, "utf8").trim().split("\n")) {
    const pid = Number(line);
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid fake terminal PID");
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
    }
  }
});
writeFileSync(
  cmux,
  `#!${process.execPath}
const fs=require('node:fs'),cp=require('node:child_process');
const args=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');
let out={};
if(args.includes('list-windows')) out=[{id:'window-1',key:true}];
else if(args.includes('list-workspaces')) out={workspaces:[]};
else if(args.includes('workspace-group')) out={group:{id:'automatic'}};
else if(args.includes('new-workspace')) {
  out={workspace_id:'workspace-1'};
  const command=args[args.indexOf('--command')+1];
  const child=cp.spawn('/bin/sh',['-c',command],{cwd:args[args.indexOf('--cwd')+1],detached:true,stdio:'ignore',env:{...process.env,CMUX_WORKSPACE_ID:'workspace-1',CMUX_SURFACE_ID:'surface-1'}}); if(child.pid) fs.appendFileSync(${JSON.stringify(childPid)},String(child.pid)+'\\n'); child.unref();
} else if(args.includes('list-panes')) out={panes:[{id:'pane-1'}]};
else if(args.includes('list-pane-surfaces')) out={surfaces:[{id:'surface-1'}]};
console.log(JSON.stringify(out));
`,
  { mode: 0o700 },
);
writeFileSync(
  pi,
  `#!${process.execPath}
const fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(piCall)},JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),workspace:process.env.CMUX_WORKSPACE_ID,context:fs.readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT,'utf8')}));
console.log(JSON.stringify({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'处理完成'}]}}));
console.log(JSON.stringify({type:'agent_end'}));
`,
  { mode: 0o700 },
);
for (const script of [cmux, pi]) assert.equal(spawnSync(process.execPath, ["--check", script]).status, 0);
Object.assign(process.env, { FEISHU_PI_CMUX: cmux, FEISHU_PI_COMMAND: pi });
process.env.AGENT_AUTOLOOP_RULES = join(home, "rules.json");
writeFileSync(
  process.env.AGENT_AUTOLOOP_RULES,
  JSON.stringify({
    sources: { "feishu-mentions": { name: "飞书提及" } },
    agents: { pi: { name: "Pi", worker: "local", use: "feishu-pi", access: "edit" } },
    rules: [
      {
        name: "提及",
        when: { source: "feishu-mentions", types: ["mention.received"] },
        to: "pi",
        cwd: tasks,
        prompt: "处理本轮资料。",
        parallel: 2,
      },
    ],
  }),
);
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

test("a mention runs Pi in its automatic workspace and returns its receipt", async () => {
  await source.event({
    id: "om_1",
    type: "mention.received",
    subject: "om_1",
    summary: "资料文字",
    detail: "private task material",
  });
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    if (existsSync(piCall) && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(existsSync(piCall), "Pi must actually execute in the workspace");
  const invocation = JSON.parse(readFileSync(piCall, "utf8"));
  assert.equal(invocation.workspace, "workspace-1");
  assert.ok(realpathSync(invocation.cwd).startsWith(`${realpathSync(tasks)}/`));
  const sessionIndex = invocation.args.indexOf("--session-id");
  assert.ok(sessionIndex >= 0);
  assert.match(invocation.args[sessionIndex + 1], /^[0-9a-f-]{36}$/i);
  assert.ok(invocation.args.includes("--session-dir"));
  assert.match(invocation.context, /private task material/);
  assert.ok(!invocation.args.some((arg: string) => arg.includes("private task material")));
  const cmuxCalls: string[][] = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const group = cmuxCalls.find((args) => args.includes("workspace-group"));
  assert.ok(group);
  assert.equal(group[group.indexOf("--name") + 1], "自动");
  assert.ok(group.includes("create"));
  assert.equal(group[group.indexOf("--idempotency-key") + 1], "agent-autoloop-automatic");
  const created = cmuxCalls.find((args) => args.includes("new-workspace"));
  assert.ok(created);
  assert.equal(created[created.indexOf("--group") + 1], "automatic");
  const state = await owner.state();
  assert.ok(state.runs.some((run: { summary?: string }) => run.summary === "处理完成"));
});
