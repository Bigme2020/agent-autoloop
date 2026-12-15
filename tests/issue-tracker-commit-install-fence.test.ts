// Failure modes: stop wins after recovery's last eligibility read but before ref CAS; after a pre-stop CAS, stop blocks repair of the already-advanced ref's index; rewound refs and missing latest install proof must not trigger install or marking.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  installCommitUnderStopFence,
  installUnattemptedCommitUnderStopFence,
} from "../examples/recipes/issue-tracker/commit-install-fence.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stopFencePath } from "../examples/recipes/issue-tracker/stop-fence.ts";

const itemId = "A-13";
const head = "a".repeat(40);
const commit = "b".repeat(40);

test("unattempted installation keeps the index locked through ref commit acknowledgement", async () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-async-install-"));
  const index = join(stateDirectory, "index");
  writeFileSync(index, "original");
  let ref = head;
  let marked = false;
  try {
    await installUnattemptedCommitUnderStopFence({
      stateDirectory,
      itemId,
      head,
      commit,
      freshIndex: {
        index,
        digest: createHash("sha256").update("original").digest("hex"),
        prepared: Buffer.from("candidate"),
      },
      persistIndexAttempt: () => {},
      journalUnchanged: () => true,
      currentRef: () => ref,
      beforeAdvance: () => {},
      prepareRef: async () => {
        assert.equal(existsSync(`${index}.lock`), true);
        return {
          reflogDigest: "a".repeat(64),
          commit: async () => {
            assert.equal(readFileSync(index, "utf8"), "original");
            ref = commit;
          },
          abort: async () => {},
        };
      },
      markInstalled: () => {
        assert.equal(readFileSync(index, "utf8"), "candidate");
        marked = true;
      },
    });
    assert.equal(marked, true);
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("classified partial repair rejects a ref rewind before fence entry", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-operation-drift-"));
  const index = join(stateDirectory, "index");
  writeFileSync(index, "original");
  let ref = head;
  try {
    assert.throws(() =>
      installCommitUnderStopFence({
        stateDirectory,
        itemId,
        head,
        commit,
        mode: "install",
        expectedRef: commit,
        journalUnchanged: () => true,
        currentRef: () => ref,
        advanceRef: (_expected, next) => {
          ref = next;
        },
        validateRecoveryIndex: () => {},
        proveInstalled: () => false,
        markInstalled: () => {},
        freshIndex: {
          index,
          digest: createHash("sha256").update("original").digest("hex"),
          prepared: Buffer.from("candidate"),
        },
      }),
    );
    assert.equal(ref, head);
    assert.equal(readFileSync(index, "utf8"), "original");
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("partial recovery holds the index lock while rechecking its journal, ref, and proof", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-active-repair-"));
  const index = join(stateDirectory, "index");
  const original = Buffer.from("original");
  const prepared = Buffer.from("candidate");
  let ref = commit;
  let marked = false;
  writeFileSync(index, original);
  try {
    installCommitUnderStopFence({
      stateDirectory,
      itemId,
      head,
      commit,
      expectedRef: commit,
      mode: "install",
      freshIndex: { index, digest: createHash("sha256").update(original).digest("hex"), prepared },
      journalUnchanged: () => true,
      currentRef: () => ref,
      advanceRef: () => assert.fail("recovery must not advance the ref"),
      validateRecoveryIndex: () => assert.equal(existsSync(`${index}.lock`), true),
      proveInstalled: () => false,
      markInstalled: () => {
        marked = true;
      },
    });
    assert.deepEqual(readFileSync(index), prepared);
    assert.equal(ref, commit);
    assert.equal(marked, true);
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("partial recovery preserves index and marker on digest, journal, or ref drift", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-repair-drift-"));
  const index = join(stateDirectory, "index");
  const original = Buffer.from("original");
  const digest = createHash("sha256").update(original).digest("hex");
  let journalReads = 0;
  let refReads = 0;
  let scenario = "digest";
  let marked = false;
  const attempt = () =>
    installCommitUnderStopFence({
      stateDirectory,
      itemId,
      head,
      commit,
      expectedRef: commit,
      mode: "install",
      freshIndex: { index, digest, prepared: Buffer.from("candidate") },
      journalUnchanged: () => ++journalReads === 1 || scenario !== "journal",
      currentRef: () => (++refReads === 1 || scenario !== "ref" ? commit : head),
      advanceRef: () => assert.fail("recovery must not advance the ref"),
      validateRecoveryIndex: () => {},
      proveInstalled: () => false,
      markInstalled: () => {
        marked = true;
      },
    });
  try {
    for (scenario of ["digest", "journal", "ref"]) {
      journalReads = 0;
      refReads = 0;
      writeFileSync(index, scenario === "digest" ? "staged drift" : original);
      assert.throws(attempt);
      assert.equal(readFileSync(index, "utf8"), scenario === "digest" ? "staged drift" : "original");
      assert.equal(existsSync(`${index}.lock`), false);
      assert.equal(marked, false);
    }
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("a changed index or foreign lock cannot advance the ref", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-fenced-index-"));
  const index = join(stateDirectory, "index");
  const original = Buffer.from("original");
  const digest = createHash("sha256").update(original).digest("hex");
  let ref = head;
  const attempt = () =>
    installCommitUnderStopFence({
      stateDirectory,
      itemId,
      head,
      commit,
      expectedRef: head,
      mode: "install",
      journalUnchanged: () => true,
      currentRef: () => ref,
      advanceRef: (_expected, next) => {
        ref = next;
      },
      validateRecoveryIndex: () => {},
      proveInstalled: () => false,
      markInstalled: () => {},
      freshIndex: { index, digest, prepared: Buffer.from("candidate") },
    });
  try {
    writeFileSync(index, "changed");
    assert.throws(attempt, /Workspace index changed/);
    assert.equal(ref, head);
    writeFileSync(index, original);
    writeFileSync(`${index}.lock`, "foreign");
    assert.throws(attempt, { code: "EEXIST" });
    assert.equal(ref, head);
    assert.equal(readFileSync(`${index}.lock`, "utf8"), "foreign");
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("publishes the index before marking the commit installed", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-index-order-"));
  const index = join(stateDirectory, "index");
  let ref = head;
  let marked = false;
  const original = Buffer.from("original");
  const prepared = Buffer.from("candidate");
  writeFileSync(index, original);
  try {
    installCommitUnderStopFence({
      stateDirectory,
      itemId,
      head,
      commit,
      expectedRef: head,
      mode: "install",
      freshIndex: { index, digest: createHash("sha256").update(original).digest("hex"), prepared },
      journalUnchanged: () => true,
      currentRef: () => ref,
      advanceRef: (_expected, next) => {
        assert.equal(existsSync(`${index}.lock`), true);
        assert.deepEqual(readFileSync(index), original);
        ref = next;
      },
      validateRecoveryIndex: () => {},
      proveInstalled: () => false,
      markInstalled: () => {
        marked = true;
        assert.equal(ref, commit);
        assert.deepEqual(readFileSync(index), prepared);
        assert.equal(existsSync(`${index}.lock`), false);
      },
    });
    assert.equal(marked, true);
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("an installed writeback proof rejects a ref rewind without moving ref, index, or marker", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-rewound-install-"));
  const calls: string[] = [];
  let ref = head;
  try {
    assert.throws(
      () =>
        installCommitUnderStopFence({
          stateDirectory,
          itemId,
          head,
          commit,
          expectedRef: head,
          mode: "installed-writeback",
          journalUnchanged: () => true,
          currentRef: () => ref,
          advanceRef: () => calls.push("advance"),
          validateRecoveryIndex: () => calls.push("validate"),
          proveInstalled: () => true,
          markInstalled: () => calls.push("mark"),
        }),
      /Invalid installed commit writeback/,
    );
    assert.equal(ref, head, "the ref drift is not repaired");
    assert.equal(existsSync(stopFencePath(stateDirectory, itemId)), false, "no installed marker is written");
    assert.deepEqual(calls, []);
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("installed writeback rejects a missing latest proof without marking or changing Git state", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-missing-install-proof-"));
  const calls: string[] = [];
  try {
    assert.throws(
      () =>
        installCommitUnderStopFence({
          stateDirectory,
          itemId,
          head,
          commit,
          expectedRef: commit,
          mode: "installed-writeback",
          journalUnchanged: () => true,
          currentRef: () => commit,
          advanceRef: () => calls.push("advance"),
          validateRecoveryIndex: () => calls.push("validate"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("mark"),
        }),
      /Invalid installed commit writeback/,
    );
    assert.equal(existsSync(stopFencePath(stateDirectory, itemId)), false);
    assert.deepEqual(calls, []);
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("a stop marker written after recovery eligibility read prevents a new ref move", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-recovery-stop-"));
  const calls: string[] = [];
  try {
    const marker = stopFencePath(stateDirectory, itemId);
    writeFileSync(marker, "stop");
    assert.throws(
      () =>
        installCommitUnderStopFence({
          stateDirectory,
          itemId,
          markerPath: marker,
          head,
          commit,
          expectedRef: head,
          mode: "install",
          journalUnchanged: () => true,
          currentRef: () => head,
          advanceRef: () => calls.push("advance"),
          validateRecoveryIndex: () => calls.push("validate"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("mark"),
        }),
      /Invalid stopped commit repair/,
    );
    assert.deepEqual(calls, []);
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("after-stop recovery proves the index under fences but rejects an unsafe overwrite", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-partial-install-"));
  const calls: string[] = [];
  let ref = head;
  let first = true;
  try {
    const marker = stopFencePath(stateDirectory, itemId);
    const index = join(stateDirectory, "index");
    writeFileSync(index, "original");
    const freshIndex = {
      index,
      digest: createHash("sha256").update("original").digest("hex"),
      prepared: Buffer.from("candidate"),
    };
    assert.throws(
      () =>
        installCommitUnderStopFence({
          stateDirectory,
          itemId,
          markerPath: marker,
          head,
          commit,
          expectedRef: head,
          mode: "install",
          freshIndex,
          journalUnchanged: () => true,
          currentRef: () => ref,
          advanceRef: (expected, next) => {
            assert.equal(expected, head);
            ref = next;
            if (first) {
              first = false;
              throw new Error("simulated index failure after ref CAS");
            }
          },
          validateRecoveryIndex: () => calls.push("validate"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("mark"),
        }),
      /simulated index failure/,
    );
    writeFileSync(marker, "stop");
    assert.throws(
      () =>
        installCommitUnderStopFence({
          stateDirectory,
          itemId,
          markerPath: marker,
          head,
          commit,
          expectedRef: commit,
          mode: "install",
          journalUnchanged: () => true,
          currentRef: () => ref,
          advanceRef: () => calls.push("must-not-advance"),
          validateRecoveryIndex: () => calls.push("validate-repair"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("must-not-mark"),
        }),
      /Unsafe stopped commit index repair/,
    );
    assert.equal(ref, commit);
    assert.deepEqual(calls, ["validate-repair"]);
    assert.throws(
      () =>
        installCommitUnderStopFence({
          stateDirectory,
          itemId,
          markerPath: marker,
          head,
          commit,
          expectedRef: commit,
          mode: "install",
          journalUnchanged: () => false,
          currentRef: () => ref,
          advanceRef: () => calls.push("must-not-advance"),
          validateRecoveryIndex: () => calls.push("must-not-validate"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("must-not-mark"),
        }),
      /Invalid stopped commit repair/,
    );
    assert.deepEqual(calls, ["validate-repair"]);
    assert.throws(
      () =>
        installCommitUnderStopFence({
          stateDirectory,
          itemId,
          markerPath: marker,
          head,
          commit,
          expectedRef: commit,
          mode: "install",
          journalUnchanged: () => true,
          currentRef: () => ref,
          advanceRef: () => calls.push("must-not-advance"),
          validateRecoveryIndex: () => calls.push("validate-installed-stop"),
          proveInstalled: () => true,
          markInstalled: () => calls.push("must-not-mark"),
        }),
      /Unsafe stopped commit index repair/,
    );
    assert.deepEqual(calls, ["validate-repair", "validate-installed-stop"]);
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});
