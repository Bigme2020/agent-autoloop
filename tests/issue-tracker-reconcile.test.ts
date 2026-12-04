// Failure modes: ambiguous delivery is silently discarded, overlapping work is reissued, or reconciliation races collection.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reconcile } from "../examples/recipes/issue-tracker/reconcile.ts";
import * as reconciliation from "../examples/recipes/issue-tracker/reconcile.ts";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { publishPending } from "../examples/recipes/issue-tracker/publish.ts";
import { poll } from "../examples/recipes/issue-tracker/poll.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
import { setup } from "./helpers.ts";
import type { Fact } from "../kernel/evolve.ts";

const hubHome = setup("issue-import-hub");
const rulesPath = join(hubHome, "rules.json");
writeFileSync(
  rulesPath,
  JSON.stringify({
    sources: { "issue-tracker": { name: "fixture" } },
    agents: { receiver: { name: "receiver", worker: "local", use: "command", command: ["true"] } },
    channels: {},
    rules: [{ name: "pilot", when: { source: "issue-tracker", types: ["issue.ready"] }, to: "receiver", cwd: "/tmp" }],
  }),
);
process.env.AGENT_AUTOLOOP_RULES = rulesPath;

test("imports full owner stream facts for new and already queued runs and rejects inconsistent route proof atomically", async () => {
  const hub = await import("../host/runtime.ts");
  const { makeHandler } = await import("../host/server.ts");
  const runtime = makeHandler("test");
  const source = hub.addKey("source", "issue-tracker");
  const owner = hub.addKey("owner", "owner");
  const path = join(hubHome, "state.json");
  const initial = { accepted: ["parent", "second"], ancestry: {}, coverage: {}, events: [] };
  writeFileSync(path, JSON.stringify(initial));
  const facts: Fact[] = [];
  try {
    for (const id of initial.accepted) {
      const before = hub.getView().seq;
      const response = await runtime.handle(
        new Request("http://local/v1/events", {
          method: "POST",
          headers: { authorization: `Bearer ${source}` },
          body: JSON.stringify({
            id: createHash("sha256").update(`issue-tracker:${id}`).digest("hex"),
            type: "issue.ready",
            subject: "same",
            detail: JSON.stringify({ id, unassigned: [`${id}-child`] }),
          }),
        }),
      );
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).routed, ["pilot"]);
      const stream = await runtime.handle(
        new Request(`http://local/v1/stream?after=${before}`, { headers: { authorization: `Bearer ${owner}` } }),
      );
      const reader = stream.body!.getReader();
      const text = new TextDecoder().decode((await reader.read()).value);
      await reader.cancel();
      const data = text.match(/^data: (.+)$/m);
      assert.ok(data);
      facts.push(JSON.parse(data[1]));
    }
    assert.ok(facts.every((fact) => fact.changes.some((change: { table: string }) => change.table === "run_events")));
    assert.equal(
      facts[1].changes.some((change: { table: string }) => change.table === "runs"),
      false,
    );
    const link = facts[0].changes.find((change: { table: string }) => change.table === "run_events")!;
    const secondLink = facts[1].changes.find((change: { table: string }) => change.table === "run_events")!;
    assert.equal(secondLink.row!.run_id, link.row!.run_id);
    const secondEvent = facts[1].changes.find((change: { table: string }) => change.table === "events")!;
    const badSecond = {
      ...facts[1],
      changes: facts[1].changes.map((change) =>
        change === secondEvent ? { ...secondEvent, row: { ...secondEvent.row, routed: '["other"]' } } : change,
      ),
    };
    assert.throws(() => reconciliation.importReservations(path, [facts[0], badSecond]));
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), initial);
    const event = facts[0].changes.find((change: { table: string }) => change.table === "events")!;
    const run = facts[0].changes.find((change: { table: string }) => change.table === "runs")!;
    const invalid = [
      { ...facts[0], type: "event" },
      { ...facts[0], changes: facts[0].changes.filter((change) => change.table !== "runs") },
      {
        ...facts[0],
        changes: facts[0].changes.map((change) =>
          change === run ? { ...run, row: { ...run.row, rule: "other" } } : change,
        ),
      },
      {
        ...facts[0],
        changes: facts[0].changes.map((change) =>
          change === event ? { ...event, row: { ...event.row, routed: '["pilot","other"]' } } : change,
        ),
      },
      { ...facts[0], changes: facts[0].changes.filter((change: { table: string }) => change.table !== "run_events") },
      {
        ...facts[0],
        changes: facts[0].changes.map((change: { table: string }) =>
          change === link ? { ...link, key: "999:999" } : change,
        ),
      },
      {
        ...facts[0],
        changes: facts[0].changes.map((change: { table: string }) =>
          change === link ? { ...link, row: { ...link.row, event_id: 999 } } : change,
        ),
      },
    ];
    for (const bad of invalid) {
      assert.throws(() => reconciliation.importReservations(path, [bad, facts[1]]));
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), initial);
    }
    reconciliation.importReservations(path, facts);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).reservations, {
      parent: ["parent-child"],
      second: ["second-child"],
    });
  } finally {
    runtime.close();
    hub.db.close();
  }
});

