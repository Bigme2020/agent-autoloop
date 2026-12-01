// Failure modes: a qualified item is emitted but never reaches a worker, or its coworker exclusions
// and unassigned range are lost while crossing the real hub protocol.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setup } from "./helpers.ts";
import { poll, type Tracker } from "../examples/recipes/issue-tracker/poll.ts";
import { publishPending } from "../examples/recipes/issue-tracker/publish.ts";
import { hubClient } from "../protocol/client.ts";
import { parseRules } from "../protocol/rules.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
const home = setup("issue-dispatch");
const command = join(home, "fake-agent.mjs");
writeFileSync(
  command,
  `import fs from 'node:fs'; fs.writeFileSync('claimed.json',fs.readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT)); console.log('已领取');`,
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
  const tracker: Tracker = {
    async search() {
      return {
        metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
        data: { items: [current], treeItems: [current, other, open] },
      };
    },
    async detail(id) {
      return { data: id === "root" ? current : id === "colleague" ? other : open };
    },
  };
  const path = join(home, "state.json");
  await poll(tracker, { categoryId: "avatar", memberId: "me" }, path);
  current = root("me");
  await poll(tracker, { categoryId: "avatar", memberId: "me" }, path);
  await publishPending(url, sourceKey, path);
  const worker = createWorker({ hub: hubClient(url, workerKey), name: "w1", wait: 0 });
  await worker.tick();
  for (let i = 0; i < 100 && !existsSync(join(home, "claimed.json")); i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(existsSync(join(home, "claimed.json")), "fake agent did not receive a job");
  const context = JSON.parse(readFileSync(join(home, "claimed.json"), "utf8"));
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
