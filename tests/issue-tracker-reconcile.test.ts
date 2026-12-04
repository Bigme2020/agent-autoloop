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
