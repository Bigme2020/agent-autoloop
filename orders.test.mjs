// Prevent cross-ticket answers, lost history and reporting a finished turn as delivery.
import test from "node:test";
import assert from "node:assert/strict";
import { buildOrders, orderReader, explainFailure, terminalWarning } from "./orders.mjs";
test("terminal preflight distinguishes missing authentication without exposing raw output", () => {
  assert.equal(terminalWarning(null), "");
  const warning = terminalWarning({
    stderr: "ERROR: Authentication required — send auth <secret> first",
  });
  assert.match(warning, /认证/);
  assert.doesNotMatch(warning, /secret/);
  assert.match(terminalWarning({ code: "ENOENT" }), /cmux/);
});
const run = (id, subject, state = "done") => ({
  id,
  rule: "issue-tracker-receive",
  state,
  events: [{ source: "issue-tracker", subject }],
});
const card = (id, lane, run_id, options, choice = null) => ({
  id,
  lane,
  run_id,
  source: "issue-tracker",
  rule: "issue-tracker-receive",
  title: "确认",
  options: JSON.stringify(options),
  choice,
  state: choice === null ? "open" : "done",
});
const fact = (table, row) => ({ changes: [{ table, row }] });
const rows = [
  fact("events", {
    source: "issue-tracker",
    type: "issue.ready",
    subject: "a",
    detail: JSON.stringify({ id: "a", title: "菜单动画" }),
  }),
  fact("cards", card(19, "a", 1, ["有设计稿", "没有设计稿"], 1)),
  fact("cards", card(45, "a", 7, ["已恢复，继续", "稍后再说"])),
  fact("cards", card(22, "b", 5, ["确认"])),
];
const state = {
  runs: [run(7, "a"), run(5, "b"), run(1, "a")],
  cards: [
    {
      id: 45,
      state: "open",
      options: ["已恢复，继续", "稍后再说"],
      title: "请核对工作项和访问权限",
    },
  ],
  recentCards: [{ id: 22, state: "closed" }],
};
test("same subject across different turns and unrelated card numbers", () => {
  const orders = buildOrders(state, rows);
  assert.equal(orders.length, 2);
  const a = orders.find((x) => x.id === "a");
  assert.equal(a.title, "菜单动画");
  assert.deepEqual(
    a.runs.map((r) => r.id),
    [7, 1],
  );
  assert.deepEqual(
    a.open.map((c) => c.id),
    [45],
  );
  assert.equal(a.design, "没有设计稿");
  assert.equal(a.status, "核对中断");
  assert.equal(orders.find((x) => x.id === "b").status, "卡片已关闭");
});
test("new turn takes over after answer, delivery needs explicit evidence", () => {
  const s = {
    ...state,
    cards: [],
    recentCards: [{ id: 45, state: "done", choice: 0 }],
    runs: [run(8, "a", "claimed"), ...state.runs],
  };
  assert.equal(buildOrders(s, rows)[0].status, "处理中");
  s.runs[0].state = "done";
  assert.equal(buildOrders(s, rows)[0].status, "待核实");
  s.runs[0].summary = "检查通过，本地提交 " + "a".repeat(40) + "；已验收";
  assert.equal(buildOrders(s, rows)[0].status, "已本地提交");
});
test("feedback retains the latest genuine delivery through later turns and stops", () => {
  const first = { ...run(1, "a"), summary: `检查通过，本地提交 ${"a".repeat(40)}；完成` };
  const feedback = { ...run(2, "a", "claimed"), summary: "讨论中" };
  const s = { runs: [feedback, first], cards: [], recentCards: [] };
  let order = buildOrders(s, [])[0];
  assert.equal(order.commit, "a".repeat(40));
  assert.equal(order.status, "处理中");
  feedback.state = "done";
  feedback.summary = "讨论回复：保持原样";
  order = buildOrders(s, [])[0];
  assert.equal(order.commit, "a".repeat(40));
  assert.equal(order.status, "已本地提交");
  feedback.summary = "工作项已停止，不能继续";
  order = buildOrders(s, [])[0];
  assert.equal(order.commit, "a".repeat(40));
  assert.equal(order.status, "已停止");
});
test("feedback events stay with their matching work item and turn", async () => {
  const feedback = { ...run(2, "a"), summary: "讨论回复：因为空间不足" };
  const detail = { id: "event-1", itemId: "a", commit: "a".repeat(40), kind: "discuss", text: "为什么换行？" };
  const state = { runs: [feedback, run(1, "a")], cards: [], recentCards: [] };
  const get = async path => path === '/v1/runs/2/why' ? [{ seq: 1, ...fact("events", { source: "issue-tracker", type: "issue.feedback", subject: "a", key: detail.id, detail: JSON.stringify(detail) }) }] : [];
  const [order] = await orderReader('/unused')(state, get, { includeLocal: false });
  assert.equal(order.runs[0].feedback[0].text, "为什么换行？");
});
test("no raw logs or credentials in error explanations", () => {
  assert.match(
    explainFailure(
      "issue receiver: ENOENT: no such file or directory, open '/tmp/secret/result.json'",
    ),
    /未返回核对结果/,
  );
  assert.equal(explainFailure("token=secret"), "");
});
