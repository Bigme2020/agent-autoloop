// Failure modes: unknown tracker identity or ancestry cancels work; an event-text identity stops a different run; cancellation precedes the durable fence; replay sends duplicate notice; a concurrent commit crosses a confirmed stop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { stopActiveRuns, type StopActiveDependencies } from "../examples/recipes/issue-tracker/stop-active.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";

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
const run = {
  id: 41,
  state: "claimed",
  rule: "issue-tracker-receive",
  events: [
    {
      source: "issue-tracker",
      type: "issue.ready",
      id: 78,
      detail: JSON.stringify({ id: item.id, excluded: [], unassigned: [] }),
    },
  ],
};
function deps(directory: string, detail: (id: string) => Promise<WorkItem | null>, cancel = async () => {}) {
  const calls: string[] = [];
  const fence = join(directory, `${createHash("sha256").update(item.id).digest("hex")}.stopped.json`);
  const dependencies: StopActiveDependencies = {
    async state() {
      return { runs: [run] };
    },
    async why(id) {
      assert.equal(id, run.id);
      return [
        {
          changes: [
            { table: "events", key: "78", row: run.events[0] },
            { table: "runs", key: "41", row: run },
          ],
        },
      ];
    },
    detail,
    async cancel(id) {
      assert.doesNotThrow(() => readFileSync(fence), "fence must be durable before cancellation");
      calls.push(`cancel:${id}`);
      await cancel();
    },
    notify(id, title) {
      calls.push(`notice:${id}:${title}`);
    },
    stateDirectory: directory,
    rule: "issue-tracker-receive",
    categoryId: "avatar-market",
    memberId: "me",
  };
  return { dependencies, calls };
}

test("confirmed ineligibility fences the exact run before cancellation and sends one notice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-active-"));
  try {
    const { dependencies, calls } = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: ["A-13"], paused: [] });
    const marker = join(dir, `${createHash("sha256").update(item.id).digest("hex")}.stopped.json`);
    assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), { id: "A-13", title: "Avatar", run: 41 });
    assert.deepEqual(calls, ["cancel:41", "notice:A-13:Avatar"]);
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [] });
    assert.deepEqual(calls, ["cancel:41", "notice:A-13:Avatar"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unknown or still-eligible tracker results never fence or cancel", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-unknown-"));
  try {
    const unknown = deps(dir, async () => null);
    assert.deepEqual(await stopActiveRuns(unknown.dependencies), { stopped: [], paused: ["A-13"] });
    assert.deepEqual(unknown.calls, []);
    const eligible = deps(dir, async () => item);
    assert.deepEqual(await stopActiveRuns(eligible.dependencies), { stopped: [], paused: [] });
    assert.deepEqual(eligible.calls, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("incomplete or incoherent ancestry pauses without fencing, cancelling, or notifying", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-ancestry-"));
  try {
    const child: WorkItem = { ...item, rootId: "A-13-root", parentId: null, type: "TASK" };
    const parent: WorkItem = { ...child, id: "A-13-parent", parentId: null, type: "WORKGROUP" };
    for (const detail of [
      async (id: string) => (id === item.id ? child : null),
      async (id: string) => (id === item.id ? { ...child, parentId: parent.id } : id === parent.id ? parent : null),
      async () => ({ ...item, type: "TASK" as const }),
      async () => ({ ...item, type: "WORKGROUP" as const }),
    ]) {
      const unknown = deps(dir, detail);
      assert.deepEqual(await stopActiveRuns(unknown.dependencies), { stopped: [], paused: ["A-13"] });
      assert.deepEqual(unknown.calls, []);
      assert.equal(existsSync(join(dir, `${createHash("sha256").update("A-13").digest("hex")}.stopped.json`)), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an authenticated root category change remains confirmed ineligibility", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-root-category-"));
  try {
    const changedCategory = { ...item, categoryId: "different-category" };
    const { dependencies, calls } = deps(dir, async () => changedCategory);
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: ["A-13"], paused: [] });
    assert.deepEqual(calls, ["cancel:41", "notice:A-13:Avatar"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ambiguous binding and owner API failure cannot stop a different run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-ambiguous-"));
  try {
    const ambiguous = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    ambiguous.dependencies.why = async () => [
      {
        changes: [
          {
            table: "events",
            key: "78",
            row: { ...run.events[0], detail: JSON.stringify({ id: "A-OTHER", excluded: [], unassigned: [] }) },
          },
          { table: "runs", key: "41", row: run },
        ],
      },
    ];
    assert.deepEqual(await stopActiveRuns(ambiguous.dependencies), { stopped: [], paused: ["A-13"] });
    assert.deepEqual(ambiguous.calls, []);
    const failure = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    failure.dependencies.cancel = async () => {
      throw new Error("offline");
    };
    await assert.rejects(stopActiveRuns(failure.dependencies), /offline/);
    assert.equal(failure.calls.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
