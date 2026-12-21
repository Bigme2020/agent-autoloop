// Failure modes: a moved ref or a matching tree from another worktree must not masquerade as an installed commit; unrelated staged entries must never be treated as repairable; an initially proven markerless install must not become an install after a ref rewind.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  classifyCommitInstallOperation,
  localInstallBlock,
  proveLocalCommitInstall,
} from "../examples/recipes/issue-tracker/local-install-proof.ts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

test("local install proof distinguishes complete and index-only installation without changing Git state", () => {
  const repo = mkdtempSync(join(tmpdir(), "local-install-proof-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "feature/jy/proof");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    writeFileSync(join(repo, "file"), "base");
    git("add", "file");
    git("commit", "-qm", "base");
    const head = git("rev-parse", "HEAD");
    writeFileSync(join(repo, "file"), "candidate");
    git("add", "file");
    const tree = git("write-tree");
    const receipt = "completed";
    const commit = git("commit-tree", tree, "-p", head, "-m", `Complete item\n\nReceipt-SHA256: ${hash(receipt)}`);
    const ref = git("symbolic-ref", "HEAD");
    git("update-ref", ref, commit, head);
    const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
    mkdirSync(stateDirectory, { recursive: true });
    const input = {
      cwd: repo,
      stateDirectory,
      intent: { itemId: "item", path: repo, ref, head, commit, tree, receipt },
    };
    const state = () => ({ ref: git("rev-parse", ref), index: git("ls-files", "--stage") });

    git("read-tree", head);
    const beforeRepair = state();
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "repairable" });
    const intakeState = mkdtempSync(join(repo, "intake-state-"));
    const alternate = { ...input, stateDirectory: intakeState, gitCommonDirectory: join(repo, ".git") };
    assert.deepEqual(proveLocalCommitInstall(alternate), { kind: "repairable" });
    assert.deepEqual(proveLocalCommitInstall({ ...alternate, gitCommonDirectory: repo }), { kind: "none" });
    assert.deepEqual(state(), beforeRepair, "proof must not change ref or index");

    git("read-tree", commit);
    const beforeInstalled = state();
    const initialProof = proveLocalCommitInstall(input);
    assert.deepEqual(initialProof, { kind: "installed" });
    assert.deepEqual(proveLocalCommitInstall(alternate), { kind: "installed" });
    assert.deepEqual(state(), beforeInstalled);

    git("update-ref", ref, head, commit);
    const latestProof = proveLocalCommitInstall(input);
    assert.deepEqual(latestProof, { kind: "none" });
    const callbacks: string[] = [];
    assert.throws(
      () => {
        const mode = classifyCommitInstallOperation({
          markerlessIntentJournal: JSON.stringify(input.intent),
          currentIntentJournal: JSON.stringify(input.intent),
          current: head,
          commit,
          journalInstalled: false,
          latestProof,
        });
        callbacks.push(mode);
      },
      /Commit installation is ambiguous/,
      "a rewind between initial classification and final read must reject instead of installing",
    );
    assert.deepEqual(callbacks, [], "rejection must happen before any selected-mode callbacks");
    assert.deepEqual(
      state(),
      { ref: head, index: beforeInstalled.index },
      "rewind rejection must not change ref or index",
    );
    assert.throws(
      () =>
        classifyCommitInstallOperation({
          markerlessIntentJournal: JSON.stringify(input.intent),
          currentIntentJournal: JSON.stringify({ ...input.intent, commit: head }),
          current: commit,
          commit,
          journalInstalled: false,
          latestProof: { kind: "installed" },
        }),
      /Commit installation is ambiguous/,
      "an early markerless proof cannot authorize a different intent journal",
    );
    git("update-ref", ref, commit, head);

    writeFileSync(join(repo, "unrelated"), "staged");
    git("add", "unrelated");
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "none" }, "unrelated staged content fails closed");
    assert.equal(
      classifyCommitInstallOperation({
        current: commit,
        commit,
        journalInstalled: true,
      }),
      "installed-writeback",
      "a trusted journal marker keeps writeback compatible with later staged content",
    );

    git("read-tree", commit);
    const wrongRef = "refs/heads/feature/jy/other";
    git("branch", "other", head);
    git("symbolic-ref", "HEAD", wrongRef);
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "none" }, "another direct worktree ref fails closed");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("markerless writeback mode cannot downgrade after later repairable proof or ref rewind", () => {
  const callbacks: string[] = [];
  for (const { current, latestProof } of [
    { current: "commit", latestProof: { kind: "repairable" as const } },
    { current: "head", latestProof: { kind: "none" as const } },
  ]) {
    assert.throws(() => {
      const mode = classifyCommitInstallOperation({
        markerlessIntentJournal: "same-intent",
        currentIntentJournal: "same-intent",
        current,
        commit: "commit",
        journalInstalled: false,
        latestProof,
      });
      callbacks.push(mode);
    }, /Commit installation is ambiguous/);
  }
  assert.deepEqual(callbacks, []);
  assert.equal(
    classifyCommitInstallOperation({
      current: "head",
      commit: "commit",
      journalInstalled: false,
    }),
    "install",
    "fresh installation remains available",
  );
  assert.equal(
    classifyCommitInstallOperation({
      current: "commit",
      commit: "commit",
      journalInstalled: false,
      latestProof: { kind: "repairable" },
    }),
    "install",
  );
});

