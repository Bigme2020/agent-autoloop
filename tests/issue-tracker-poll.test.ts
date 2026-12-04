// Failure modes: incomplete pages create a false baseline, old work is dispatched, retries duplicate a job,
// or a changed owner is dispatched without rereading the item and its root.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { poll, type Tracker } from "../examples/recipes/issue-tracker/poll.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";

const pilot = { categoryId: "avatar", memberId: "me" };
const item = (id: string, overrides: Partial<WorkItem> = {}): WorkItem => ({
  id,
  rootId: id,
  parentId: null,
  title: id,
  type: "ITEM",
  categoryId: "avatar",
  ownerId: "other",
  collaborators: [],
  description: "requirements",
  titleDocumentUrl: null,
  status: "TODO",
  deletedAt: null,
  ...overrides,
});

test("complete baseline, later first eligibility and replays use stable events after restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let roots = [item("old", { ownerId: "me" }), item("later")];
    const calls: string[] = [];
    const tracker: Tracker = {
      async search(offset) {
        const root = roots[offset];
        return {
          metadata: { page: { offset, total: roots.length, nextOffset: offset + 1 } },
          data: { items: root ? [root] : [], treeItems: root ? [root, root] : [] },
        };
      },
      async detail(id) {
        calls.push(id);
        return { data: roots.find((row) => row.id === id)! };
      },
    };
    const path = join(dir, "state.json");
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
    roots = [roots[0], item("later", { ownerId: "me" })];
    const first = await poll(tracker, pilot, path);
    assert.deepEqual(
      first.events.map((event) => event.subject),
      ["later"],
    );
    assert.ok(calls.includes("later"));
    assert.deepEqual((await poll(tracker, pilot, path)).events, first.events);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pending work is not replayed after reassignment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let current = item("root");
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [current], treeItems: [current] },
        };
      },
      async detail() {
        return { data: current };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    current = { ...current, ownerId: "me" };
    assert.equal((await poll(tracker, pilot, path)).events.length, 1);
    current = { ...current, ownerId: "other" };
    const before = JSON.parse(readFileSync(path, "utf8"));
    before.attempted = [before.events[0].id];
    writeFileSync(path, JSON.stringify(before));
    assert.equal((await poll(tracker, pilot, path)).blocked, true);
    const state = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(state.quarantined, [state.events[0].id]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a generic detail error is quarantined only after a complete fresh scan confirms the item disappeared", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    let fail = false;
    let searches = 0;
    const tracker: Tracker = {
      async search() {
        searches++;
        const present = !fail || searches === 1;
        return {
          metadata: { page: { offset: 0, total: present ? 1 : 0, nextOffset: null } },
          data: { items: present ? [root] : [], treeItems: present ? [root] : [] },
        };
      },
      async detail() {
        if (fail) throw new Error("MCP tool call failed: tool_error");
        return { data: root };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    await poll(tracker, pilot, path);
    const state = JSON.parse(readFileSync(path, "utf8"));
    state.attempted = [state.events[0].id];
    writeFileSync(path, JSON.stringify(state));
    fail = true;
    searches = 0;
    assert.equal((await poll(tracker, pilot, path)).blocked, true);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).quarantined, [state.events[0].id]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a vanished descendant with a generic detail error quarantines its attempted parent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    const child = item("child", { type: "TASK", rootId: "root", parentId: "root", categoryId: null, ownerId: "other" });
    let fail = false;
    let searches = 0;
    const tracker: Tracker = {
      async search() {
        searches++;
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: !fail || searches === 1 ? [root, child] : [root] },
        };
      },
      async detail(id) {
        if (id === "child" && fail) throw new Error("MCP tool call failed: tool_error");
        return { data: id === "root" ? root : child };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    await poll(tracker, pilot, path);
    const state = JSON.parse(readFileSync(path, "utf8"));
    state.attempted = [state.events[0].id];
    writeFileSync(path, JSON.stringify(state));
    fail = true;
    searches = 0;
    assert.equal((await poll(tracker, pilot, path)).blocked, true);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).quarantined, [state.events[0].id]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reserved child cannot dispatch after moving beneath an excluded group", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    const group = item("group", { type: "TASK", rootId: "root", parentId: "root", ownerId: "other" });
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", ownerId: null });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, group, child] },
        };
      },
      async detail(id) {
        return { data: [root, group, child].find((entry) => entry.id === id)! };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    assert.equal((await poll(tracker, pilot, path)).events.length, 1);
    const state = JSON.parse(readFileSync(path, "utf8"));
    state.accepted.push("root");
    state.events = [];
    writeFileSync(path, JSON.stringify(state));
    child = { ...child, parentId: "group", ownerId: "me" };
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
    child = { ...child, parentId: "root" };
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy attempted parent keeps its recorded child reservation when its send is ambiguous", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    const group = item("group", { type: "TASK", rootId: "root", parentId: "root", ownerId: "other" });
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", ownerId: null });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, group, child] },
        };
      },
      async detail(id) {
        return { data: [root, group, child].find((entry) => entry.id === id)! };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    await poll(tracker, pilot, path);
    const state = JSON.parse(readFileSync(path, "utf8"));
    delete state.reservations;
    state.attempted = [state.events[0].id];
    writeFileSync(path, JSON.stringify(state));
    child = { ...child, parentId: "group", ownerId: "me" };
    const result = await poll(tracker, pilot, path);
    assert.equal(result.blocked, true);
    assert.deepEqual(
      result.events.map((event) => event.subject),
      ["root"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an accepted parent keeps newly eligible covered child work deduplicated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", ownerId: null });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : child };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    const pending = await poll(tracker, pilot, path);
    assert.equal(pending.events.length, 1);
    const state = JSON.parse(readFileSync(path, "utf8"));
    state.accepted.push("root");
    state.events = [];
    writeFileSync(path, JSON.stringify(state));
    child = { ...child, ownerId: "me" };
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an excluded child can be dispatched independently only once after its parent is accepted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", ownerId: "other" });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : child };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    assert.equal((await poll(tracker, pilot, path)).events[0].subject, "root");
    const state = JSON.parse(readFileSync(path, "utf8"));
    state.accepted.push("root");
    state.events = [];
    writeFileSync(path, JSON.stringify(state));
    child = { ...child, ownerId: "me" };
    const dispatch = await poll(tracker, pilot, path);
    assert.deepEqual(
      dispatch.events.map((event) => event.subject),
      ["child"],
    );
    const accepted = JSON.parse(readFileSync(path, "utf8"));
    accepted.accepted.push("child");
    accepted.events = [];
    writeFileSync(path, JSON.stringify(accepted));
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).coverage.root, ["child"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pending parent work is blocked if its descendant scope changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", categoryId: null, ownerId: "other" });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : child };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    assert.equal((await poll(tracker, pilot, path)).events.length, 1);
    child = { ...child, ownerId: "me" };
    const before = JSON.parse(readFileSync(path, "utf8"));
    before.attempted = [before.events[0].id];
    writeFileSync(path, JSON.stringify(before));
    assert.equal((await poll(tracker, pilot, path)).blocked, true);
    const state = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(state.quarantined, [state.events[0].id]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a changed event that was never sent releases its scope for eligible descendants", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", categoryId: null, ownerId: null });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : child };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    assert.equal((await poll(tracker, pilot, path)).events[0].subject, "root");
    child = { ...child, ownerId: "me" };
    const result = await poll(tracker, pilot, path);
    assert.equal(result.blocked, false);
    assert.deepEqual(
      result.events.map((event) => event.subject),
      ["child"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unreadable item does not block other work and is not reread while its question is open", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let roots = [item("blocked"), item("valid")];
    let reads = 0;
    const tracker: Tracker = {
      async search(offset) {
        return {
          metadata: {
            page: { offset, total: roots.length, nextOffset: offset + 1 === roots.length ? null : offset + 1 },
          },
          data: { items: [roots[offset]], treeItems: [roots[offset]] },
        };
      },
      async detail(id) {
        return { data: roots.find((row) => row.id === id)! };
      },
    };
    const assess = async (row: WorkItem) => {
      if (row.id === "blocked") {
        reads++;
        return "unknown" as const;
      }
      return "yes" as const;
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path, assess);
    roots = roots.map((row) => ({ ...row, ownerId: "me" }));
    const first = await poll(tracker, pilot, path, assess);
    assert.equal(first.blocked, true);
    assert.deepEqual(
      first.events.map((event) => event.subject),
      ["valid"],
    );
    const before = reads;
    const next = await poll(tracker, pilot, path, assess, true);
    assert.equal(reads, before);
    assert.deepEqual(
      next.events.map((event) => event.subject),
      ["valid"],
    );
    roots = roots.map((row) => (row.id === "blocked" ? { ...row, ownerId: "other" } : row));
    await poll(tracker, pilot, path, assess, true);
    roots = roots.map((row) => (row.id === "blocked" ? { ...row, ownerId: "me" } : row));
    await poll(tracker, pilot, path, assess, true);
    assert.equal(reads, before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unknown baseline qualification is resolved before later eligibility can dispatch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    const root = item("root", { ownerId: "me", description: "", titleDocumentUrl: "https://example.com/doc" });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
          data: { items: [root], treeItems: [root] },
        };
      },
      async detail() {
        return { data: root };
      },
    };
    const path = join(dir, "state.json");
    assert.deepEqual((await poll(tracker, pilot, path, async () => "unknown")).events, []);
    assert.deepEqual((await poll(tracker, pilot, path, async () => "no")).events, []);
    assert.deepEqual(
      (await poll(tracker, pilot, path, async () => "yes")).events.map((event) => event.subject),
      ["root"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a qualified child can use explicit requirements from its parent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    const root = item("root", { description: "Preview: render the selected avatar" });
    let child = item("child", {
      type: "TASK",
      rootId: "root",
      parentId: "root",
      ownerId: "other",
      categoryId: null,
      description: "",
    });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : child };
      },
    };
    const assess = async (candidate: WorkItem, parents: WorkItem[]): Promise<"yes" | "no" | "unknown"> =>
      candidate.id === "child" && parents[0]?.description.includes("Preview: render") ? "yes" : "no";
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path, assess);
    child = { ...child, ownerId: "me" };
    assert.deepEqual(
      (await poll(tracker, pilot, path, assess)).events.map((event) => event.subject),
      ["child"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accepted descendants prevent later overlapping parent dispatch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root", { ownerId: "other" });
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", ownerId: "other", categoryId: null });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : child };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    child = { ...child, ownerId: "me" };
    assert.deepEqual(
      (await poll(tracker, pilot, path)).events.map((event) => event.subject),
      ["child"],
    );
    const acknowledged = JSON.parse(readFileSync(path, "utf8"));
    acknowledged.accepted.push("child");
    acknowledged.events = [];
    writeFileSync(path, JSON.stringify(acknowledged));
    root = { ...root, ownerId: "me" };
    child = { ...child, status: "COMPLETED" };
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a child newly eligible in detail blocks its parent until the next complete scan", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    let liveChild = item("child", {
      type: "TASK",
      rootId: "root",
      parentId: "root",
      categoryId: null,
      ownerId: "other",
    });
    const staleChild = liveChild;
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, staleChild] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : liveChild };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    liveChild = { ...liveChild, ownerId: "me" };
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a parent dispatch records coworker exclusions and unassigned work for confirmation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    const other = item("other", { type: "TASK", rootId: "root", parentId: "root", categoryId: null, ownerId: "other" });
    const open = item("open", { type: "TASK", rootId: "root", parentId: "root", categoryId: null, ownerId: null });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
          data: { items: [root], treeItems: [root, other, open] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : id === "other" ? other : open };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    const event = (await poll(tracker, pilot, path)).events[0];
    assert.deepEqual(JSON.parse(event.detail), {
      id: "root",
      title: "root",
      excluded: ["other"],
      unassigned: ["open"],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a parent excludes a coworker's child from its covered range", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    let root = item("root");
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", categoryId: null, ownerId: "other" });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id) {
        return { data: id === "root" ? root : child };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    root = { ...root, ownerId: "me" };
    assert.deepEqual(
      (await poll(tracker, pilot, path)).events.map((event) => event.subject),
      ["root"],
    );
    const acknowledged = JSON.parse(readFileSync(path, "utf8"));
    acknowledged.accepted.push("root");
    acknowledged.events = [];
    writeFileSync(path, JSON.stringify(acknowledged));
    child = { ...child, ownerId: "me" };
    assert.deepEqual(
      (await poll(tracker, pilot, path)).events.map((event) => event.subject),
      ["child"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing root cannot silently establish an incomplete baseline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    const orphan = item("orphan", { type: "TASK", rootId: "missing", parentId: "missing", ownerId: "me" });
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
          data: { items: [orphan], treeItems: [orphan] },
        };
      },
      async detail() {
        return { data: orphan };
      },
    };
    await assert.rejects(poll(tracker, pilot, join(dir, "state.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an incomplete first scan is not persisted as a baseline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 2, nextOffset: 2 } },
          data: { items: [item("one")], treeItems: [] },
        };
      },
      async detail() {
        throw new Error("unexpected");
      },
    };
    await assert.rejects(poll(tracker, pilot, join(dir, "state.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rechecks ancestor and item before dispatch and does not accept stale assignment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-poll-"));
  try {
    const root = item("root");
    let child = item("child", { type: "TASK", rootId: "root", parentId: "root", ownerId: "other", categoryId: null });
    const calls: string[] = [];
    const tracker: Tracker = {
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
      async detail(id) {
        calls.push(id);
        return { data: id === "root" ? root : { ...child, ownerId: "other" } };
      },
    };
    const path = join(dir, "state.json");
    await poll(tracker, pilot, path);
    child = { ...child, ownerId: "me" };
    assert.deepEqual((await poll(tracker, pilot, path)).events, []);
    assert.deepEqual(new Set(calls), new Set(["root", "child"]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
