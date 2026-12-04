// Failure modes: reconciliation strands an interrupted approval revocation or writes Git objects while verifying the index.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve("examples/recipes/issue-tracker/reconcile-commit.ts");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

test("reconciliation retries revoked approval and never changes Git during verification", () => {
  const repo = mkdtempSync(join(tmpdir(), "reconcile-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "feature/jy/test");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    writeFileSync(join(repo, "file"), "base");
    git("add", "file");
    git("commit", "-qm", "base");
    const head = git("rev-parse", "HEAD");
    writeFileSync(join(repo, "file"), "change");
    git("add", "file");
    const tree = git("write-tree");
    const receipt = "completed";
    const commit = git("commit-tree", tree, "-p", head, "-m", `Complete item\n\nReceipt-SHA256: ${hash(receipt)}`);
    git("update-ref", "refs/heads/feature/jy/test", commit, head);
    git("update-ref", "refs/heads/feature/jy/test", head, commit);
    git("read-tree", head);
    const state = join(repo, ".git", "issue-tracker-workspaces");
    const key = "a".repeat(64);
    const digest = hash("item");
    const active = join(state, "commit-intents", `${key}.json`);
    const archived = join(state, "commit-intents-invalidated", `${key}.json`);
    const sidecar = join(state, "commit-intents-invalidated", `${key}.screenshot.json`);
    const approval = join(state, `${digest}.screenshot-current.json`);
    mkdirSync(join(state, "commit-intents"), { recursive: true });
    writeFileSync(join(state, `${digest}.alignment.json`), JSON.stringify({ path: repo }));
    const agreement = "b".repeat(64);
    writeFileSync(join(state, `${digest}.agreement-current.json`), agreement);
    const screenshot = JSON.stringify({ approval: "original" });
    writeFileSync(approval, screenshot);
    const intent = JSON.stringify({
      itemId: "item",
      reference: `issue-tracker-dispatch:${"c".repeat(64)}`,
      answers: [],
      path: repo,
      ref: "refs/heads/feature/jy/test",
      head,
      commit,
      tree,
      agreement,
      installState: "attempted",
      receipt,
      screenshot: JSON.parse(screenshot),
    });
    writeFileSync(active, intent);
    const inventory = () => git("cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)");
    const gitState = () => ({
      objects: inventory(),
      index: readFileSync(join(repo, ".git", "index")),
      refs: git("show-ref"),
    });
    const invoke = () => spawnSync(process.execPath, [script, key], { cwd: repo, encoding: "utf8" });
    mkdirSync(join(repo, "newdir"));
    writeFileSync(join(repo, "newdir", "new"), "uncommitted");
    git("add", "newdir/new");
    const invalid = gitState();
    assert.notEqual(invoke().status, 0);
    assert.deepEqual(gitState(), invalid);
    git("read-tree", head);
    writeFileSync(join(repo, "intent-to-add"), "pending");
    git("add", "-N", "intent-to-add");
    const intentToAdd = gitState();
    assert.notEqual(invoke().status, 0, "intent-to-add must not compare equal to the tree");
    assert.deepEqual(gitState(), intentToAdd);
    git("read-tree", head);
    const baseBlob = git("rev-parse", `${head}:file`);
    const changedBlob = git("rev-parse", `${commit}:file`);
    execFileSync("git", ["update-index", "--index-info"], {
      cwd: repo,
      input: `0 ${"0".repeat(40)}\tfile\n100644 ${baseBlob} 1\tfile\n100644 ${changedBlob} 2\tfile\n`,
    });
    const unmerged = gitState();
    assert.notEqual(invoke().status, 0, "unmerged entries cannot be reconciled");
    assert.deepEqual(gitState(), unmerged);
    git("read-tree", head);
    mkdirSync(join(state, "commit-intents-invalidated"));
    renameSync(approval, sidecar);
    writeFileSync(sidecar, JSON.stringify({ approval: "wrong" }));
    assert.notEqual(invoke().status, 0, "a mismatched sidecar cannot authorize retry");
    writeFileSync(sidecar, screenshot);
    writeFileSync(approval, JSON.stringify({ approval: "newer" }));
    const before = gitState();
    assert.notEqual(invoke().status, 0, "a newer current approval cannot replace the revoked one");
    assert.deepEqual(gitState(), before);
    assert.equal(readFileSync(sidecar, "utf8"), screenshot);
    assert.equal(readFileSync(active, "utf8"), intent);
    writeFileSync(approval, screenshot);
    assert.notEqual(invoke().status, 0, "even an identical newer approval cannot replace revoked evidence");
    rmSync(approval);
    const result = invoke();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(gitState(), before);
    assert.equal(readFileSync(archived, "utf8"), intent);
    assert.equal(readFileSync(sidecar, "utf8"), screenshot);
    assert.ok(!existsSync(approval));
    assert.notEqual(invoke().status, 0, "finished reconciliation cannot reuse old approval");
    const nextKey = "d".repeat(64);
    writeFileSync(join(state, "commit-intents", `${nextKey}.json`), intent);
    writeFileSync(approval, screenshot);
    const normalBefore = gitState();
    const normal = spawnSync(process.execPath, [script, nextKey], { cwd: repo, encoding: "utf8" });
    assert.equal(normal.status, 0, normal.stderr);
    assert.deepEqual(gitState(), normalBefore);
    assert.equal(
      readFileSync(join(state, "commit-intents-invalidated", `${nextKey}.screenshot.json`), "utf8"),
      screenshot,
    );
    assert.ok(!existsSync(approval));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