for (const outcome of ["delivered", "unsent"] as const) {
  test(`reconcile ${outcome} requires a quarantined attempt and is safe to retry`, () => {
    const dir = mkdtempSync(join(tmpdir(), "issue-reconcile-"));
    try {
      const path = join(dir, "issue-tracker-state.json");
      const event = { id: "stable", detail: JSON.stringify({ id: "parent", unassigned: ["child"] }) };
      writeFileSync(
        path,
        JSON.stringify({
          baseline: [],
          pending: [],
          accepted: [],
          ancestry: { parent: [] },
          coverage: { parent: [] },
          events: [event],
          attempted: ["stable"],
          attempts: { stable: 1 },
          quarantined: ["stable"],
        }),
      );
      reconcile(path, "stable", 1, outcome);
      const result = JSON.parse(readFileSync(path, "utf8"));
      assert.deepEqual(result.events, []);
      assert.deepEqual(result.accepted, outcome === "delivered" ? ["parent"] : []);
      assert.equal(Object.hasOwn(result.ancestry, "parent"), outcome === "delivered");
      assert.equal(Object.hasOwn(result.coverage, "parent"), outcome === "delivered");
      assert.deepEqual(result.reservations?.parent, outcome === "delivered" ? ["child"] : undefined);
      reconcile(path, "stable", 1, outcome);
      assert.throws(() => reconcile(path, "stable", 1, outcome === "unsent" ? "delivered" : "unsent"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("confirmed unsent releases scope only to work currently eligible", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-reconcile-"));
  try {
    const path = join(dir, "issue-tracker-state.json");
    const root: WorkItem = {
      id: "parent",
      rootId: "parent",
      parentId: null,
      title: "parent",
      type: "ITEM",
      categoryId: "avatar",
      ownerId: "other",
      collaborators: [],
      description: "requirements",
      titleDocumentUrl: null,
      status: "TODO",
      deletedAt: null,
    };
    const child: WorkItem = {
      ...root,
      id: "child",
      rootId: "parent",
      parentId: "parent",
      type: "TASK",
      categoryId: null,
      ownerId: "me",
    };
    writeFileSync(
      path,
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: [],
        ancestry: { parent: [] },
        coverage: { parent: [] },
        events: [{ id: "stable", detail: JSON.stringify({ id: "parent" }) }],
        attempted: ["stable"],
        attempts: { stable: 1 },
        quarantined: ["stable"],
      }),
    );
    reconcile(path, "stable", 1, "unsent");
    const tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id: string) {
        return { data: id === "parent" ? root : child };
      },
    };
    const result = await poll(tracker, { categoryId: "avatar", memberId: "me" }, path);
    assert.deepEqual(
      result.events.map((event) => event.subject),
      ["child"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second ambiguous attempt has its own decision and rejects a stale retry", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-reconcile-"));
  try {
    const path = join(dir, "issue-tracker-state.json");
    const event = { id: "stable", detail: JSON.stringify({ id: "parent" }) };
    writeFileSync(
      path,
      JSON.stringify({
        accepted: [],
        ancestry: { parent: [] },
        coverage: { parent: [] },
        events: [event],
        attempted: ["stable"],
        attempts: { stable: 1 },
        quarantined: ["stable"],
      }),
    );
    reconcile(path, "stable", 1, "unsent");
    const next = JSON.parse(readFileSync(path, "utf8"));
    next.events = [event];
    next.ancestry.parent = [];
    next.coverage.parent = [];
    next.attempted = ["stable"];
    next.attempts.stable = 2;
    next.quarantined = ["stable"];
    writeFileSync(path, JSON.stringify(next));
    assert.throws(() => reconcile(path, "stable", 1, "unsent"));
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).events, [event]);
    reconcile(path, "stable", 2, "delivered");
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).accepted, ["parent"]);
    reconcile(path, "stable", 2, "delivered");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy accepted scope holds dispatch until routed owner evidence restores reservations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-legacy-"));
  try {
    const path = join(dir, "issue-tracker-state.json");
    const root: WorkItem = {
      id: "parent",
      rootId: "parent",
      parentId: null,
      title: "parent",
      type: "ITEM",
      categoryId: "avatar",
      ownerId: "me",
      collaborators: [],
      description: "requirements",
      titleDocumentUrl: null,
      status: "TODO",
      deletedAt: null,
    };
    const group: WorkItem = { ...root, id: "group", parentId: "parent", type: "TASK", ownerId: "other" };
    let child: WorkItem = { ...root, id: "child", parentId: "group", type: "TASK" };
    const tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, group, child] },
        };
      },
      async detail(id: string) {
        return { data: [root, group, child].find((item) => item.id === id)! };
      },
    };
    writeFileSync(
      path,
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: ["parent"],
        ancestry: { parent: [] },
        coverage: { parent: ["group"] },
        events: [],
      }),
    );
    const held = await poll(tracker, { categoryId: "avatar", memberId: "me" }, path);
    assert.equal(held.blocked, true);
    assert.deepEqual(held.events, []);
    const key = createHash("sha256").update("issue-tracker:parent").digest("hex");
    const fact = {
      version: 1,
      seq: 1,
      at: 0,
      type: "ingest",
      changes: [
        {
          table: "events",
          key: "1",
          row: {
            id: 1,
            source: "issue-tracker",
            key,
            type: "issue.ready",
            subject: "parent",
            summary: "工作项首次符合接单条件",
            link: "",
            hops: 0,
            received_at: "1970-01-01T00:00:00.000Z",
            routed: '["pilot"]',
            detail: JSON.stringify({ id: "parent", unassigned: ["child"] }),
          },
        },
        { table: "runs", key: "1", row: { id: 1, rule: "pilot" } },
        { table: "run_events", key: "1:1", row: { run_id: 1, event_id: 1 } },
      ],
    };
    reconciliation.importReservations(path, [fact]);
    assert.equal((await poll(tracker, { categoryId: "avatar", memberId: "me" }, path)).blocked, false);
    assert.deepEqual((await poll(tracker, { categoryId: "avatar", memberId: "me" }, path)).events, []);
    child = { ...child, parentId: "parent" };
    assert.deepEqual((await poll(tracker, { categoryId: "avatar", memberId: "me" }, path)).events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy import requires complete routed matching facts, preserves reservations and accepts empty lists", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-import-"));
  try {
    const path = join(dir, "state.json");
    const initial = {
      accepted: ["parent", "empty", "preserved"],
      ancestry: {},
      coverage: {},
      reservations: { preserved: ["keep"] },
      events: [],
    };
    const fact = (id: string, children: string[]) => ({
      version: 1,
      seq: 1,
      at: 0,
      type: "ingest",
      changes: [
        {
          table: "events",
          key: "1",
          row: {
            id: 1,
            source: "issue-tracker",
            key: createHash("sha256").update(`issue-tracker:${id}`).digest("hex"),
            type: "issue.ready",
            subject: id,
            summary: "工作项首次符合接单条件",
            link: "",
            hops: 0,
            received_at: "1970-01-01T00:00:00.000Z",
            routed: '["pilot"]',
            detail: JSON.stringify({ id, unassigned: children }),
          },
        },
        { table: "runs", key: "1", row: { id: 1, rule: "pilot" } },
        { table: "run_events", key: "1:1", row: { run_id: 1, event_id: 1 } },
      ],
    });
    const valid = fact("parent", ["child"]);
    const empty = fact("empty", []);
    const badRows = [
      { ...valid.changes[0].row, id: 2 },
      { ...valid.changes[0].row, source: "other" },
      { ...valid.changes[0].row, key: "wrong" },
      { ...valid.changes[0].row, type: "other" },
      { ...valid.changes[0].row, routed: "[]" },
      { ...valid.changes[0].row, detail: JSON.stringify({ id: "wrong", unassigned: ["child"] }) },
      { ...valid.changes[0].row, detail: JSON.stringify({ id: "parent" }) },
      { ...valid.changes[0].row, detail: JSON.stringify({ id: "parent", unassigned: [""] }) },
      { ...valid.changes[0].row, detail: JSON.stringify({ id: "parent", unassigned: ["child", "child"] }) },
    ];
    writeFileSync(path, JSON.stringify(initial));
    for (const row of badRows) {
      assert.throws(() =>
        reconciliation.importReservations(path, [{ ...valid, changes: [{ ...valid.changes[0], row }] }, empty]),
      );
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), initial);
    }
    assert.throws(() =>
      reconciliation.importReservations(path, [
        { ...valid, changes: [{ table: "events", row: valid.changes[0].row }] },
        empty,
      ]),
    );
    assert.throws(() =>
      reconciliation.importReservations(path, [{ ...valid, changes: [{ ...valid.changes[0], key: "2" }] }, empty]),
    );
    assert.throws(() => reconciliation.importReservations(path, [valid]));
    assert.throws(() => reconciliation.importReservations(path, [valid, empty, fact("parent", ["other"])]));
    assert.throws(() => reconciliation.importReservations(path, [valid, empty, fact("preserved", [])]));
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), initial);
    mkdirSync(join(dir, ".issue-tracker-lock"));
    assert.throws(() => reconciliation.importReservations(path, [valid, empty]));
    rmSync(join(dir, ".issue-tracker-lock"), { recursive: true });
    reconciliation.importReservations(path, [valid, empty]);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).reservations, {
      preserved: ["keep"],
      parent: ["child"],
      empty: [],
    });
    reconciliation.importReservations(path, [valid, empty]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("restored reservations gate queued children and retain ambiguous sends while unrelated work publishes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-restored-"));
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    seen.push(JSON.parse(Buffer.concat(chunks).toString()).subject);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ event: 1, duplicate: false, routed: ["pilot"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const path = join(dir, "state.json");
    const root: WorkItem = {
      id: "parent",
      rootId: "parent",
      parentId: null,
      title: "parent",
      type: "ITEM",
      categoryId: "avatar",
      ownerId: "other",
      collaborators: [],
      description: "requirements",
      titleDocumentUrl: null,
      status: "TODO",
      deletedAt: null,
    };
    const group: WorkItem = { ...root, id: "group", parentId: "parent", type: "TASK" };
    const children: WorkItem[] = ["unsent", "ambiguous", "unrelated"].map((id) => ({
      ...root,
      id,
      parentId: "group",
      type: "TASK",
      ownerId: "me",
    }));
    const items = [root, group, ...children];
    const tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: items },
        };
      },
      async detail(id: string) {
        return { data: items.find((item) => item.id === id)! };
      },
    };
    writeFileSync(
      path,
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: ["parent"],
        ancestry: { parent: [] },
        coverage: { parent: ["group"] },
        reservations: { parent: [] },
        events: [],
        attempted: [],
      }),
    );
    const queued = await poll(tracker, { categoryId: "avatar", memberId: "me" }, path);
    assert.deepEqual(queued.events.map((event) => event.subject).sort(), ["ambiguous", "unrelated", "unsent"]);
    const state = JSON.parse(readFileSync(path, "utf8"));
    const ambiguous = queued.events.find((event) => event.subject === "ambiguous")!;
    state.attempted = [ambiguous.id];
    state.attempts = { [ambiguous.id]: 1 };
    delete state.reservations.parent;
    writeFileSync(path, JSON.stringify(state));
    const key = createHash("sha256").update("issue-tracker:parent").digest("hex");
    reconciliation.importReservations(path, [
      {
        version: 1,
        seq: 1,
        at: 0,
        type: "ingest",
        changes: [
          {
            table: "events",
            key: "1",
            row: {
              id: 1,
              source: "issue-tracker",
              key,
              type: "issue.ready",
              subject: "parent",
              summary: "工作项首次符合接单条件",
              link: "",
              hops: 0,
              received_at: "1970-01-01T00:00:00.000Z",
              routed: '["pilot"]',
              detail: JSON.stringify({ id: "parent", unassigned: ["unsent", "ambiguous"] }),
            },
          },
          { table: "runs", key: "1", row: { id: 1, rule: "pilot" } },
          { table: "run_events", key: "1:1", row: { run_id: 1, event_id: 1 } },
        ],
      },
    ]);
    const checked = await poll(tracker, { categoryId: "avatar", memberId: "me" }, path);
    assert.equal(checked.blocked, true);
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await publishPending(`http://127.0.0.1:${address.port}`, "fake", path);
    assert.deepEqual(seen, ["unrelated"]);
    const after = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(after.events, [ambiguous]);
    assert.deepEqual(after.attempted, [ambiguous.id]);
    assert.deepEqual(after.quarantined, [ambiguous.id]);
    assert.deepEqual(after.reservations.parent, ["unsent", "ambiguous"]);
    assert.equal(Object.hasOwn(after.ancestry, "unsent"), false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects an active collector and an unconfirmed event", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-reconcile-"));
  try {
    const path = join(dir, "issue-tracker-state.json");
    writeFileSync(
      path,
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: [],
        ancestry: {},
        coverage: {},
        events: [],
        attempted: [],
        quarantined: [],
      }),
    );
    assert.throws(() => reconcile(path, "unknown", 1, "unsent"));
    mkdirSync(join(dir, ".issue-tracker-lock"));
    assert.throws(() => reconcile(path, "unknown", 1, "unsent"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
