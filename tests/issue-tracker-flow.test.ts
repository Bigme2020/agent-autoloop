// Failure modes: a real claimed job never reaches alignment, or a card answer starts a different session.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { setup } from "./helpers.ts";
import { hubClient } from "../protocol/client.ts";

const home = setup("issue-receiver-flow");
const repo = join(home, "hasaki");
execFileSync("git", ["init", "-b", "master", repo]);
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
git("config", "user.name", "Test");
git("config", "user.email", "test@example.invalid");
writeFileSync(join(repo, "file"), "base");
git("add", "file");
git("commit", "-m", "base");
execFileSync("git", ["clone", "--bare", repo, join(home, "remote.git")]);
git("remote", "add", "origin", join(home, "remote.git"));
const pi = join(home, "fake-pi.mjs"),
  cmux = join(home, "fake-cmux.mjs"),
  itemPath = join(home, "item.json"),
  cmuxState = join(home, "cmux.json"),
  piLog = join(home, "pi.log"),
  configPath = join(home, "receiver.json"),
  launcher = join(home, "fake-launcher.mjs");
const item = {
  id: "ABC-1",
  rootId: "ABC-1",
  parentId: null,
  title: "Avatar",
  type: "ITEM",
  categoryId: "avatar",
  ownerId: "me",
  collaborators: [],
  description: "requirements",
  titleDocumentUrl: null,
  status: "TODO",
  deletedAt: null,
  treeVersion: 1,
};
writeFileSync(itemPath, JSON.stringify(item));
writeFileSync(
  configPath,
  JSON.stringify({
    repo,
    categoryId: "avatar",
    memberId: "me",
    classifierModel: "fake",
    alignmentSkill: "/fake/skill",
    alignmentTools: "read,bash,mcp",
    mcpConfig: "/fake/mcp.json",
    developmentLauncher: launcher,
    developmentSkill: "/ship-logic",
    developmentTools: "read,write,bash",
    developmentSessionDir: home,
  }),
);
writeFileSync(
  pi,
  `#!${process.execPath}\nimport {readFileSync,appendFileSync} from 'node:fs'; import extension from ${JSON.stringify(new URL("../examples/recipes/issue-tracker/receive-extension.ts", import.meta.url).href)}; if(!process.argv.includes('rpc')) {if(!process.argv.includes('/ship-logic') && JSON.parse(readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT,'utf8')).tracker.item.description!=='requirements') process.exit(8); appendFileSync(process.env.FAKE_PI_LOG,JSON.stringify(process.argv)+'\\n'); console.log(process.argv.includes('/ship-logic') ? '待你处理：开发等待' : process.env.FAKE_PI_OUTPUT ?? '范围已整理\\n\\n\\x60\\x60\\x60agent-autoloop\\n{"ask":[{"title":"请确认","text":"核对范围","options":["继续","稍后"]}]}\\n\\x60\\x60\\x60'); } else {const item=JSON.parse(readFileSync(process.env.FAKE_ITEM,'utf8')); let start; extension({events:{emit(_n,r){const offset=r.args.metadata?.page.offset; const body=r.tool==='issue_tracker_search'?{metadata:{page:{offset,total:1,nextOffset:null}},data:{items:[item],treeItems:[item]}}:{data:item}; r.result=Promise.resolve({ok:true,result:{details:{mcpResult:{structuredContent:body}}}})}},on(_n,fn){start=fn}}); await start({}, {shutdown(){}});}`,
  { mode: 0o700 },
);
writeFileSync(
  launcher,
  `#!${process.execPath}\nimport {spawnSync} from 'node:child_process'; import {readFileSync,writeFileSync} from 'node:fs'; if(process.env.ISSUE_TRACKER_RECEIVER_CONFIG || process.env.ISSUE_TRACKER_SOURCE_KEY_FILE) process.exit(9); writeFileSync(${JSON.stringify(join(home, "agreement.json"))},readFileSync(3)); const r=spawnSync(process.argv[2],process.argv.slice(3),{stdio:['inherit','inherit','inherit',3],env:{...process.env,FAKE_PI_LOG:${JSON.stringify(piLog)}}}); process.exit(r.status ?? 1);`,
  { mode: 0o700 },
);
writeFileSync(
  cmux,
  `#!${process.execPath}\nimport fs from 'node:fs'; const p=process.env.FAKE_CMUX_STATE; const s=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):{workspaces:[],calls:[]}; const a=process.argv.slice(2); s.calls.push(a); let out={}; if(a.includes('workspace-group')) out={group:{id:'group-1'}}; else if(a.includes('list-windows')) out=[{id:'window-1',key:true}]; else if(a.includes('list-workspaces')) out={workspaces:s.workspaces}; else if(a.includes('new-workspace')) {s.workspaces=[{id:'workspace-1',description:a[a.indexOf('--description')+1]}]; out={workspace_id:'workspace-1'};} else if(a.includes('list-panes')) out={panes:[{id:'pane-1'}]}; else if(a.includes('list-pane-surfaces')) out={surfaces:[{id:'surface-1'}]}; else if(a.includes('new-surface')) out={surface_id:'surface-2'}; fs.writeFileSync(p,JSON.stringify(s)); console.log(a.includes('ping')?'PONG':JSON.stringify(out));`,
  { mode: 0o700 },
);
Object.assign(process.env, {
  ISSUE_TRACKER_PI: pi,
  ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
  ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
  ISSUE_TRACKER_CMUX: cmux,
  FAKE_ITEM: itemPath,
  FAKE_CMUX_STATE: cmuxState,
  FAKE_PI_LOG: piLog,
});
const rules = {
  sources: { "issue-tracker": { name: "Tracker" } },
  agents: {
    receiver: {
      name: "Receiver",
      worker: "receiver",
      use: "command",
      command: [
        process.execPath,
        join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts"),
        "{prompt}",
      ],
    },
  },
  rules: [
    {
      name: "Receive",
      when: { source: "issue-tracker", types: ["issue.ready"] },
      to: "receiver",
      cwd: repo,
      parallel: 2,
      tell: "needed",
    },
  ],
};
process.env.AGENT_AUTOLOOP_RULES = join(home, "rules.json");
writeFileSync(process.env.AGENT_AUTOLOOP_RULES, JSON.stringify(rules));
const hub = await import("../host/runtime.ts");
const { serve } = await import("../host/http.ts");
const { createWorker } = await import("../worker/worker.ts");
const sourceKey = hub.addKey("source", "issue-tracker"),
  workerKey = hub.addKey("worker", "receiver"),
  ownerKey = hub.addKey("owner", "owner");
