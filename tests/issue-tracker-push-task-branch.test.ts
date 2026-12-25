// Prevent publishing a different commit, a stopped item, or anything beyond the requested branch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { executeWorkItemOperation } from "../examples/recipes/issue-tracker/push-task-branch.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("pushes only the locally delivered commit and reports repeats, stale requests, and stops", () => {
  const root = mkdtempSync(join(tmpdir(), "item-push-"));
  try {
    const repo = join(root, "repo"),
      remote = join(root, "remote.git"),
      worktree = join(root, "worktree");
    mkdirSync(repo);
    git(root, "init", "--bare", remote);
    git(repo, "init");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "config", "user.name", "Tester");
    git(repo, "config", "user.email", "test@example.test");
    writeFileSync(join(repo, "a"), "one");
    git(repo, "add", "a");
    git(repo, "commit", "-m", "base");
    git(repo, "worktree", "add", "-b", "feature/jy/item-test", worktree);
    const head = git(worktree, "rev-parse", "HEAD");
    writeFileSync(join(worktree, "a"), "two");
    git(worktree, "add", "a");
    const tree = git(worktree, "write-tree"),
      receipt = "done\n";
    const hash = createHash("sha256").update(receipt).digest("hex");
    const commit = git(worktree, "commit-tree", tree, "-p", head, "-m", `Complete item\n\nReceipt-SHA256: ${hash}`);
    git(worktree, "update-ref", "refs/heads/feature/jy/item-test", commit, head);
    writeFileSync(join(repo, ".git", "hooks", "pre-push"), `#!/bin/sh\ntouch '${join(root, "hook-ran")}'\n`, {
      mode: 0o755,
    });
    const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
    mkdirSync(join(stateDirectory, "commit-intents"), { recursive: true });
    writeFileSync(
      join(stateDirectory, "commit-intents", `${"a".repeat(64)}.json`),
      JSON.stringify({
        itemId: "item",
        project: "demo",
        path: worktree,
        ref: "refs/heads/feature/jy/item-test",
        head,
        tree,
        commit,
        receipt,
        installed: commit,
      }),
    );
    const trusted = { stateDirectory, gitCommonDirectory: join(repo, ".git"), project: "demo", remote };
    const request = { itemId: "item", commit, kind: "push" } as const;
    assert.equal(executeWorkItemOperation(request, trusted).status, "pushed");
    assert.equal(existsSync(join(root, "hook-ran")), false);
    assert.equal(git(root, "--git-dir", remote, "rev-parse", "refs/heads/feature/jy/item-test"), commit);
    assert.equal(executeWorkItemOperation(request, trusted).status, "already-pushed");
    assert.equal(executeWorkItemOperation({ ...request, commit: head }, trusted).status, "failed");
    assert.equal(executeWorkItemOperation(request, { ...trusted, project: "other" }).status, "failed");
    assert.equal(executeWorkItemOperation(request, { ...trusted, remote: join(root, "other.git") }).status, "failed");
    const digest = createHash("sha256").update("item").digest("hex");
    writeFileSync(join(stateDirectory, `${digest}.stopped.json`), "{}");
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    rmSync(join(stateDirectory, `${digest}.stopped.json`));
    git(repo, "remote", "set-url", "origin", join(root, "missing.git"));
    assert.equal(executeWorkItemOperation(request, { ...trusted, remote: join(root, "missing.git") }).status, "failed");
    git(repo, "remote", "set-url", "origin", remote);
    git(worktree, "update-ref", "refs/heads/feature/jy/item-test", head, commit);
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    assert.equal(git(root, "--git-dir", remote, "rev-parse", "refs/heads/feature/jy/item-test"), commit);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
