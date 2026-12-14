// Failure modes: a prepared transaction commits after its controlling pipe closes; a competing verification bypasses the direct ref lock; verify changes the reflog.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareRefTransaction } from "../examples/recipes/issue-tracker/ref-transaction.ts";

test("prepared real Git transaction aborts on EOF and excludes verify until released", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ref-transaction-"));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  try {
    git("init", "-q");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    writeFileSync(join(dir, "file"), "before");
    git("add", "file");
    git("commit", "-qm", "before");
    const before = git("rev-parse", "HEAD");
    const ref = git("symbolic-ref", "HEAD");
    writeFileSync(join(dir, "file"), "after");
    git("add", "file");
    const next = git("commit-tree", git("write-tree"), "-p", before, "-m", "after");
    const log = join(dir, ".git", "logs", ref);
    const originalLog = readFileSync(log, "utf8");
    const moduleUrl = new URL("../examples/recipes/issue-tracker/ref-transaction.ts", import.meta.url).href;
    const parent = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { prepareRefTransaction } from ${JSON.stringify(moduleUrl)};
      await prepareRefTransaction({ ...${JSON.stringify({ cwd: dir, ref, expected: before, next })}, env: process.env });
      process.stdout.write('ready\\n');
      setInterval(() => {}, 1000);
    `,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await once(parent.stdout, "data");
    parent.kill("SIGKILL");
    await once(parent, "exit");
    let verifyAfterDeath;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        verifyAfterDeath = await prepareRefTransaction({ cwd: dir, env: process.env, ref, expected: before });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    assert.ok(verifyAfterDeath, "Git releases the lock after parent death");
    await verifyAfterDeath.commit();
    assert.equal(git("rev-parse", ref), before);
    assert.equal(readFileSync(log, "utf8"), originalLog);
    const tx = await prepareRefTransaction({ cwd: dir, env: process.env, ref, expected: before, next });
    await assert.rejects(prepareRefTransaction({ cwd: dir, env: process.env, ref, expected: before }));
    await tx.abort();
    assert.equal(git("rev-parse", ref), before);
    assert.equal(readFileSync(log, "utf8"), originalLog);
    const verify = await prepareRefTransaction({ cwd: dir, env: process.env, ref, expected: before });
    await verify.commit();
    assert.equal(readFileSync(log, "utf8"), originalLog);
    const update = await prepareRefTransaction({ cwd: dir, env: process.env, ref, expected: before, next });
    await update.commit();
    assert.equal(git("rev-parse", ref), next);
    await assert.rejects(prepareRefTransaction({ cwd: dir, env: process.env, ref, expected: before }));
    git("symbolic-ref", "refs/heads/alias", ref);
    const alias = await prepareRefTransaction({
      cwd: dir,
      env: process.env,
      ref: "refs/heads/alias",
      expected: next,
      next: before,
    });
    await alias.commit();
    assert.equal(git("rev-parse", ref), next);
    assert.equal(git("rev-parse", "refs/heads/alias"), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
