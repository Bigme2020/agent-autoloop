// Failure modes: a stop controller accepts unavailable or malformed tracker details; it cancels a run not bound by owner why; it cancels before the durable fence; a real reissued claim is stopped by an old condition; or owner cancellation does not stop the live worker process and its child.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setup } from "./helpers.ts";
import { stopActiveRuns } from "../examples/recipes/issue-tracker/stop-active.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
import { stopFencePath } from "../examples/recipes/issue-tracker/stop-fence.ts";
import { resumeEventId, resumeSubject } from "../examples/recipes/issue-tracker/stopped-resume.ts";
import { HubError, hubClient } from "../protocol/client.ts";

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
        when: { source: "issue-tracker", types: ["issue.ready", "issue.resume"] },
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

test("owner recovery of an unknown claim requires exact independent worker proof", async (t) => {
  const runtime = await import("../host/runtime.ts");
  const { serve } = await import("../host/http.ts");
  const ownerKey = runtime.addKey("owner", "recovery-owner");
  const server = serve(0);
  const controller = mkdtempSync(join(tmpdir(), "issue-stop-unknown-cli-"));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(controller, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const hubUrl = `http://127.0.0.1:${address.port}`;
  const owner = hubClient(hubUrl, ownerKey);
  const at = Date.now();
  const challenge = "b".repeat(64);
  runtime.ingest(
    "issue-tracker",
    {
      id: resumeEventId(item.id, challenge),
      type: "issue.resume",
      subject: resumeSubject(item.id),
      detail: JSON.stringify({ id: item.id, challenge }),
    },
    at,
  );
  const job = runtime.claimNext("receiver", "unknown-cli", at);
  assert.ok(job);
  const { cancelCondition: condition } = (await owner.state()).runs.find((row: { id: number }) => row.id === job.run);
  const afterLease = at + 301_000;
  runtime.heartbeat("receiver", [], afterLease);
  runtime.sweep(afterLease);
  assert.equal((await owner.state()).runs.find((row: { id: number }) => row.id === job.run).state, "unknown");

  const stateDirectory = join(controller, "state");
  const verifierHome = join(controller, "verifier-home");
  mkdirSync(stateDirectory);
  mkdirSync(verifierHome);
  const fence = stopFencePath(stateDirectory, item.id);
  const contents = JSON.stringify({ id: item.id, title: item.title });
  const attempt = randomUUID();
  const journal = {
    contents,
    reference: `issue-tracker-dispatch:${"a".repeat(64)}`,
    challenge,
    cancel: { run: job.run, attempt, condition },
  };
  writeFileSync(fence, contents);
  writeFileSync(`${fence}.resume`, JSON.stringify(journal));
  const verifier = join(controller, "isolate");
  writeFileSync(verifier, '#!/bin/sh\nexec "$@"\n', { mode: 0o700 });
  const quiescenceVerifier = join(controller, "quiescence");
  const target = { worker: "receiver", run: job.run, issued: condition.issued };
  const proof = { ...target, evidence: "fake verified retirement #27" };
  writeFileSync(
    quiescenceVerifier,
    `#!${process.execPath}\nconst requested = JSON.parse(process.argv[2]);\nif (JSON.stringify(requested) !== ${JSON.stringify(JSON.stringify(target))}) process.exit(2);\nconsole.log(${JSON.stringify(JSON.stringify(proof))});\n`,
    { mode: 0o700 },
  );
  const ownerKeyFile = join(controller, "owner.key");
  writeFileSync(ownerKeyFile, ownerKey);
  const config = join(controller, "stop.json");
  const settings = {
    hubUrl,
    stateDirectory,
    ownerKeyFile,
    verifier,
    verifierHome,
    collectorKeyFile: join(controller, "source.key"),
    categoryId: item.categoryId,
    memberId: item.ownerId,
  };
  const runRecovery = () =>
    promisify(execFile)(process.execPath, [
      "examples/recipes/issue-tracker/stop-run.ts",
      config,
      "--recover-resume",
      item.id,
      attempt,
    ]);
  writeFileSync(config, JSON.stringify(settings));
  await assert.rejects(runRecovery());
  assert.deepEqual(JSON.parse(readFileSync(`${fence}.resume`, "utf8")), journal);
  writeFileSync(config, JSON.stringify({ ...settings, quiescenceVerifier }));
  const { stdout } = await runRecovery();
  assert.deepEqual(JSON.parse(stdout), { stopped: [item.id], paused: [] });
  assert.deepEqual(JSON.parse(readFileSync(`${fence}.resume-unproven-${attempt}`, "utf8")), {
    ...journal,
    quiescence: proof,
  });
  assert.equal(readFileSync(fence, "utf8"), contents);
  assert.notEqual(JSON.parse(readFileSync(`${fence}.resume`, "utf8")).challenge, journal.challenge);
});

test("owner stop controller preserves a reissued claim when its original condition becomes stale", async (t) => {
  const runtime = await import("../host/runtime.ts");
  const { serve } = await import("../host/http.ts");
  const sourceKey = runtime.addKey("source", "issue-tracker");
  const workerKey = runtime.addKey("worker", "receiver");
  const ownerKey = runtime.addKey("owner", "owner");
  const server = serve(0);
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-stop-stale-fence-"));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(stateDirectory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  const owner = hubClient(url, ownerKey);
  const source = hubClient(url, sourceKey);
  const worker = hubClient(url, workerKey);
  await source.event({
    id: "stop-reissued-13",
    type: "issue.ready",
    subject: item.id,
    detail: JSON.stringify({ id: item.id, excluded: [], unassigned: [] }),
  });
  const claim = { claim: "stale-controller-claim", wait: 0, running: [], capacity: true };
  const first = (await worker.work(claim)).job;
  assert.ok(first);
  const initial = (await owner.state()).runs.find((run: any) => run.id === first.run);
  assert.ok(initial?.cancelCondition);
  const facts = await owner.why(first.run);
  assert.ok(
    facts.some((fact: any) =>
      fact.changes.some(
        (change: any) => change.table === "run_events" && change.row.event_id === initial.cancelCondition.events[0],
      ),
    ),
  );
  const fence = stopFencePath(stateDirectory, item.id);
  let status = 0;
  let notices = 0;
  let reissued: typeof first;
  const outcome = await stopActiveRuns({
    state: () => owner.state(),
    why: (id) => owner.why(id),
    detail: async () => ({ ...item, status: "COMPLETED" }),
    cancel: async (id, condition) => {
      assert.equal(id, first.run);
      assert.deepEqual(condition, initial.cancelCondition);
      assert.ok(existsSync(fence));
      reissued = (await worker.work(claim)).job;
      assert.equal(reissued.run, first.run);
      const current = (await owner.state()).runs.find((run: any) => run.id === id);
      assert.notEqual(current.cancelCondition.issued, condition.issued);
      try {
        return await owner.cancel(id, condition);
      } catch (error) {
        if (error instanceof HubError) status = error.status;
        throw error;
      }
    },
    notify: async () => {
      notices++;
    },
    stateDirectory,
    rule: "issue-tracker-receive",
    categoryId: "avatar-market",
    memberId: "me",
  });
  assert.deepEqual(outcome, { stopped: [], paused: [item.id] });
  assert.equal(status, 409);
  assert.equal(notices, 0);
  for (const suffix of ["", ".cancelled", ".notified", ".reported"]) assert.equal(existsSync(fence + suffix), false);
  const current = (await owner.state()).runs.find((run: any) => run.id === first.run);
  assert.equal(current.state, "claimed");
  assert.equal(current.stopping, false);
  await worker.result(reissued.run, reissued.token, { outcome: "done", summary: "new claim completed" });
  assert.equal((await owner.state()).runs.find((run: any) => run.id === first.run).state, "done");
});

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
  let cancelRequests = 0;
  let notices = 0;
  const controller = () =>
    stopActiveRuns({
      state: () => owner.state(),
      why: (id) => owner.why(id),
      detail: async () => detail as WorkItem | null,
      cancel: async (id, condition, attempt) => {
        assert.equal(id, run.id);
        assert.deepEqual(condition, run.cancelCondition);
        assert.ok(existsSync(fence), "the durable fence must exist before owner cancellation");
        cancelRequests++;
        await owner.cancel(id, stale ? { ...condition, issued: condition.issued + 1 } : condition, attempt);
        throw new Error("simulated lost cancel response");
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
    await assert.rejects(controller(), /simulated lost cancel response/);
    assert.equal(notices, 0);
    assert.equal(existsSync(`${fence}.cancelled`), false);
    await until(async () => existsSync(exited), Boolean);
    await until(
      async () => (await owner.state()).runs.find((entry: any) => entry.id === run.id),
      (entry: any) => entry?.state === "cancelled",
    );
    assert.equal(readFileSync(exited, "utf8"), "exited");
    assert.deepEqual(await controller(), { stopped: [item.id], paused: [] });
    assert.deepEqual(await controller(), { stopped: [], paused: [] });
    assert.equal(cancelRequests, 2);
    assert.equal(notices, 1);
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
