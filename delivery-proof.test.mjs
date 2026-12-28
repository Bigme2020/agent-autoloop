// Prevent unowned summaries from authorizing a delivery when receiver records are unavailable.
import test from "node:test";
import assert from "node:assert/strict";
import { orderReader } from "./orders.mjs";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

test("a delivery-shaped discussion without local proof is not a delivery", async () => {
  const commit = "a".repeat(40);
  const state = { runs: [{ id: 1, rule: "issue-tracker-receive", state: "done", events: [{ source: "issue-tracker", subject: "ticket" }], summary: `检查通过，本地提交 ${commit}；讨论内容` }], cards: [], recentCards: [] };
  const [order] = await orderReader("/nonexistent-receiver")(state, async () => [], { includeLocal: false });
  assert.equal(order.commit, undefined);
  assert.equal(order.history[0].kind, "run");
});

test("installed receiver record binds a delivery to its own turn in lean reads", async t => {
  const home = await mkdtemp(join(tmpdir(), "delivery-proof-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const repo = join(home, "repo");
  await mkdir(repo);
  execFileSync("git", ["init", "-q", repo]);
  await writeFile(join(home, "receiver.draft.json"), JSON.stringify({ repo }));
  const workspace = join(repo, ".git", "issue-tracker-workspaces");
  await mkdir(join(workspace, "turns"), { recursive: true });
  await mkdir(join(workspace, "commit-intents"));
  await mkdir(join(workspace, "receipts"));
  const key = createHash("sha256").update("issue-receiver-run:1").digest("hex");
  const commit = "a".repeat(40);
  await writeFile(join(workspace, "turns", "1.json"), JSON.stringify({ key }));
  await writeFile(join(workspace, "commit-intents", `${key}.json`), JSON.stringify({ itemId: "ticket", commit, installed: commit }));
  const summary = `检查通过，本地提交 ${commit}；${'长'.repeat(600)}`;
  await writeFile(join(workspace, "receipts", `${key}.txt`), `${summary}\n`);
  const run = id => ({ id, rule: "issue-tracker-receive", state: "done", events: [{ source: "issue-tracker", subject: "ticket" }], summary: summary.slice(0, 500) });
  const state = { runs: [{ ...run(2), summary: '讨论内容' }, run(1)], cards: [], recentCards: [] };
  for (const includeLocal of [true, false]) {
    const [order] = await orderReader(home)(state, async () => [], { includeLocal });
    assert.equal(order.commit, commit);
    assert.equal(order.history.find(entry => entry.kind === "commit").runId, 1);
    assert.ok(order.history.some(entry => entry.kind === "run" && entry.run.id === 2));
    state.runs[0].summary = run(2).summary;
    const [ordinary] = await orderReader(home)(state, async () => [], { includeLocal });
    assert.equal(ordinary.commit, commit);
    state.runs[0].summary = '待你处理：回写中断';
    const newerKey = createHash("sha256").update("issue-receiver-run:2").digest("hex");
    const newerCommit = 'b'.repeat(40);
    await mkdir(join(workspace, 'deliveries'), { recursive: true });
    await writeFile(join(workspace, 'turns', '2.json'), JSON.stringify({ key: newerKey }));
    await writeFile(join(workspace, 'commit-intents', `${newerKey}.json`), JSON.stringify({ itemId: 'ticket', commit: newerCommit, installed: newerCommit }));
    await writeFile(join(workspace, 'deliveries', '2.json'), JSON.stringify({ itemId: 'ticket', commit: newerCommit, intentKey: newerKey, turnKey: newerKey }));
    const [uncertain] = await orderReader(home)(state, async () => [], { includeLocal });
    assert.equal(uncertain.commit, undefined);
    const pointerFile = join(workspace, 'deliveries', '2.json');
    await writeFile(pointerFile, '{');
    const [damaged] = await orderReader(home)(state, async () => [], { includeLocal });
    assert.equal(damaged.commit, undefined);
    assert.equal(damaged.history.find(entry => entry.kind === 'commit')?.commit, commit);
    await rm(pointerFile);
    await mkdir(pointerFile);
    const [unreadable] = await orderReader(home)(state, async () => [], { includeLocal });
    assert.equal(unreadable.commit, undefined);
    await rm(pointerFile, { recursive: true });
    await writeFile(pointerFile, JSON.stringify({ itemId: 'ticket', commit: newerCommit, intentKey: newerKey, turnKey: newerKey }));
    await writeFile(join(workspace, 'deliveries', '1.json'), JSON.stringify({ itemId: 'ticket', commit, intentKey: key, turnKey: '0'.repeat(64) }));
    const [contradictory] = await orderReader(home)(state, async () => [], { includeLocal });
    assert.equal(contradictory.commit, undefined);
    assert.ok(!contradictory.history.some(entry => entry.kind === 'commit' && entry.runId === 1));
    await rm(join(workspace, 'deliveries', '1.json'));
    await rm(join(workspace, 'deliveries', '2.json'));
    const [installedWithoutPointer] = await orderReader(home)(state, async () => [], { includeLocal });
    assert.equal(installedWithoutPointer.commit, undefined);
    await rm(join(workspace, 'commit-intents', `${newerKey}.json`));
    state.runs[0].summary = '讨论内容';
  }
});
