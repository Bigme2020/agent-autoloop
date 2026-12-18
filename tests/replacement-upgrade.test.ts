// Failure modes: pre-upgrade publishers replace already dispatched decisions, or lose timestamp-based card scope.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { decide } from "../kernel/decide.ts";
import { empty, evolve, rows, type Fact } from "../kernel/evolve.ts";
import { commit, openView } from "../kernel/store.ts";
import { parseRules } from "../protocol/rules.ts";

const env = { secret: "secret", publicUrl: "https://hub.test" };
const rules = parseRules(readFileSync(new URL("./rules.fixture.json", import.meta.url), "utf8"), 0, "UTC");
const ask = { title: "问题", text: "内容", options: ["是", "否"] };

for (const mode of ["old-claim", "fresh-claim", "ordinary-receipt"] as const)
  test(`${mode} handles cards and claims without ordering sequences`, () => {
    let view = empty();
    let now = 1000;
    let legacy = true;
    const act = (type: string, ...args: unknown[]) => {
      const result = decide(view, { type, args }, now++, env);
      const recorded = structuredClone(result.facts);
      if (legacy)
        for (const fact of recorded)
          for (const change of fact.changes) {
            if (change.row && change.table === "runs") delete change.row.claimed_seq;
            if (change.row && change.table === "cards") {
              delete change.row.created_seq;
              delete change.row.decided_seq;
            }
          }
      view = evolve(view, recorded);
      return result.value;
    };
    act("rules", rules);
    act("ingest", "app", { id: "first", type: "feedback.new", subject: "a" });
    const first = act("claimNext", "w1", "first");
    act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
    const old = rows(view, "cards")[0].id;
    act("ingest", "app", { id: "publisher", type: "feedback.new", subject: "a" });
    if (mode === "fresh-claim") legacy = false;
    const publisher = act("claimNext", "w1", "publisher");
    legacy = false;
    const receipt = mode === "ordinary-receipt" ? ask : { ...ask, title: "新问题", replaces: [old] };
    const result = act("finish", publisher.run, publisher.token, { outcome: "done", ask: [receipt] });
    if (mode === "old-claim") {
      assert.deepEqual(result.rejected, [{ card: old, reason: "无法确认卡片先后顺序，不能替换" }]);
      assert.equal(rows(view, "cards").length, 1);
    } else {
      assert.deepEqual(result.rejected, []);
      assert.equal(view.get("cards", old)!.state, mode === "fresh-claim" ? "closed" : "open");
    }
    view.close();
  });

test("a legacy claim keeps timestamp-based open and resolve scope", () => {
  let view = empty();
  let now = 1000;
  let legacy = true;
  const act = (type: string, ...args: unknown[]) => {
    const result = decide(view, { type, args }, now++, env);
    const facts = structuredClone(result.facts);
    if (legacy)
      for (const fact of facts)
        for (const change of fact.changes) {
          if (change.row && change.table === "runs") delete change.row.claimed_seq;
          if (change.row && change.table === "cards") delete change.row.created_seq;
        }
    view = evolve(view, facts);
    return result.value;
  };
  act("rules", rules);
  act("ingest", "app", { id: "first", type: "feedback.new", subject: "a" });
  const first = act("claimNext", "w1", "first");
  act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
  act("ingest", "app", { id: "next", type: "feedback.new", subject: "a" });
  act("claimNext", "w1", "next");
  legacy = false;
  const job = act("claimNext", "w1", "next");
  assert.equal(job.context.open.length, 1);
  const id = job.context.open[0].card;
  assert.deepEqual(
    act("finish", job.run, job.token, { outcome: "done", resolve: [{ card: id, reason: "已核实" }] }).rejected,
    [],
  );
  assert.equal(view.get("cards", id)!.state, "closed");
  view.close();
});

