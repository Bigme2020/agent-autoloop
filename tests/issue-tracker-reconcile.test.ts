// Failure modes: ambiguous delivery is silently discarded, overlapping work is reissued, or reconciliation races collection.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reconcile } from "../examples/recipes/issue-tracker/reconcile.ts";
import { poll } from "../examples/recipes/issue-tracker/poll.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";

for (const outcome of ["delivered", "unsent"] as const) {
  test(`reconcile ${outcome} requires a quarantined attempt and is safe to retry`, () => {
    const dir = mkdtempSync(join(tmpdir(), "issue-reconcile-"));
    try {
      const path = join(dir, "issue-tracker-state.json");
      const event = { id: "stable", detail: JSON.stringify({ id: "parent" }) };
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
          quarantined: ["stable"],
        }),
      );
      reconcile(path, "stable", outcome);
      const result = JSON.parse(readFileSync(path, "utf8"));
      assert.deepEqual(result.events, []);
      assert.deepEqual(result.accepted, outcome === "delivered" ? ["parent"] : []);
      assert.equal(Object.hasOwn(result.ancestry, "parent"), outcome === "delivered");
      assert.equal(Object.hasOwn(result.coverage, "parent"), outcome === "delivered");
      reconcile(path, "stable", outcome);
      assert.throws(() => reconcile(path, "stable", outcome === "unsent" ? "delivered" : "unsent"));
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
        quarantined: ["stable"],
      }),
    );
    reconcile(path, "stable", "unsent");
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
    assert.throws(() => reconcile(path, "unknown", "unsent"));
    mkdirSync(join(dir, ".issue-tracker-lock"));
    assert.throws(() => reconcile(path, "unknown", "unsent"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
