// Failure mode: a replacement loses a concurrent answer, affects another lane, or invalidates a card without being published.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decide } from "../kernel/decide.ts";
import { empty, evolve, rows } from "../kernel/evolve.ts";
import { parseRules } from "../protocol/rules.ts";

const env = { secret: "secret", publicUrl: "https://hub.test" };
const rules = parseRules(readFileSync(new URL("./rules.fixture.json", import.meta.url), "utf8"), 0, "UTC");
test("an answer committed before a same-millisecond claim is not concurrent", () => {
  let view = empty();
  let now = 10000;
  const act = (type: string, ...args: unknown[]) => {
    const result = decide(view, { type, args }, now, env);
    view = evolve(view, result.facts);
    return result.value;
  };
  const ask = { title: "问题", text: "内容", options: ["是", "否"] };
  act("rules", rules);
  act("ingest", "app", { id: "a", type: "feedback.new", subject: "a" });
  const first = act("claimNext", "w1", "first");
  act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
  const old = rows(view, "cards")[0].id;
  act("answer", old, { choice: 0 });
  act("claimNext", "w1", "answer");
  now += 302_000;
  act("heartbeat", "w1", []);
  act("sweep");
  now = 10000;
  act("ingest", "app", { id: "next", type: "feedback.new", subject: "a" });
  const publisher = act("claimNext", "w1", "publisher");
  const result = act("finish", publisher.run, publisher.token, { outcome: "done", ask: [{ ...ask, replaces: [old] }] });
  assert.deepEqual(result.rejected, [{ card: old, reason: "不在本轮核对范围" }]);
  assert.equal(rows(view, "cards").filter((card) => card.kind === "ask").length, 2);
  view.close();
});

test("a card created after the claim is out of scope even when the clock goes backwards", () => {
  let view = empty();
  let now = 10000;
  const act = (type: string, ...args: unknown[]) => {
    const result = decide(view, { type, args }, now, env);
    view = evolve(view, result.facts);
    return result.value;
  };
  const ask = { title: "问题", text: "内容", options: ["是", "否"] };
  act("rules", rules);
  act("ingest", "app", { id: "publisher", type: "feedback.new", subject: "a" });
  const publisher = act("claimNext", "w1", "publisher");
  now += 302_000;
  act("heartbeat", "w1", []);
  act("sweep");
  now = 9000;
  act("ingest", "app", { id: "later", type: "feedback.new", subject: "a" });
  const later = act("claimNext", "w1", "later");
  act("finish", later.run, later.token, { outcome: "done", ask: [ask] });
  const card = rows(view, "cards").find((item) => item.kind === "ask")!.id;
  const result = act("finish", publisher.run, publisher.token, {
    outcome: "done",
    ask: [{ ...ask, title: "替代问题", replaces: [card] }],
  });
  assert.deepEqual(result.rejected, [{ card, reason: "不在本轮核对范围" }]);
  assert.equal(view.get("cards", card)!.state, "open");
  view.close();
});

test("a backwards clock does not hide an answer committed after the publisher claim", () => {
  let view = empty();
  let now = 10000;
  const act = (type: string, ...args: unknown[]) => {
    const result = decide(view, { type, args }, now, env);
    view = evolve(view, result.facts);
    return result.value;
  };
  const ask = { title: "问题", text: "内容", options: ["是", "否"] };
  act("rules", rules);
  act("ingest", "app", { id: "a", type: "feedback.new", subject: "a" });
  const first = act("claimNext", "w1", "first");
  act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
  const old = rows(view, "cards")[0].id;
  act("ingest", "app", { id: "next", type: "feedback.new", subject: "a" });
  now = 20000;
  const publisher = act("claimNext", "w1", "publisher");
  now = 15000;
  act("answer", old, { choice: 0 });
  const result = act("finish", publisher.run, publisher.token, { outcome: "done", ask: [{ ...ask, replaces: [old] }] });
  assert.deepEqual(result.rejected, []);
  assert.ok(view.get("cards", old)!.superseded_by);
  view.close();
});

test("published replacement records a concurrent answer and rejects another lane", () => {
  let view = empty();
  let now = 1000;
  const act = (type: string, ...args: unknown[]) => {
    const result = decide(view, { type, args }, now++, env);
    view = evolve(view, result.facts);
    return result.value;
  };
  const ask = { title: "问题", text: "内容", options: ["是", "否"] };
  act("rules", rules);
  act("ingest", "app", { id: "a", type: "feedback.new", subject: "a" });
  const first = act("claimNext", "w1", "first");
  act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
  const old = rows(view, "cards")[0].id;
  act("ingest", "app", { id: "b", type: "feedback.new", subject: "b" });
  const other = act("claimNext", "w1", "other");
  act("finish", other.run, other.token, { outcome: "done", ask: [ask] });
  const foreign = rows(view, "cards").find((card) => card.id !== old)!.id;
  act("ingest", "app", { id: "next", type: "feedback.new", subject: "a" });
  const publisher = act("claimNext", "w1", "publisher");
  act("answer", old, { choice: 0 });
  const result = act("finish", publisher.run, publisher.token, {
    outcome: "done",
    ask: [{ ...ask, replaces: [old, foreign] }],
  });
  assert.equal(result.rejected[0].card, foreign);
  const newer = rows(view, "cards").find((card) => card.id !== old && card.id !== foreign)!;
  assert.equal(view.get("cards", foreign)!.state, "open");
  act("resolve", newer.id, "已完成", "本人");
  const followup = act("claimNext", "w1", "followup");
  assert.equal(followup.context.answers[0].supersededBy, newer.id);
  assert.equal(followup.context.answers[0].choice, 0);
  view.close();
});

