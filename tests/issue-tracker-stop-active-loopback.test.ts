// Failure modes: a stop controller accepts unavailable or malformed tracker details; it cancels a run not bound by owner why; it cancels before the durable fence; or owner cancellation does not stop the live worker process and its child.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setup } from "./helpers.ts";
import { stopActiveRuns } from "../examples/recipes/issue-tracker/stop-active.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
import { stopFencePath } from "../examples/recipes/issue-tracker/stop-fence.ts";
import { hubClient } from "../protocol/client.ts";

const home = setup("issue-stop-loopback");
const folder = join(home, "work");
mkdirSync(folder);
const started = join(home, "started");
const exited = join(home, "exited");
const processScript = join(home, "live-child.mjs");
writeFileSync(
  processScript,
  `import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(started)}, String(process.pid)); process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(exited)}, "exited"); process.exit(0); }); setInterval(() => {}, 1000);`,
);
const item: WorkItem = {
  id: "A-13",
  rootId: "A-13",
  parentId: null,
  title: "Avatar",
  type: "ITEM",
  categoryId: "avatar-market",
  ownerId: "me",
  collaborators: [],
  description: "requirements",
  status: "TODO",
  deletedAt: null,
};
const rules = join(home, "rules.json");
writeFileSync(
  rules,
  JSON.stringify({
    sources: { "issue-tracker": { name: "Tracker" } },
    agents: {
      receiver: {
        name: "Receiver",
        worker: "receiver",
        use: "command",
        command: [process.execPath, processScript],
      },
    },
    rules: [
      {
        name: "issue-tracker-receive",
        when: { source: "issue-tracker", types: ["issue.ready"] },
        to: "receiver",
        cwd: folder,
      },
    ],
  }),
);
process.env.AGENT_AUTOLOOP_RULES = rules;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(read: () => Promise<T>, condition: (value: T) => boolean): Promise<T> {
  for (let index = 0; index < 150; index++) {
    const value = await read();
    if (condition(value)) return value;
    await delay(20);
  }
  assert.fail("timed out waiting for loopback state");
}

test("owner stop controller pauses on bad detail, then fences and cancels the exact live run", async (t) => {
  const runtime = await import("../host/runtime.ts");
  const { serve } = await import("../host/http.ts");
  const { createWorker } = await import("../worker/worker.ts");
  const sourceKey = runtime.addKey("source", "issue-tracker");
  const workerKey = runtime.addKey("worker", "receiver");
  const ownerKey = runtime.addKey("owner", "owner");
  const server = serve(0);
  t.after(() => {
    if (existsSync(started) && !existsSync(exited)) {
      try {
        process.kill(Number(readFileSync(started, "utf8")), "SIGKILL");
      } catch {}
    }
    server.closeAllConnections();
    server.close();
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const owner = hubClient(`http://127.0.0.1:${address.port}`, ownerKey);
  const source = hubClient(`http://127.0.0.1:${address.port}`, sourceKey);
  const worker = createWorker({
    hub: hubClient(`http://127.0.0.1:${address.port}`, workerKey),
    name: "receiver",
    wait: 0,
  });
  let ticking = true;
  const pump = (async () => {
    while (ticking) {
      await worker.tick();
      await delay(10);
    }
  })();
  t.after(async () => {
    ticking = false;
    await Promise.race([pump.catch(() => {}), delay(2000)]);
    rmSync(home, { recursive: true, force: true });
  });

  const dispatched = await source.event({
    id: "stop-live-13",
    type: "issue.ready",
    subject: "A-13",
    summary: "Tracker dispatch",
    detail: JSON.stringify({ id: item.id, excluded: [], unassigned: [] }),
  });
  assert.equal(dispatched.routed[0], "issue-tracker-receive");
  const claimed = await until(
    () => owner.state(),
    (state) => state.runs.some((run: any) => run.state === "claimed"),
  );
  const run = claimed.runs.find((entry: any) => entry.state === "claimed");
  assert.ok(run);
  await until(async () => existsSync(started), Boolean);
  const pid = Number(readFileSync(started, "utf8"));
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-stop-live-fence-"));
  const fence = stopFencePath(stateDirectory, item.id);
  let detail: unknown = null;
  let stale = false;
  let notices = 0;
  const controller = () =>
    stopActiveRuns({
      state: () => owner.state(),
      why: (id) => owner.why(id),
      detail: async () => detail as WorkItem | null,
      cancel: async (id, condition) => {
        assert.equal(id, run.id);
        assert.deepEqual(condition, run.cancelCondition);
        assert.ok(existsSync(fence), "the durable fence must exist before owner cancellation");
        return owner.cancel(id, stale ? { ...condition, issued: condition.issued + 1 } : condition);
      },
      notify: async () => {
        notices++;
      },
      stateDirectory,
      rule: "issue-tracker-receive",
      categoryId: "avatar-market",
      memberId: "me",
    });
  try {
    const facts = await owner.why(run.id);
    assert.ok(
      facts.some((fact: any) =>
        fact.changes.some((change: any) => change.table === "events" && JSON.parse(change.row.detail).id === item.id),
      ),
      "owner why contains the dispatch event fact",
    );
    assert.equal(run.events?.[0]?.detail, undefined, "owner state summaries omit event detail");
    assert.equal(run.events?.[0]?.source, "issue-tracker");
    assert.equal(run.events?.[0]?.type, "issue.ready");
    assert.deepEqual(await controller(), { stopped: [], paused: [item.id] }, "unavailable tracker detail pauses");
    detail = { id: item.id, type: "ITEM" };
    assert.deepEqual(await controller(), { stopped: [], paused: [item.id] }, "malformed tracker detail pauses");
    assert.equal(existsSync(fence), false);
    assert.equal(existsSync(exited), false, "the live process must not be stopped on malformed detail");

    detail = { ...item, status: "COMPLETED" };
    stale = true;
    assert.deepEqual(await controller(), { stopped: [], paused: [item.id] });
    assert.equal(existsSync(fence), false);
    assert.equal(existsSync(`${fence}.cancelled`), false);
    assert.equal(existsSync(`${fence}.reported`), false);
    assert.equal(notices, 0);
    assert.equal(existsSync(exited), false);
    stale = false;
    assert.deepEqual(await controller(), { stopped: [item.id], paused: [] });
    await until(async () => existsSync(exited), Boolean);
    await until(
      async () => (await owner.state()).runs.find((entry: any) => entry.id === run.id),
      (entry: any) => entry?.state === "cancelled",
    );
    assert.equal(readFileSync(exited, "utf8"), "exited");
    assert.deepEqual(JSON.parse(readFileSync(fence, "utf8")), {
      id: item.id,
      title: item.title,
      run: run.id,
    });
    assert.equal(existsSync(`${fence}.cancelled`), true);
    assert.equal(existsSync(`${fence}.reported`), true);
    assert.equal(createHash("sha256").update(item.id).digest("hex"), fence.split("/").at(-1)?.split(".")[0]);
  } finally {
    if (!existsSync(exited)) await owner.cancel(run.id).catch(() => {});
    await until(async () => existsSync(exited), Boolean).catch(() => {});
    if (!existsSync(exited)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    ticking = false;
    await Promise.race([pump.catch(() => {}), delay(2000)]);
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});
