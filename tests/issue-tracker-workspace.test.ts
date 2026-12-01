// Failure modes: retries discard changes or create a second checkout for the same item.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareWorkspace } from "../examples/recipes/issue-tracker/workspace.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
test("a dispatched item reuses its worktree and preserves edits", () => {
  const home = mkdtempSync(join(tmpdir(), "issue-workspace-"));
  try {
    const remote = join(home, "remote.git");
    const repo = join(home, "hasaki");
    execFileSync("git", ["init", "-b", "master", repo]);
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.invalid");
    writeFileSync(join(repo, "file"), "base");
    git(repo, "add", "file");
    git(repo, "commit", "-m", "base");
    execFileSync("git", ["clone", "--bare", repo, remote]);
    git(repo, "remote", "add", "origin", remote);
    const first = prepareWorkspace(repo, "ISSUE-1", "avatar");
    assert.equal(first, join(home, "hasaki-worktree-ISSUE-1-avatar"));
    assert.equal(git(first, "branch", "--show-current"), "feature/jy/ISSUE-1-avatar");
    writeFileSync(join(first, "file"), "my edits");
    assert.equal(prepareWorkspace(repo, "ISSUE-1", "changed-title"), first);
    assert.equal(readFileSync(join(first, "file"), "utf8"), "my edits");
    assert.ok(existsSync(first));
    const unsafe = prepareWorkspace(repo, "../../other", "title");
    assert.match(unsafe, /\/hasaki-worktree-id-[a-f0-9]{64}-title$/);
    assert.throws(() => prepareWorkspace(repo, "", "title"), /Invalid tracker item id/);
    const collision = prepareWorkspace(repo, "A", "b-c");
    writeFileSync(join(collision, "file"), "private changes");
    assert.throws(() => prepareWorkspace(repo, "A-b", "c"), /identity collision/i);
    assert.equal(readFileSync(join(collision, "file"), "utf8"), "private changes");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