for (const status of ["claimed", "completed", "failed"] as const)
  test(`late unknown publisher cannot replace an answer already ${status}`, () => {
    let view = empty();
    const facts: Parameters<typeof evolve>[1] extends Iterable<infer F> ? F[] : never = [];
    let now = 1000;
    const act = (type: string, ...args: unknown[]) => {
      const result = decide(view, { type, args }, now++, env);
      facts.push(...result.facts);
      view = evolve(view, result.facts);
      return result.value;
    };
    const ask = { title: "问题", text: "内容", options: ["是", "否"] };
    act("rules", rules);
    act("ingest", "app", { id: "a", type: "feedback.new", subject: "a" });
    const first = act("claimNext", "w1", "first");
    act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
    const old = rows(view, "cards")[0].id;
    act("ingest", "app", { id: "next", type: "feedback.new", subject: "a" });
    const publisher = act("claimNext", "w1", "publisher");
    act("answer", old, { choice: 0 });
    now += 302_000;
    act("heartbeat", "w1", []);
    act("sweep");
    const worker = act("claimNext", "w1", "answer");
    assert.equal(worker.context.answers[0].card, old);
    if (status !== "claimed")
      act("finish", worker.run, worker.token, { outcome: status === "failed" ? "failed" : "done" });
    const rebuilt = evolve(empty(), facts);
    view.close();
    view = rebuilt;
    const receipt = { outcome: "done", ask: [{ ...ask, key: "replacement", replaces: [old] }] };
    const result = act("finish", publisher.run, publisher.token, receipt);
    assert.deepEqual(result.rejected, [{ card: old, reason: "回答已派出，不能替换" }]);
    assert.equal(view.get("cards", old)!.superseded_by, undefined);
    assert.equal(
      rows(view, "cards").some((card) => card.key?.includes("replacement")),
      false,
    );
    assert.deepEqual(act("finish", publisher.run, publisher.token, receipt).rejected, result.rejected);
    view.close();
  });

test("fresh answer merged into a failed retry remains replaceable", () => {
  let view = empty();
  let now = 1000;
  const act = (type: string, ...args: unknown[]) => {
    const result = decide(view, { type, args }, now++, env);
    view = evolve(view, result.facts);
    return result.value;
  };
  const ask = { title: "问题", text: "内容", options: ["是", "否"] };
  act("rules", rules);
  act("ingest", "app", { id: "a", type: "feedback.new", subject: "a" });
  const first = act("claimNext", "w1", "first");
  act("finish", first.run, first.token, { outcome: "done", ask: [ask] });
  const old = rows(view, "cards")[0].id;
  act("ingest", "app", { id: "publisher", type: "feedback.new", subject: "a" });
  const publisher = act("claimNext", "w1", "publisher");
  now += 302_000;
  act("heartbeat", "w1", []);
  act("sweep");
  act("ingest", "app", { id: "retry", type: "feedback.new", subject: "a" });
  const retry = act("claimNext", "w1", "retry");
  assert.equal(retry.context.answers.length, 0);
  act("answer", old, { choice: 0 });
  act("finish", retry.run, retry.token, { outcome: "failed" });
  const result = act("finish", publisher.run, publisher.token, {
    outcome: "done",
    ask: [{ ...ask, key: "replacement", replaces: [old] }],
  });
  assert.deepEqual(result.rejected, []);
  const replacement = rows(view, "cards").find((card) => card.key?.includes("replacement"))!;
  now += 302_000;
  const followup = act("claimNext", "w1", "followup");
  assert.equal(followup.context.answers[0].supersededBy, replacement.id);
  view.close();
});

test("duplicate once publication leaves its predecessor open", () => {
  let view = empty();
  let now = 1000;
  const act = (type: string, ...args: unknown[]) => {
    const result = decide(view, { type, args }, now++, env);
    view = evolve(view, result.facts);
    return result.value;
  };
  act("rules", rules);
  act("ingest", "app", { id: "a", type: "feedback.new", subject: "a" });
  const first = act("claimNext", "w1", "first");
  const ask = { title: "问题", text: "内容", options: ["是", "否"] };
  act("finish", first.run, first.token, { outcome: "done", ask: [ask, { ...ask, key: "once", once: true }] });
  const old = rows(view, "cards").find((card) => !card.key.startsWith("ask-once:"))!;
  act("ingest", "app", { id: "next", type: "feedback.new", subject: "a" });
  const next = act("claimNext", "w1", "next");
  act("finish", next.run, next.token, {
    outcome: "done",
    ask: [{ ...ask, key: "once", once: true, replaces: [old.id] }],
  });
  assert.equal(view.get("cards", old.id)!.state, "open");
  assert.equal(view.get("cards", old.id)!.superseded_by, undefined);
  act("ingest", "app", { id: "replace", type: "feedback.new", subject: "a" });
  const replace = act("claimNext", "w1", "replace");
  act("finish", replace.run, replace.token, { outcome: "done", ask: [{ ...ask, replaces: [old.id] }] });
  const closed = view.get("cards", old.id)!;
  assert.equal(closed.state, "closed");
  assert.equal(view.get("cards", closed.superseded_by)!.state, "open");
  view.close();
});
