// Prevent a recovered delivery from losing its original intent, or an unrelated answer from claiming it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { orderReader } from "./orders.mjs";

test("answered continuation binds the recovered delivery to the installed intent", async t => {
  const home = await mkdtemp(join(tmpdir(), "recovered-proof-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const repo = join(home, "repo");
  await mkdir(repo);
  execFileSync("git", ["init", "-q", repo]);
  await writeFile(join(home, "receiver.draft.json"), JSON.stringify({ repo }));
  const workspace = join(repo, ".git", "issue-tracker-workspaces");
  for (const name of ["turns", "receipts", "commit-intents", "continuations", "deliveries"]) await mkdir(join(workspace, name), { recursive: true });
  const digest = text => createHash("sha256").update(text).digest("hex");
  const key = digest("issue-receiver-run:2"), oldKey = digest("issue-receiver-run:1");
  const token = "c".repeat(64), commit = "a".repeat(40), reference = `issue-tracker-dispatch:${"d".repeat(64)}`;
  const summary = `检查通过，本地提交 ${commit}；完成`;
  await writeFile(join(workspace, "turns", "2.json"), JSON.stringify({ key }));
  await writeFile(join(workspace, "receipts", `${key}.txt`), `${summary}\n`);
  await writeFile(join(workspace, "commit-intents", `${oldKey}.json`), JSON.stringify({ itemId: "ticket", commit, installed: commit, reference }));
  await writeFile(join(workspace, "continuations", `${token}.json`), JSON.stringify({ intentKey: oldKey, reference, answers: [] }));
  const state = { runs: [{ id: 2, rule: "issue-tracker-receive", state: "done", events: [{ source: "issue-tracker", subject: "ticket" }], summary }], cards: [], recentCards: [] };
  const changes = [{ table: "run_events", key: "2:10", row: { run_id: 2, event_id: 10 } }, { table: "cards", row: { id: 5, source: "issue-tracker", rule: "issue-tracker-receive", lane: "ticket", answer_event: 10, about: `${reference}\nissue-continuation:${token}` } }];
  const [withoutPointer] = await orderReader(home)(state, async () => [{ seq: 1, changes }], { includeLocal: false });
  assert.equal(withoutPointer.commit, undefined);
  await writeFile(join(workspace, "deliveries", "2.json"), JSON.stringify({ itemId: "ticket", commit, intentKey: oldKey, turnKey: key }));
  const [order] = await orderReader(home)(state, async () => [{ seq: 1, changes }], { includeLocal: false });
  assert.equal(order.commit, commit);
  await writeFile(join(workspace, "deliveries", "2.json"), JSON.stringify({ itemId: "ticket", commit, intentKey: oldKey, turnKey: "0".repeat(64) }));
  const [unrelated] = await orderReader(home)(state, async () => [{ seq: 1, changes }], { includeLocal: false });
  assert.equal(unrelated.commit, undefined);
});
