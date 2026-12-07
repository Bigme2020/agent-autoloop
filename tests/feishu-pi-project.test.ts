// Failure modes: untrusted choices select an outside repository or retries overwrite another task's work.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareProject } from "../plugins/feishu-pi/project.ts";

function git(dir: string, ...args: string[]) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

test("a configured repository gets a task-owned worktree without changing the original", () => {
  const root = mkdtempSync(join(tmpdir(), "feishu-project-"));
  try {
    const dev = join(root, "dev");
    const repo = join(dev, "app");
    const tasks = join(root, "tasks");
    mkdirSync(repo, { recursive: true });
    mkdirSync(tasks);
    git(repo, "init", "-q");
    git(repo, "config", "user.email", "test@example.invalid");
    git(repo, "config", "user.name", "Test");
    writeFileSync(join(repo, "file"), "original\n");
    git(repo, "add", "file");
    git(repo, "commit", "-qm", "initial");
    writeFileSync(join(repo, "file"), "staged\n");
    git(repo, "add", "file");
    writeFileSync(join(repo, "file"), "unstaged\n");
    writeFileSync(join(repo, "untracked"), "keep\n");
    const before = git(repo, "status", "--porcelain=v1");
    const config = { root: dev, projects: ["app"] };
    const first = prepareProject({ config, taskDir: join(tasks, "one"), answers: [] });
    assert.equal(first.kind, "ready");
    if (first.kind !== "ready") return;
    writeFileSync(join(first.cwd, "file"), "task edit\n");
    const retry = prepareProject({ config, taskDir: join(tasks, "one"), answers: [] });
    assert.deepEqual(retry, first);
    assert.equal(readFileSync(join(first.cwd, "file"), "utf8"), "task edit\n");
    const second = prepareProject({ config, taskDir: join(tasks, "two"), answers: [] });
    assert.equal(second.kind, "ready");
    if (second.kind === "ready") assert.notEqual(second.cwd, first.cwd);
    assert.equal(git(repo, "status", "--porcelain=v1"), before);
    assert.equal(readFileSync(join(repo, "file"), "utf8"), "unstaged\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only the current owner's exact card choice selects a trusted candidate", () => {
  const root = mkdtempSync(join(tmpdir(), "feishu-choice-"));
  try {
    const dev = join(root, "dev");
    const tasks = join(root, "tasks");
    mkdirSync(tasks);
    for (const name of ["first", "second"]) {
      const repo = join(dev, name);
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-q");
      git(repo, "config", "user.email", "test@example.invalid");
      git(repo, "config", "user.name", "Test");
      writeFileSync(join(repo, "file"), name);
      git(repo, "add", "file");
      git(repo, "commit", "-qm", "initial");
    }
    const config = { root: dev, projects: ["first", "second"] };
    const taskDir = join(tasks, "one");
    const asked = prepareProject({ config, taskDir, answers: [] });
    assert.equal(asked.kind, "ask");
    if (asked.kind !== "ask") return;
    assert.equal(git(join(dev, "first"), "worktree", "list", "--porcelain").includes(taskDir), false);
    const answer = { ...asked.question, choice: 1 };
    assert.equal(
      prepareProject({ config: { root: dev, projects: ["first"] }, taskDir, answers: [answer] }).kind,
      "ask",
    );
    for (const bad of [
      { ...answer, choice: null, text: "../first" },
      { ...answer, choice: 2 },
      { ...answer, about: `${answer.about}stale` },
      { ...answer, options: [...answer.options].reverse() },
    ])
      assert.equal(prepareProject({ config, taskDir, answers: [bad] }).kind, "ask");
    const selected = prepareProject({ config, taskDir, answers: [answer] });
    assert.equal(selected.kind, "ready");
    if (selected.kind === "ready") {
      assert.equal(readFileSync(join(selected.cwd, "file"), "utf8"), "second");
      assert.deepEqual(prepareProject({ config, taskDir, answers: [] }), selected);
      assert.throws(() => prepareProject({ config: { root: dev, projects: ["first"] }, taskDir, answers: [] }));
    }
    mkdirSync(join(root, "outside"));
    symlinkSync(join(root, "outside"), join(dev, "escape"));
    for (const name of ["../outside", join(root, "outside"), "escape"])
      assert.throws(() => prepareProject({ config: { root: dev, projects: [name] }, taskDir, answers: [] }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