const server = serve(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const address = server.address();
assert.ok(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}`;
const source = hubClient(url, sourceKey),
  owner = hubClient(url, ownerKey),
  worker = createWorker({ hub: hubClient(url, workerKey), name: "receiver", wait: 0 });
async function drain() {
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (existsSync(piLog) && worker.entries().length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("worker did not finish");
}
test("hub dispatch, answer and revalidation resume the same alignment session", async () => {
  assert.equal(existsSync(cmuxState), false);
  await source.event({
    id: "one",
    type: "issue.ready",
    subject: item.id,
    summary: "ready",
    detail: JSON.stringify({ id: item.id, title: item.title, excluded: [], unassigned: [] }),
  });
  await drain();
  const first = await owner.state();
  const card = first.cards.find((c: { title: string }) => c.title === "请确认");
  assert.ok(card);
  await owner.answer(card.id, { choice: 0 });
  await worker.tick();
  for (let i = 0; i < 150; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await worker.tick();
    if (readFileSync(piLog, "utf8").trim().split("\n").length === 2 && worker.entries().length === 0) break;
  }
  const calls = readFileSync(piLog, "utf8")
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line));
  assert.equal(calls.length, 2);
  assert.equal(calls[0][calls[0].indexOf("--session-id") + 1], calls[1][calls[1].indexOf("--session-id") + 1]);
  const cmuxCalls = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
  assert.equal(cmuxCalls.filter((args: string[]) => args.includes("new-workspace")).length, 1);
  assert.ok(cmuxCalls.some((args: string[]) => args.includes("notify") && args.includes("surface-1")));
});

test("confirmation of the complete agreement starts an independent development session", async () => {
  const next = { ...item, id: "ABC-2", rootId: "ABC-2" };
  writeFileSync(itemPath, JSON.stringify(next));
  process.env.FAKE_PI_OUTPUT = `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
    ask: [
      {
        key: "issue-confirm",
        title: "确认整份需求",
        text: "范围：头像预览\n验收项：显示头像\n待验项：真机",
        options: ["确认整份约定", "继续讨论"],
      },
    ],
  })}\n\`\`\``;
  await source.event({
    id: "two",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
  });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if ((await owner.state()).cards.some((c: { title: string }) => c.title === "确认整份需求")) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const card = (await owner.state()).cards.find((c: { title: string }) => c.title === "确认整份需求");
  assert.ok(card);
  await owner.answer(card.id, { choice: 0 });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    const calls = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line: string) => JSON.parse(line));
    if (calls.length >= 4 && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const calls = readFileSync(piLog, "utf8")
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line));
  assert.notEqual(calls[2][calls[2].indexOf("--session-id") + 1], calls[3][calls[3].indexOf("--session-id") + 1]);
  assert.ok(calls[3].includes("/ship-logic"));
  assert.equal(
    JSON.parse(readFileSync(join(home, "agreement.json"), "utf8")).text,
    "范围：头像预览\n验收项：显示头像\n待验项：真机",
  );
  delete process.env.FAKE_PI_OUTPUT;
});
