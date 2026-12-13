// Failure modes: stop wins after recovery's last eligibility read but before ref CAS; after a pre-stop CAS, stop blocks repair of the already-advanced ref's index; rewound refs and missing latest install proof must not trigger install or marking.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installCommitUnderStopFence } from "../examples/recipes/issue-tracker/commit-install-fence.ts";
import { stopFencePath } from "../examples/recipes/issue-tracker/stop-fence.ts";

const itemId = "A-13";
const head = "a".repeat(40);
const commit = "b".repeat(40);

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
          mode: "installed-writeback",
          journalUnchanged: () => true,
          currentRef: () => ref,
          advanceRef: () => calls.push("advance"),
          validateRecoveryIndex: () => calls.push("validate"),
          proveInstalled: () => true,
          markInstalled: () => calls.push("mark"),
          installIndex: () => calls.push("index"),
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
          mode: "installed-writeback",
          journalUnchanged: () => true,
          currentRef: () => commit,
          advanceRef: () => calls.push("advance"),
          validateRecoveryIndex: () => calls.push("validate"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("mark"),
          installIndex: () => calls.push("index"),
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
          journalUnchanged: () => true,
          currentRef: () => head,
          advanceRef: () => calls.push("advance"),
          validateRecoveryIndex: () => calls.push("validate"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("mark"),
          installIndex: () => calls.push("index"),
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
    assert.throws(
      () =>
        installCommitUnderStopFence({
          stateDirectory,
          itemId,
          markerPath: marker,
          head,
          commit,
          journalUnchanged: () => true,
          currentRef: () => ref,
          advanceRef: (expected, next) => {
            assert.equal(expected, head);
            ref = next;
          },
          validateRecoveryIndex: () => calls.push("validate"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("mark"),
          installIndex: () => {
            if (first) {
              first = false;
              throw new Error("simulated index failure after ref CAS");
            }
          },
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
          journalUnchanged: () => true,
          currentRef: () => ref,
          advanceRef: () => calls.push("must-not-advance"),
          validateRecoveryIndex: () => calls.push("validate-repair"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("must-not-mark"),
          installIndex: () => calls.push("must-not-repair"),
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
          journalUnchanged: () => false,
          currentRef: () => ref,
          advanceRef: () => calls.push("must-not-advance"),
          validateRecoveryIndex: () => calls.push("must-not-validate"),
          proveInstalled: () => false,
          markInstalled: () => calls.push("must-not-mark"),
          installIndex: () => calls.push("must-not-repair"),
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
          journalUnchanged: () => true,
          currentRef: () => ref,
          advanceRef: () => calls.push("must-not-advance"),
          validateRecoveryIndex: () => calls.push("validate-installed-stop"),
          proveInstalled: () => true,
          markInstalled: () => calls.push("must-not-mark"),
          installIndex: () => calls.push("must-not-repair"),
        }),
      /Unsafe stopped commit index repair/,
    );
    assert.deepEqual(calls, ["validate-repair", "validate-installed-stop"]);
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});
