// Failure modes: a later staged deletion is overwritten, another Git process's lock is removed, or ref advancement happens without locked preimage and binding checks.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  cleanupOwnedIndex,
  installIndex,
  linkOwnedIndex,
  prepareOwnedIndex,
} from "../examples/recipes/issue-tracker/index-lock.ts";
import { withStopFence } from "../examples/recipes/issue-tracker/stop-fence.ts";

function fixture(run: (repo: string, index: string, prepared: Buffer, digest: string) => void) {
  const repo = mkdtempSync(join(tmpdir(), "issue-index-lock-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  try {
    git("init", "-q");
    writeFileSync(join(repo, "file"), "original\n");
    git("add", "file");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "initial");
    const index = join(repo, ".git", "index");
    const digest = createHash("sha256").update(readFileSync(index)).digest("hex");
    const alternate = join(repo, "prepared-index");
    execFileSync("git", ["read-tree", "HEAD"], { cwd: repo, env: { ...process.env, GIT_INDEX_FILE: alternate } });
    writeFileSync(join(repo, "file"), "prepared\n");
    execFileSync("git", ["add", "file"], { cwd: repo, env: { ...process.env, GIT_INDEX_FILE: alternate } });
    run(repo, index, readFileSync(alternate), digest);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

test("recovers prepared attempts before linking, after linking and after index replacement", () => {
  for (const phase of ["prepared", "linked", "renamed"] as const) {
    fixture((_repo, index, prepared) => {
      let persisted = "";
      const token = prepareOwnedIndex(index, prepared, (attempt) => {
        persisted = attempt;
        assert.equal(existsSync(`${index}.lock`), false);
      });
      assert.equal(persisted, token);
      if (phase !== "prepared") linkOwnedIndex(index, token);
      if (phase === "renamed") renameSync(`${index}.lock`, index);
      cleanupOwnedIndex(index, persisted);
      assert.equal(existsSync(`${index}.lock`), false);
      assert.equal(existsSync(`${index}.autoloop-${token}`), false);
      if (phase === "renamed") assert.deepEqual(readFileSync(index), prepared);
      cleanupOwnedIndex(index, persisted);
    });
  }
});

test("recovery leaves a substituted foreign lock untouched", () => {
  fixture((_repo, index, prepared) => {
    const token = prepareOwnedIndex(index, prepared, () => {});
    linkOwnedIndex(index, token);
    rmSync(`${index}.lock`);
    writeFileSync(`${index}.lock`, "foreign", { flag: "wx" });
    cleanupOwnedIndex(index, token);
    assert.equal(readFileSync(`${index}.lock`, "utf8"), "foreign");
    assert.equal(existsSync(`${index}.autoloop-${token}`), false);
  });
});

test("a live cooperating writer excludes recovery under the stop fence", () => {
  fixture((repo, index, prepared) => {
    const state = join(repo, "state");
    const module = new URL("../examples/recipes/issue-tracker/stop-fence.ts", import.meta.url).href;
    let token = "";
    withStopFence(state, "item", () => {
      token = prepareOwnedIndex(index, prepared, () => {});
      linkOwnedIndex(index, token);
      const recovery = spawnSync(
        process.execPath,
        [
          "--disable-warning=ExperimentalWarning",
          "--input-type=module",
          "-e",
          `import { withStopFence } from ${JSON.stringify(module)}; withStopFence(${JSON.stringify(state)}, "item", () => {});`,
        ],
        { encoding: "utf8" },
      );
      assert.notEqual(recovery.status, 0);
      assert.match(recovery.stderr, /locked/);
      assert.deepEqual(readFileSync(`${index}.lock`), prepared);
    });
    withStopFence(state, "item", () => cleanupOwnedIndex(index, token));
    assert.equal(existsSync(`${index}.lock`), false);
  });
});

test("installs prepared bytes only over the exact index preimage", () => {
  fixture((repo, index, prepared, digest) => {
    assert.equal(installIndex({ index, digest, prepared }), true);
    assert.deepEqual(readFileSync(index), prepared);
    assert.equal(execFileSync("git", ["show", ":file"], { cwd: repo, encoding: "utf8" }), "prepared\n");
    assert.equal(existsSync(`${index}.lock`), false);
  });
});

test("preserves a later staged deletion and cleans up its own lock", () => {
  fixture((repo, index, prepared, digest) => {
    execFileSync("git", ["rm", "--cached", "file"], { cwd: repo, stdio: "pipe" });
    const later = readFileSync(index);
    assert.equal(installIndex({ index, digest, prepared }), false);
    assert.deepEqual(readFileSync(index), later);
    assert.equal(
      execFileSync("git", ["diff", "--cached", "--name-status"], { cwd: repo, encoding: "utf8" }),
      "D\tfile\n",
    );
    assert.equal(existsSync(`${index}.lock`), false);
  });
});

test("never removes a lock owned by another process", () => {
  fixture((_repo, index, prepared, digest) => {
    writeFileSync(`${index}.lock`, "foreign lock", { flag: "wx" });
    const before = readFileSync(index);
    assert.throws(() => installIndex({ index, digest, prepared }), { code: "EEXIST" });
    assert.deepEqual(readFileSync(index), before);
    assert.equal(readFileSync(`${index}.lock`, "utf8"), "foreign lock");
  });
});

test("checks the binding under the native lock before publishing the prepared index", () => {
  fixture((_repo, index, prepared, digest) => {
    let checked = false;
    assert.equal(
      installIndex({
        index,
        digest,
        prepared,
        beforeReplace: () => {
          checked = true;
          assert.equal(existsSync(`${index}.lock`), true);
          assert.deepEqual(readFileSync(`${index}.lock`), prepared);
          assert.notDeepEqual(readFileSync(index), prepared);
        },
      }),
      true,
    );
    assert.equal(checked, true);
  });
});

test("a failed binding check leaves the original index and removes the owned lock", () => {
  fixture((_repo, index, prepared, digest) => {
    const before = readFileSync(index);
    assert.throws(
      () =>
        installIndex({
          index,
          digest,
          prepared,
          beforeReplace: () => {
            throw new Error("binding changed");
          },
        }),
      /binding changed/,
    );
    assert.deepEqual(readFileSync(index), before);
    assert.equal(existsSync(`${index}.lock`), false);
  });
});

test("never checks or advances the ref when the preimage has changed", () => {
  fixture((_repo, index, prepared, digest) => {
    writeFileSync(index, "changed");
    let called = false;
    assert.equal(
      installIndex({
        index,
        digest,
        prepared,
        beforeReplace: () => {
          called = true;
        },
      }),
      false,
    );
    assert.equal(called, false);
  });
});

test("cleans up its lock when the index cannot be read", () => {
  fixture((_repo, index, prepared, digest) => {
    rmSync(index);
    assert.throws(() => installIndex({ index, digest, prepared }), { code: "ENOENT" });
    assert.equal(existsSync(`${index}.lock`), false);
    assert.equal(existsSync(index), false);
  });
});