test("old claims cannot publish replacements when historical dispatch is unknown", () => {
  const directory = mkdtempSync(join(tmpdir(), "replacement-upgrade-"));
  let db = new DatabaseSync(join(directory, "hub.db"));
  let view = openView(db, "test");
  let now = 1000;
  let oldFormat = true;
  const act = (type: string, ...args: unknown[]) => {
    const result = decide(view, { type, args }, now++, env);
    const recorded = structuredClone(result.facts);
    if (oldFormat)
      for (const fact of recorded)
        for (const change of fact.changes) {
          if (change.row && change.table === "runs") delete change.row.answer_dispatch_tracking;
          if (change.row && change.table === "cards") delete change.row.answer_dispatched;
        }
    view = commit(db, view, () => recorded);
    return result.value;
  };
  act("rules", rules);
  act("ingest", "app", { id: "a", type: "feedback.new", subject: "a" });
  const first = act("claimNext", "w1", "first");
  act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
  const old = rows(view, "cards")[0].id;
  act("ingest", "app", { id: "publisher", type: "feedback.new", subject: "a" });
  const publisher = act("claimNext", "w1", "publisher");
  act("answer", old, { choice: 0 });
  now += 302_000;
  act("heartbeat", "w1", []);
  act("sweep");
  const worker = act("claimNext", "w1", "answer");
  assert.equal(worker.context.answers[0].card, old);
  act("finish", worker.run, worker.token, { outcome: "done" });
  oldFormat = false;
  db.close();
  db = new DatabaseSync(join(directory, "hub.db"));
  view = openView(db, "test");
  const count = rows(view, "cards").length;
  const receipt = { outcome: "done", ask: [{ ...ask, replaces: [old] }] };
  const result = act("finish", publisher.run, publisher.token, receipt);
  assert.deepEqual(result.rejected, [{ card: old, reason: "无法确认回答是否已派出，不能替换" }]);
  assert.equal(rows(view, "cards").length, count);
  assert.deepEqual(act("finish", publisher.run, publisher.token, receipt).rejected, result.rejected);
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

for (const mode of ["old-replay", "old-receipt", "fresh"] as const)
  test(`${mode} preserves upgrade compatibility`, () => {
    let view = empty();
    let now = 1000;
    const facts: Fact[] = [];
    let oldFormat = true;
    const act = (type: string, ...args: unknown[]) => {
      const result = decide(view, { type, args }, now++, env);
      const recorded = structuredClone(result.facts);
      if (oldFormat)
        for (const fact of recorded)
          for (const change of fact.changes) {
            if (change.row && change.table === "runs") delete change.row.answer_dispatch_tracking;
            if (change.row && change.table === "cards") delete change.row.answer_dispatched;
          }
      facts.push(...recorded);
      view = evolve(view, recorded);
      return result.value;
    };
    act("rules", rules);
    act("ingest", "app", { id: "first", type: "feedback.new", subject: "a" });
    const first = act("claimNext", "w1", "first");
    act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
    const old = rows(view, "cards")[0].id;
    act("ingest", "app", { id: "publisher", type: "feedback.new", subject: "a" });
    let publisher = mode === "fresh" ? null : act("claimNext", "w1", "publisher");
    oldFormat = false;
    const rebuilt = evolve(empty(), facts);
    view.close();
    view = rebuilt;
    if (mode === "fresh" || mode === "old-replay") publisher = act("claimNext", "w1", "publisher");
    act("answer", old, { choice: 0 });
    const replacement = mode === "old-receipt" ? ask : { ...ask, replaces: [old] };
    const result = act("finish", publisher.run, publisher.token, { outcome: "done", ask: [replacement] });
    if (mode === "old-replay") {
      assert.deepEqual(result.rejected, [{ card: old, reason: "无法确认回答是否已派出，不能替换" }]);
      assert.equal(rows(view, "cards").length, 1);
    } else {
      assert.deepEqual(result.rejected, []);
      assert.equal(rows(view, "cards").length, 2);
      assert.equal(Boolean(view.get("cards", old)!.superseded_by), mode === "fresh");
    }
    view.close();
  });
