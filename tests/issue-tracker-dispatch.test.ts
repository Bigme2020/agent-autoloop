// Failure modes: a qualified item is emitted but never reaches a worker, its coworker exclusions or
// unassigned range are lost in transit, or first-poll parent registration blocks later child dispatch.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setup } from "./helpers.ts";
import { hubClient } from "../protocol/client.ts";
import { parseRules } from "../protocol/rules.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
import { poll } from "../examples/recipes/issue-tracker/poll.ts";
import { publishPending } from "../examples/recipes/issue-tracker/publish.ts";
const home = setup("issue-dispatch");
const command = join(home, "fake-agent.mjs");
writeFileSync(
  command,
  `import fs from 'node:fs'; const context=fs.readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT); fs.writeFileSync('claimed.json',context); fs.appendFileSync('received.ndjson',JSON.stringify(JSON.parse(context))+'\\n'); console.log('已领取');`,
);
const rules = {
  sources: { tracker: { name: "Tracker" } },
  agents: { receiver: { name: "Receiver", worker: "w1", use: "command", command: [process.execPath, command] } },
  rules: [
    { name: "Receive", when: { source: "tracker", types: ["issue.ready"] }, to: "receiver", cwd: home, parallel: 2 },
  ],
};
process.env.AGENT_AUTOLOOP_RULES = join(home, "rules.json");
writeFileSync(process.env.AGENT_AUTOLOOP_RULES, JSON.stringify(rules));
const hub = await import("../host/runtime.ts");
const { serve } = await import("../host/http.ts");
const { createWorker } = await import("../worker/worker.ts");
const sourceKey = hub.addKey("source", "tracker");
const workerKey = hub.addKey("worker", "w1");
const server = serve(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const address = server.address();
assert.ok(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}`;
const root = (ownerId: string): WorkItem => ({
  id: "root",
  rootId: "root",
  parentId: null,
  title: "Root",
  type: "ITEM",
  categoryId: "avatar",
  ownerId,
  collaborators: [],
  description: "requirements",
  titleDocumentUrl: null,
  status: "TODO",
  deletedAt: null,
});
const child = (id: string, ownerId: string | null): WorkItem => ({
  ...root("other"),
  id,
  rootId: "root",
  parentId: "root",
  title: id,
  type: "TASK",
  categoryId: null,
  ownerId,
});
test("the example routing rules are accepted by the hub", () => {
  const text = readFileSync(new URL("../examples/recipes/issue-tracker/rules.json", import.meta.url), "utf8");
  assert.doesNotThrow(() => parseRules(text, Date.now(), "Asia/Shanghai"));
});

test("fake tracker to source endpoint to real worker carries exact scoped work", async () => {
  let current = root("other");
  const other = child("colleague", "other");
  const open = child("open", null);
  const secondRoot = { ...root("other"), id: "second", rootId: "second" };
  const fakePi = join(home, "fake-pi.mjs");
  writeFileSync(
    fakePi,
    `#!${process.execPath}\nimport {readFileSync} from 'node:fs';\nimport extension from ${JSON.stringify(new URL("../examples/recipes/issue-tracker/extension.ts", import.meta.url).href)};\nconst rows = JSON.parse(readFileSync('tracker.json','utf8'));\nlet start; extension({events:{emit(_event, request) { const offset = request.args.metadata?.page.offset; const page = request.tool === 'issue_tracker_search' ? {metadata:{page:{offset,total:2,nextOffset:offset===0?1:null}},data:{items:[rows[offset===0?0:3]],treeItems:rows}} : {data:rows.find(row => row.id === request.args.data.target.id)}; request.result=Promise.resolve({ok:true,result:{details:{mcpResult:{structuredContent:page}}}}); }},on(_name, callback){start=callback}}); await start({}, {shutdown(){}});\n`,
  );
  chmodSync(fakePi, 0o700);
  writeFileSync(
    join(home, "issue-tracker.json"),
    JSON.stringify({ categoryId: "avatar", memberId: "me", classifierModel: "fake" }),
  );
  const keyFile = join(home, "source.key");
  writeFileSync(keyFile, sourceKey, { mode: 0o600 });
  async function collect() {
    writeFileSync(join(home, "tracker.json"), JSON.stringify([current, other, open, secondRoot]));
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, "../examples/recipes/issue-tracker/run.ts")], {
        cwd: home,
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: fakePi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter.ts",
          ISSUE_TRACKER_HUB_URL: url,
          ISSUE_TRACKER_SOURCE_KEY_FILE: keyFile,
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      child.on("close", (code) => resolve({ code, stderr }));
    });
    assert.equal(result.code, 0, result.stderr);
  }
  await collect();
  current = root("me");
  await collect();
  await collect();
  const state = JSON.parse(readFileSync(join(home, "issue-tracker-state.json"), "utf8"));
  assert.deepEqual(state.accepted, ["root"]);
  const worker = createWorker({ hub: hubClient(url, workerKey), name: "w1", wait: 0 });
  await worker.tick();
  for (let i = 0; i < 100 && !existsSync(join(home, "claimed.json")); i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(existsSync(join(home, "claimed.json")), "fake agent did not receive a job");
  const context = JSON.parse(readFileSync(join(home, "claimed.json"), "utf8"));
  assert.equal(context.events.length, 1);
  assert.equal(context.events[0].id, createHash("sha256").update("issue-tracker:root").digest("hex"));
  assert.deepEqual(JSON.parse(context.events[0].detail), {
    id: "root",
    title: "Root",
    excluded: ["colleague"],
    unassigned: ["open"],
  });
  for (let i = 0; i < 30 && worker.entries().length; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await worker.tick();
  }
  assert.equal(worker.entries().length, 0);
});