test("local install proof requires the exact ref transition and rejects ignored staged gitlinks", () => {
  const repo = mkdtempSync(join(tmpdir(), "local-install-proof-edge-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "feature/jy/proof");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    writeFileSync(join(repo, "file"), "base");
    git("add", "file");
    git("commit", "-qm", "base");
    const head = git("rev-parse", "HEAD");
    const tree = git("rev-parse", "HEAD^{tree}");
    const receipt = "completed";
    const commit = git("commit-tree", tree, "-p", head, "-m", `Complete item\n\nReceipt-SHA256: ${hash(receipt)}`);
    const ref = git("symbolic-ref", "HEAD");
    const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
    mkdirSync(stateDirectory, { recursive: true });
    const input = {
      cwd: repo,
      stateDirectory,
      intent: { itemId: "item", path: repo, ref, head, commit, tree, receipt },
    };

    git("update-ref", "--create-reflog", ref, commit, head);
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "installed" });
    const reflog = git("rev-parse", "--git-path", `logs/${ref}`);
    unlinkSync(join(repo, reflog));
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "none" }, "missing transition evidence fails closed");
    git("update-ref", "--create-reflog", ref, head, commit);
    git("update-ref", "--create-reflog", ref, commit, head);
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "installed" });

    git("config", "submodule.ignore", "all");
    git("update-index", "--add", "--cacheinfo", `160000,${head},gitlink`);
    assert.deepEqual(
      proveLocalCommitInstall(input),
      { kind: "none" },
      "ignored staged gitlinks must count as staged changes",
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("transaction proof requires its unique authorized reflog record, even after ref moves", () => {
  const repo = mkdtempSync(join(tmpdir(), "local-install-transaction-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "feature/jy/proof");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    writeFileSync(join(repo, "file"), "base");
    git("add", "file");
    git("commit", "-qm", "base");
    const head = git("rev-parse", "HEAD");
    const tree = git("rev-parse", "HEAD^{tree}");
    const receipt = "completed";
    const commit = git("commit-tree", tree, "-p", head, "-m", `Complete item\n\nReceipt-SHA256: ${hash(receipt)}`);
    const ref = git("symbolic-ref", "HEAD");
    const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
    mkdirSync(stateDirectory, { recursive: true });
    const transactionId = "a".repeat(64);
    const input = {
      cwd: repo,
      stateDirectory,
      intent: { itemId: "item", path: repo, ref, head, commit, tree, receipt, transactionId },
    };
    git("update-ref", "-m", "unrelated", ref, commit, head);
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "none" });
    git("update-ref", ref, head, commit);
    git("update-ref", "-m", `issue-tracker install ${transactionId}`, ref, commit, head);
    git("update-ref", ref, head, commit);
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "none" }, "a rewound ref must not be advanced");
    git("update-ref", ref, commit, head);
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "installed" });
    const key = "b".repeat(64);
    mkdirSync(join(stateDirectory, "commit-intents"));
    writeFileSync(
      join(stateDirectory, "commit-intents", `${key}.json`),
      JSON.stringify({ ...input.intent, installState: "attempted" }),
    );
    writeFileSync(join(repo, "file"), "staged after installation");
    git("add", "file");
    assert.match(localInstallBlock(stateDirectory, "item")?.message ?? "", /本地交付结果待核实/);
    assert.equal(localInstallBlock(stateDirectory, "item", key), undefined);
    const reflog = join(repo, git("rev-parse", "--git-path", `logs/${ref}`));
    const content = readFileSync(reflog, "utf8");
    const authorized = content.split("\n").find((line) => line.endsWith(`\tissue-tracker install ${transactionId}`));
    assert.ok(authorized);
    writeFileSync(reflog, `${content}${authorized}\n`);
    assert.deepEqual(proveLocalCommitInstall(input), { kind: "none" }, "duplicate authorization is ambiguous");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("local install proof rejects a different worktree and a mismatched journal path", () => {
  const root = mkdtempSync(join(tmpdir(), "local-install-worktree-proof-"));
  const repo = join(root, "repo");
  const other = join(root, "other");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  try {
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "feature/jy/proof");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");
    writeFileSync(join(repo, "file"), "base");
    git(repo, "add", "file");
    git(repo, "commit", "-qm", "base");
    git(repo, "worktree", "add", "--detach", other, "HEAD");
    const head = git(other, "rev-parse", "HEAD");
    const tree = git(other, "rev-parse", "HEAD^{tree}");
    const ref = "refs/heads/feature/jy/proof";
    const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
    mkdirSync(stateDirectory, { recursive: true });
    const intent = { itemId: "item", path: other, ref, head, commit: head, tree, receipt: "" };
    assert.deepEqual(proveLocalCommitInstall({ cwd: other, stateDirectory, intent }), { kind: "none" });
    assert.deepEqual(
      proveLocalCommitInstall({ cwd: other, stateDirectory, intent: { ...intent, path: repo } }),
      { kind: "none" },
      "an intent bound to a different worktree fails closed",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
