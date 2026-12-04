// Failure modes: a child qualified by its parent PRD reaches alignment without that source; a reserved self-owned child loses its materials when it no longer qualifies for independent dispatch.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { receive } from "../examples/recipes/issue-tracker/receive.ts";
import { materialsChanged } from "../examples/recipes/issue-tracker/material-comparison.ts";
import { workspaceStateDir } from "../examples/recipes/issue-tracker/workspace.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";

test("a child receives its freshly rechecked parent PRD as data", async () => {
  const home = mkdtempSync(join(tmpdir(), "issue-parent-prd-"));
  try {
    const repo = join(home, "hasaki");
    execFileSync("git", ["init", "-b", "master", repo]);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(repo, "file"), "base");
    git("add", "file");
    git("commit", "-m", "base");
    execFileSync("git", ["clone", "--bare", repo, join(home, "remote.git")]);
    git("remote", "add", "origin", join(home, "remote.git"));
    const parent: WorkItem & { treeVersion: number } = {
      id: "root",
      rootId: "root",
      parentId: null,
      title: "Parent",
      type: "ITEM",
      categoryId: "avatar",
      ownerId: "other",
      collaborators: [],
      description: "Avatar preview must show the selected frame.",
      titleDocumentUrl: "https://example.invalid/prd",
      status: "TODO",
      deletedAt: null,
      treeVersion: 4,
    };
    const child: WorkItem = {
      ...parent,
      id: "child",
      parentId: "root",
      title: "Preview",
      type: "TASK",
      categoryId: null,
      ownerId: "me",
      description: "",
      titleDocumentUrl: null,
    };
    const tracker = {
      async detail(id: string) {
        return { data: id === "root" ? parent : child };
      },
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [parent], treeItems: [parent, child] },
        };
      },
    };
    const context = {
      events: [
        {
          source: "issue-tracker",
          type: "issue.ready",
          detail: JSON.stringify({ id: "child", excluded: [], unassigned: [] }),
        },
      ],
      answers: [],
    };
    const deps = {
      async read() {
        return "";
      },
      async classify() {
        return {
          result: "covered",
          childId: "child",
          sourceId: "root",
          excerpt: "Avatar preview must show the selected frame.",
        };
      },
    };
    const result = await receive(context, { repo, categoryId: "avatar", memberId: "me" }, tracker, deps);
    assert.equal(result.materials.parents[0].description, parent.description);
    assert.equal(result.materials.parents[0].titleDocumentUrl, parent.titleDocumentUrl);

    parent.ownerId = "me";
    child.ownerId = null;
    child.description = "Selected frame remains visible.";
    child.titleDocumentUrl = "https://example.invalid/child-prd";
    let document = "Acceptance: selected frame is visible.";
    const parentContext = {
      events: [
        {
          source: "issue-tracker",
          type: "issue.ready",
          detail: JSON.stringify({ id: "root", excluded: [], unassigned: ["child"] }),
        },
      ],
      answers: [],
    };
    const childDeps = {
      ...deps,
      async read(url: string) {
        return url === child.titleDocumentUrl ? document : "";
      },
    };
    const first = await receive(parentContext, { repo, categoryId: "avatar", memberId: "me" }, tracker, childDeps);
    assert.equal(first.materials.children[0].description, child.description);
    assert.equal(first.materials.documents.find((entry) => entry.url === child.titleDocumentUrl)?.text, document);
    document = "Acceptance: all frames are visible.";
    const second = await receive(parentContext, { repo, categoryId: "avatar", memberId: "me" }, tracker, childDeps);
    assert.equal(materialsChanged(first.materials, second.materials), true);

    writeFileSync(
      join(workspaceStateDir(repo), `${createHash("sha256").update("root").digest("hex")}.agreement-current.json`),
      "{}",
    );
    child.ownerId = "me";
    const assigned = await receive(parentContext, { repo, categoryId: "avatar", memberId: "me" }, tracker, childDeps);
    assert.equal(assigned.materials.children[0]?.description, child.description);
    const snapshot = structuredClone(assigned.materials);
    child.description = "Acceptance changed after confirmation.";
    const changed = await receive(parentContext, { repo, categoryId: "avatar", memberId: "me" }, tracker, childDeps);
    assert.equal(materialsChanged(snapshot, changed.materials), true);

    child.description = "";
    child.titleDocumentUrl = null;
    const notCovered = {
      ...childDeps,
      async classify() {
        return { result: "not-covered", childId: "child", sourceId: "root" };
      },
    };
    const reserved = await receive(parentContext, { repo, categoryId: "avatar", memberId: "me" }, tracker, notCovered);
    assert.deepEqual(reserved.materials.eligibleChildren, []);
    assert.equal(reserved.materials.children[0]?.id, "child");
    child.description = "New requirement";
    const reservedChanged = await receive(
      parentContext,
      { repo, categoryId: "avatar", memberId: "me" },
      tracker,
      notCovered,
    );
    assert.equal(materialsChanged(reserved.materials, reservedChanged.materials), true);

    child.ownerId = null;
    child.status = "COMPLETED";
    const excludedContext = {
      ...parentContext,
      events: [
        { ...parentContext.events[0], detail: JSON.stringify({ id: "root", excluded: ["child"], unassigned: [] }) },
      ],
    };
    child.ownerId = "colleague";
    child.status = "TODO";
    const excluded = await receive(excludedContext, { repo, categoryId: "avatar", memberId: "me" }, tracker, childDeps);
    assert.deepEqual(excluded.scopeExpansion, []);
    child.ownerId = null;
    child.status = "COMPLETED";
    const terminal = await receive(excludedContext, { repo, categoryId: "avatar", memberId: "me" }, tracker, childDeps);
    assert.deepEqual(terminal.scopeExpansion, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
