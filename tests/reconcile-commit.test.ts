// Failure modes: reconciliation archives evidence while a predecessor is unresolved, accepts unrelated ref transitions,
// strands an interrupted approval revocation, or writes Git objects while verifying the index.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve("examples/recipes/issue-tracker/reconcile-commit.ts");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// Failure mode: recovery for one project's attempted installation verifies or revokes its sibling's evidence.
for (const multiple of [true, false]) {
  test(`project reconciliation selects the saved ${multiple ? "sibling" : "single alternate"} repository and screenshot`, () => {
    const root = mkdtempSync(join(tmpdir(), "reconcile-project-"));
    const analysis = join(root, "analysis");
    const repo = join(root, "project");
    mkdirSync(analysis);
    mkdirSync(repo);
    const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    try {
      for (const directory of [analysis, repo]) {
        run(directory, "init", "-q", "-b", "master");
        run(directory, "config", "user.name", "Test");
        run(directory, "config", "user.email", "test@example.com");
        writeFileSync(join(directory, "file"), "base");
        run(directory, "add", "file");
        run(directory, "commit", "-qm", "base");
      }
      const id = "ITEM";
      const digest = hash(id);
      const state = join(analysis, ".git", "issue-tracker-workspaces");
      const projectState = join(repo, ".git", "issue-tracker-workspaces");
      const suffix = "ITEM-work";
      const worktree = join(dirname(repo), `${basename(repo)}-worktree-${suffix}`);
      const ref = `refs/heads/feature/jy/${suffix}`;
      run(repo, "worktree", "add", "-qb", ref.slice("refs/heads/".length), worktree);
      const head = run(worktree, "rev-parse", "HEAD");
      writeFileSync(join(worktree, "file"), "change");
      run(worktree, "add", "file");
      const tree = run(worktree, "write-tree");
      const receipt = "completed";
      const commit = run(
        worktree,
        "commit-tree",
        tree,
        "-p",
        head,
        "-m",
        `Complete ${id}\n\nReceipt-SHA256: ${hash(receipt)}`,
      );
      run(worktree, "update-ref", ref, commit, head);
      run(worktree, "update-ref", ref, head, commit);
      run(worktree, "read-tree", head);
      mkdirSync(join(state, "agreements"), { recursive: true });
      mkdirSync(join(state, "commit-intents"));
      mkdirSync(projectState, { recursive: true });
      writeFileSync(join(projectState, `${digest}.json`), JSON.stringify({ id, key: "ITEM", slug: "work" }));
      writeFileSync(join(projectState, `owner-${hash(suffix)}`), digest);
      const agreement = {
        workPlan: {
          targets: [["first", repo], ...(multiple ? [["second", analysis]] : [])],
        },
      };
      const agreementHash = hash(JSON.stringify(agreement));
      writeFileSync(join(state, "agreements", `${digest}.${agreementHash}.json`), JSON.stringify(agreement));
      writeFileSync(join(state, `${digest}.agreement-current.json`), agreementHash);
      writeFileSync(join(state, `${digest}.alignment.json`), JSON.stringify({ path: analysis }));
      const screenshot = { approval: "first" };
      const projectDigest = multiple ? hash(JSON.stringify([id, "first"])) : digest;
      const approval = join(state, `${projectDigest}.screenshot-current.json`);
      const siblingApproval = join(state, `${hash(JSON.stringify([id, "second"]))}.screenshot-current.json`);
      writeFileSync(approval, JSON.stringify(screenshot));
      writeFileSync(siblingApproval, "sibling");
      const key = "a".repeat(64);
      const intent = {
        itemId: id,
        ...(multiple ? { project: "first" } : {}),
        reference: `issue-tracker-dispatch:${"c".repeat(64)}`,
        answers: [],
        path: worktree,
        ref,
        head,
        commit,
        tree,
        agreement: agreementHash,
        installState: "attempted",
        receipt,
        screenshot,
      };
      const intentPath = join(state, "commit-intents", `${key}.json`);
      writeFileSync(intentPath, JSON.stringify({ ...intent, path: analysis }));
      const invoke = () => spawnSync(process.execPath, [script, key], { cwd: analysis, encoding: "utf8" });
      assert.notEqual(invoke().status, 0, "sibling worktree must not be accepted");
      assert.ok(existsSync(approval));
      writeFileSync(intentPath, JSON.stringify(intent));
      const result = invoke();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(siblingApproval, "utf8"), "sibling");
      assert.equal(run(worktree, "rev-parse", "HEAD"), head);
      assert.ok(!existsSync(approval));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("reconciliation retries revoked approval and preserves repository contents during verification", () => {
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
    const marker = join(state, `${digest}.stopped.json.ref-transaction`);
    writeFileSync(
      marker,
      JSON.stringify({ worktree: repo, commonDirectory: join(repo, ".git"), ref: "refs/heads/feature/jy/test" }),
    );
    const refLock = join(repo, ".git", "refs", "heads", "feature", "jy", "test.lock");
    writeFileSync(refLock, "busy");
    assert.notEqual(invoke().status, 0, "a live predecessor must prevent reconciliation");
    assert.ok(existsSync(active) && existsSync(approval));
    rmSync(refLock);
    writeFileSync(marker, "{}");
    assert.notEqual(invoke().status, 0, "an unresolved predecessor must prevent reconciliation");
    assert.ok(existsSync(active) && existsSync(approval));
    rmSync(marker);
    const transactionId = "f".repeat(64);
    writeFileSync(active, JSON.stringify({ ...JSON.parse(intent), transactionId }));
    assert.notEqual(invoke().status, 0, "an unrelated reflog occurrence cannot prove a new transaction");
    assert.ok(existsSync(active) && existsSync(approval));
    git("update-ref", "-m", `issue-tracker install ${"0".repeat(64)}`, "refs/heads/feature/jy/test", commit, head);
    git("update-ref", "refs/heads/feature/jy/test", head, commit);
    assert.notEqual(invoke().status, 0, "a wrong transaction record cannot authorize archival");
    assert.ok(existsSync(active) && existsSync(approval));
    git("update-ref", "-m", `issue-tracker install ${transactionId}`, "refs/heads/feature/jy/test", commit, head);
    git("update-ref", "refs/heads/feature/jy/test", head, commit);
    writeFileSync(active, intent);
    mkdirSync(join(repo, "newdir"));
    writeFileSync(join(repo, "newdir", "new"), "uncommitted");
    git("add", "newdir/new");
    const invalid = gitState();
    assert.notEqual(invoke().status, 0);
    assert.deepEqual(gitState(), invalid);
    git("read-tree", head);
    writeFileSync(join(repo, ".gitmodules"), '[submodule "hidden"]\n\tpath = hidden-gitlink\n\turl = /unused\n');
    git("config", "submodule.hidden.ignore", "all");
    git("update-index", "--add", "--cacheinfo", `160000,${head},hidden-gitlink`);
    const hiddenGitlink = gitState();
    assert.notEqual(invoke().status, 0, "ignored staged gitlinks must block reconciliation");
    assert.deepEqual(gitState(), hiddenGitlink);
    assert.equal(readFileSync(active, "utf8"), intent);
    assert.equal(readFileSync(approval, "utf8"), screenshot);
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
    writeFileSync(
      join(state, "commit-intents", `${nextKey}.json`),
      JSON.stringify({ ...JSON.parse(intent), transactionId }),
    );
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

    const splitKey = "e".repeat(64);
    writeFileSync(join(state, "commit-intents", `${splitKey}.json`), intent);
    writeFileSync(approval, screenshot);
    git("update-index", "--split-index");
    const sharedPath = git("rev-parse", "--shared-index-path");
    assert.ok(sharedPath, "fixture must use a split index");
    const splitState = () => ({
      ...gitState(),
      work: readFileSync(join(repo, "file")),
      untracked: readFileSync(join(repo, "intent-to-add")),
      untrackedNested: readFileSync(join(repo, "newdir", "new")),
      shared: readdirSync(join(repo, ".git"))
        .filter((name) => name.startsWith("sharedindex."))
        .sort()
        .map((name) => [name, readFileSync(join(repo, ".git", name))]),
    });
    writeFileSync(join(repo, "file"), "staged change");
    git("add", "file");
    writeFileSync(join(repo, "file"), "unstaged change");
    assert.ok(git("rev-parse", "--shared-index-path"), "mismatching fixture must retain a split index");
    const mismatchedShared = join(repo, git("rev-parse", "--shared-index-path"));
    utimesSync(mismatchedShared, 1, 1);
    const mismatched = splitState();
    const splitInvoke = () => spawnSync(process.execPath, [script, splitKey], { cwd: repo, encoding: "utf8" });
    assert.notEqual(splitInvoke().status, 0, "a mismatching split index must be rejected");
    assert.deepEqual(splitState(), mismatched);
    git("read-tree", head);
    git("update-index", "--split-index");
    const matchedSharedPath = git("rev-parse", "--shared-index-path");
    assert.ok(matchedSharedPath, "matching fixture must retain a split index");
    const shared = join(repo, matchedSharedPath);
    const matched = splitState();
    utimesSync(shared, 1, 1);
    const resultSplit = splitInvoke();
    assert.equal(resultSplit.status, 0, resultSplit.stderr);
    assert.deepEqual(splitState(), matched);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