test("first-poll parent registration does not block a newly eligible child from reaching the worker", async () => {
  const path = join(home, "parent-baseline-state.json");
  rmSync(path, { force: true });
  let parent = { ...root("me"), title: "Parent" };
  let children: WorkItem[] = [];
  const tracker = {
    async search(offset: number) {
      assert.equal(offset, 0);
      return {
        metadata: { page: { offset: 0, total: 1, nextOffset: null } },
        data: { items: [parent], treeItems: [parent, ...children] },
      };
    },
    async detail(id: string) {
      const item = [parent, ...children].find((candidate) => candidate.id === id);
      assert.ok(item);
      return { data: item };
    },
  };
  try {
    const first = await poll(tracker, { categoryId: "avatar", memberId: "me" }, path);
    assert.deepEqual(first.events, [], "initially eligible parent is registration-only");

    parent = { ...parent, title: "Parent edited" };
    children = [
      {
        ...parent,
        id: "new-child",
        parentId: "root",
        type: "TASK",
        title: "New child",
        ownerId: "me",
      },
    ];
    const next = await poll(tracker, { categoryId: "avatar", memberId: "me" }, path);
    assert.deepEqual(
      next.events.map((event) => event.subject),
      ["new-child"],
    );
    const beforePublish = readFileSync(path, "utf8");
    await publishPending(url, sourceKey, path);
    writeFileSync(path, beforePublish);
    await publishPending(url, sourceKey, path);
    assert.deepEqual((await poll(tracker, { categoryId: "avatar", memberId: "me" }, path)).events, []);
    rmSync(join(home, "claimed.json"), { force: true });
    rmSync(join(home, "received.ndjson"), { force: true });
    const client = hubClient(url, workerKey);
    const worker = createWorker({ hub: client, name: "w1", wait: 0 });
    await worker.tick();
    for (let i = 0; i < 100 && !existsSync(join(home, "claimed.json")); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(existsSync(join(home, "claimed.json")), "new child was not dispatched");
    const context = JSON.parse(readFileSync(join(home, "claimed.json"), "utf8"));
    assert.deepEqual(
      context.events.map((item: { subject: string }) => item.subject),
      ["new-child"],
    );
    for (let i = 0; i < 100 && worker.entries().length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await worker.tick();
    }
    assert.equal(worker.entries().length, 0, "receiver did not finish and settle the child run");
    assert.equal(readFileSync(join(home, "received.ndjson"), "utf8").trim().split("\n").length, 1);
    assert.equal((await client.work({ claim: "after-replay", wait: 0, running: [], capacity: true }))?.job, null);
  } finally {
    rmSync(path, { force: true });
  }
});

test("a parent actually delivered to the worker continues to cover its overlapping child", async () => {
  const path = join(home, "accepted-parent-state.json");
  rmSync(path, { force: true });
  let parent = { ...root("other"), id: "accepted-parent", rootId: "accepted-parent", title: "Parent" };
  let childItem: WorkItem = {
    ...parent,
    id: "covered-child",
    parentId: "accepted-parent",
    type: "TASK",
    title: "Covered child",
    ownerId: null,
  };
  let children: WorkItem[] = [childItem];
  const tracker = {
    async search(offset: number) {
      assert.equal(offset, 0);
      return {
        metadata: { page: { offset: 0, total: 1, nextOffset: null } },
        data: { items: [parent], treeItems: [parent, ...children] },
      };
    },
    async detail(id: string) {
      const item = [parent, ...children].find((candidate) => candidate.id === id);
      assert.ok(item);
      return { data: item };
    },
  };
  try {
    assert.deepEqual((await poll(tracker, { categoryId: "avatar", memberId: "me" }, path)).events, []);
    parent = { ...parent, ownerId: "me" };
    assert.deepEqual(
      (await poll(tracker, { categoryId: "avatar", memberId: "me" }, path)).events.map((event) => event.subject),
      ["accepted-parent"],
    );
    await publishPending(url, sourceKey, path);
    rmSync(join(home, "claimed.json"), { force: true });
    rmSync(join(home, "received.ndjson"), { force: true });
    const client = hubClient(url, workerKey);
    const worker = createWorker({ hub: client, name: "w1", wait: 0 });
    await worker.tick();
    for (let i = 0; i < 100 && !existsSync(join(home, "claimed.json")); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(existsSync(join(home, "claimed.json")), "accepted parent was not dispatched");
    const context = JSON.parse(readFileSync(join(home, "claimed.json"), "utf8"));
    assert.deepEqual(
      context.events.map((event: { subject: string }) => event.subject),
      ["accepted-parent"],
    );

    for (let i = 0; i < 100 && worker.entries().length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await worker.tick();
    }
    assert.equal(worker.entries().length, 0);
    assert.equal(readFileSync(join(home, "received.ndjson"), "utf8").trim().split("\n").length, 1);
    childItem = { ...childItem, ownerId: "me" };
    children = [childItem];
    assert.deepEqual((await poll(tracker, { categoryId: "avatar", memberId: "me" }, path)).events, []);
    await publishPending(url, sourceKey, path);
    await worker.tick();
    assert.equal(readFileSync(join(home, "received.ndjson"), "utf8").trim().split("\n").length, 1);
    assert.equal(
      (await client.work({ claim: "covered-child-check", wait: 0, running: [], capacity: true }))?.job,
      null,
    );
  } finally {
    rmSync(path, { force: true });
  }
});
