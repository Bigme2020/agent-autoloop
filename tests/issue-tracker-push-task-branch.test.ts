// Prevent publishing a different commit, a stopped item, or anything beyond the requested branch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    const agreement = JSON.stringify({ workPlan: { targets: [["demo", repo]] } });
    const agreementHash = createHash("sha256").update(agreement).digest("hex");
    const itemDigest = createHash("sha256").update("item").digest("hex");
    mkdirSync(join(stateDirectory, "agreements"));
    writeFileSync(join(stateDirectory, "agreements", `${itemDigest}.${agreementHash}.json`), agreement);
    writeFileSync(
      join(stateDirectory, "commit-intents", `${"a".repeat(64)}.json`),
      JSON.stringify({
        itemId: "item",
        agreement: agreementHash,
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
    const diverted = join(root, "diverted.git");
    git(root, "init", "--bare", diverted);
    git(repo, "config", `url.${diverted}.insteadOf`, remote);
    const request = { itemId: "item", commit, kind: "push" } as const;
    assert.equal(executeWorkItemOperation(request, trusted).status, "pushed");
    assert.equal(existsSync(join(root, "hook-ran")), false);
    assert.equal(git(root, "--git-dir", diverted, "for-each-ref", "--format=%(refname)"), "");
    assert.equal(git(root, "--git-dir", remote, "rev-parse", "refs/heads/feature/jy/item-test"), commit);
    assert.equal(executeWorkItemOperation(request, trusted).status, "already-pushed");
    assert.equal(executeWorkItemOperation({ ...request, commit: head }, trusted).status, "failed");
    assert.equal(executeWorkItemOperation(request, { ...trusted, project: "other" }).status, "failed");
    const agreementPath = join(stateDirectory, "agreements", `${itemDigest}.${agreementHash}.json`);
    writeFileSync(
      agreementPath,
      JSON.stringify({
        workPlan: {
          targets: [
            ["demo", repo],
            ["other", repo],
          ],
        },
      }),
    );
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    writeFileSync(agreementPath, agreement);
    const intentPath = join(stateDirectory, "commit-intents", `${"a".repeat(64)}.json`);
    const originalIntent = readFileSync(intentPath, "utf8");
    const ambiguous = JSON.stringify({
      workPlan: {
        targets: [
          ["demo", repo],
          ["other", repo],
        ],
      },
    });
    const ambiguousHash = createHash("sha256").update(ambiguous).digest("hex");
    writeFileSync(join(stateDirectory, "agreements", `${itemDigest}.${ambiguousHash}.json`), ambiguous);
    writeFileSync(intentPath, JSON.stringify({ ...JSON.parse(originalIntent), agreement: ambiguousHash }));
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    const wrongRepo = JSON.stringify({ workPlan: { targets: [["demo", diverted]] } });
    const wrongRepoHash = createHash("sha256").update(wrongRepo).digest("hex");
    writeFileSync(join(stateDirectory, "agreements", `${itemDigest}.${wrongRepoHash}.json`), wrongRepo);
    writeFileSync(intentPath, JSON.stringify({ ...JSON.parse(originalIntent), agreement: wrongRepoHash }));
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    writeFileSync(intentPath, originalIntent);
    assert.equal(executeWorkItemOperation(request, { ...trusted, remote: join(root, "other.git") }).status, "failed");
    assert.equal(executeWorkItemOperation(request, { ...trusted, remote: diverted }).status, "failed");
    git(repo, "config", "remote.origin.url", `${remote} `);
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    git(repo, "config", "remote.origin.url", remote);
    git(repo, "config", "--add", "remote.origin.url", remote);
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    git(repo, "config", "--unset-all", "remote.origin.url");
    git(repo, "config", "remote.origin.url", remote);
    git(repo, "config", "--add", "remote.origin.pushurl", remote);
    git(repo, "config", "--add", "remote.origin.pushurl", remote);
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    git(repo, "config", "--unset-all", "remote.origin.pushurl");
    assert.equal(git(root, "--git-dir", diverted, "for-each-ref", "--format=%(refname)"), "");
    const digest = createHash("sha256").update("item").digest("hex");
    writeFileSync(join(stateDirectory, `${digest}.stopped.json`), "{}");
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    const sshStopped = executeWorkItemOperation(request, { ...trusted, remote: "git@example.test:repo.git" });
    assert.equal(sshStopped.status, "failed");
    if (sshStopped.status === "failed") assert.notEqual(sshStopped.reason, "操作参数无效");
    rmSync(join(stateDirectory, `${digest}.stopped.json`));
    git(repo, "remote", "set-url", "origin", join(root, "missing.git"));
    assert.equal(executeWorkItemOperation(request, { ...trusted, remote: join(root, "missing.git") }).status, "failed");
    git(repo, "remote", "set-url", "origin", remote);
    git(root, "--git-dir", remote, "update-ref", "-d", "refs/heads/feature/jy/item-test");
    writeFileSync(join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    assert.equal(git(root, "--git-dir", remote, "for-each-ref", "--format=%(refname)"), "");
    rmSync(join(remote, "hooks", "pre-receive"));
    assert.equal(executeWorkItemOperation(request, trusted).status, "pushed");
    git(root, "--git-dir", remote, "update-ref", "-d", "refs/heads/feature/jy/item-test");
    const sshBin = join(root, "ssh-bin");
    const sshLog = join(root, "ssh.log");
    mkdirSync(sshBin);
    writeFileSync(
      join(sshBin, "ssh"),
      `#!${process.execPath}\nconst {spawnSync}=require('node:child_process');const {appendFileSync}=require('node:fs');const args=process.argv.slice(2);if(args.includes('-G'))process.exit(0);if(!args.includes('fixture.test'))process.exit(1);const command=args.at(-1);appendFileSync(${JSON.stringify(sshLog)},command+'\\n');const binary=command.startsWith('git-upload-pack')?'git-upload-pack':command.startsWith('git-receive-pack')?'git-receive-pack':null;if(!binary)process.exit(1);const result=spawnSync(binary,[${JSON.stringify(remote)}],{stdio:'inherit'});process.exit(result.status ?? 1);\n`,
      { mode: 0o755 },
    );
    git(repo, "config", "remote.origin.url", "fixture.test:repo.git");
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = `${sshBin}:${savedPath}`;
      assert.equal(executeWorkItemOperation(request, { ...trusted, remote: "fixture.test:repo.git" }).status, "pushed");
    } finally {
      process.env.PATH = savedPath;
      git(repo, "config", "remote.origin.url", remote);
    }
    assert.match(readFileSync(sshLog, "utf8"), /git-upload-pack 'repo\.git'/);
    assert.match(readFileSync(sshLog, "utf8"), /git-receive-pack 'repo\.git'/);
    assert.equal(git(root, "--git-dir", remote, "rev-parse", "refs/heads/feature/jy/item-test"), commit);
    git(worktree, "update-ref", "refs/heads/feature/jy/item-test", head, commit);
    assert.equal(executeWorkItemOperation(request, trusted).status, "failed");
    assert.equal(git(root, "--git-dir", remote, "rev-parse", "refs/heads/feature/jy/item-test"), commit);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
