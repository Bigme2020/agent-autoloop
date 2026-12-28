// Prevent cross-ticket answers, lost history and reporting a finished turn as delivery.
import test from "node:test";
import assert from "node:assert/strict";
import { buildOrders, orderReader, explainFailure, terminalWarning } from "./orders.mjs";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { deliveredRuns, receiverFixture } from "./test-delivery-fixture.mjs";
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
  assert.equal(buildOrders(s, rows, deliveredRuns(s.runs))[0].status, "已本地提交");
});
test("feedback retains the latest genuine delivery through later turns and stops", () => {
  const first = { ...run(1, "a"), summary: `检查通过，本地提交 ${"a".repeat(40)}；完成` };
  const feedback = { ...run(2, "a", "claimed"), summary: "讨论中" };
  const s = { runs: [feedback, first], cards: [], recentCards: [] };
  let order = buildOrders(s, [], deliveredRuns([first]))[0];
  assert.equal(order.commit, "a".repeat(40));
  assert.equal(order.status, "处理中");
  feedback.state = "done";
  feedback.summary = "讨论回复：保持原样";
  order = buildOrders(s, [], deliveredRuns([first]))[0];
  assert.equal(order.commit, "a".repeat(40));
  assert.equal(order.status, "已本地提交");
  feedback.summary = "工作项已停止，不能继续";
  order = buildOrders(s, [], deliveredRuns([first]))[0];
  assert.equal(order.commit, "a".repeat(40));
  assert.equal(order.status, "已停止");
});
test("feedback events stay with their matching work item and turn", async () => {
  const feedback = { ...run(2, "a"), summary: "讨论回复：因为空间不足" };
  const detail = { id: "event-1", itemId: "a", commit: "a".repeat(40), kind: "discuss", text: "为什么换行？" };
  const state = { runs: [feedback, run(1, "a")], cards: [], recentCards: [] };
  const get = async path => path === '/v1/runs/2/why' ? [{ seq: 1, changes: [{ table: 'run_events', key: '2:10', row: { run_id: 2, event_id: 10 } }, { table: 'events', row: { id: 10, source: 'issue-tracker', type: 'issue.feedback', subject: 'a', key: detail.id, detail: JSON.stringify(detail) } }] }] : [];
  const [order] = await orderReader('/unused')(state, get, { includeLocal: false });
  assert.equal(order.runs[0].feedback[0].text, "为什么换行？");
});
test("real event links and receiver status bind replies to the original version", async t => {
  const home = await mkdtemp(join(tmpdir(), 'feedback-projection-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const repo = join(home, 'repo'), linked = join(home, 'linked'), dir = join(repo, '.git', 'issue-tracker-workspaces', 'feedback');
  await mkdir(repo);
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']);
  execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', '-q', linked]);
  await mkdir(dir, { recursive: true });
  await writeFile(join(home, 'receiver.draft.json'), JSON.stringify({ repo: linked }));
  const a = 'a'.repeat(40), b = 'b'.repeat(40);
  const first = { id: 'first', itemId: 'a', commit: a, kind: 'discuss', text: '旧问题' };
  const second = { id: 'second', itemId: 'a', commit: b, kind: 'revise', text: '新问题', reply: '伪造的回复' };
  const foreign = { id: 'foreign', itemId: 'a', commit: b, kind: 'discuss', text: '不属于本轮' };
  const event = (id, detail) => ({ table: 'events', row: { id, source: 'issue-tracker', key: detail.id, subject: detail.itemId, type: 'issue.feedback', detail: JSON.stringify(detail), received_at: '2025-01-01T00:00:00Z' } });
  const key = createHash('sha256').update(JSON.stringify(['issue-tracker', first.id])).digest('hex');
  await writeFile(join(dir, `${key}.status.json`), JSON.stringify({ ...first, requestHash: createHash('sha256').update(JSON.stringify(first)).digest('hex'), text: '旧问题的回复', summary: '讨论回复：旧问题的回复' }));
  const delivery = (id, commit) => ({ ...run(id, 'a'), summary: `检查通过，本地提交 ${commit}；完成` });
  const state = { runs: [{ ...run(3, 'a'), summary: '讨论回复：不能猜测归属' }, delivery(2, b), delivery(1, a)], cards: [], recentCards: [] };
  const install = await receiverFixture(home, linked);
  await install(state.runs);
  const get = async path => path === '/v1/runs/3/why' ? [{ seq: 10, changes: [event(20, first), event(21, second), event(22, foreign), { table: 'run_events', key: '3:20', row: { run_id: 3, event_id: 20 } }, { table: 'run_events', key: '3:21', row: { run_id: 3, event_id: 21 } }, { table: 'run_events', key: '3:22', row: { run_id: 3, event_id: 22 } }] }, { seq: 11, changes: [{ table: 'run_events', key: '3:22', row: null }] }] : [];
  const [order] = await orderReader(home)(state, get);
  assert.deepEqual(order.history.find(x => x.commit === a).feedback.map(x => [x.text, x.reply]), [['旧问题', '旧问题的回复']]);
  assert.deepEqual(order.history.find(x => x.commit === b).feedback.map(x => [x.text, x.reply]), [['新问题', undefined]]);
  const secondKey = createHash('sha256').update(JSON.stringify(['issue-tracker', second.id])).digest('hex');
  await writeFile(join(dir, `${secondKey}.status.json`), JSON.stringify({ id: second.id, itemId: second.itemId, commit: second.commit, kind: second.kind, requestHash: createHash('sha256').update(JSON.stringify(second)).digest('hex'), summary: '修改已完成' }));
  const [withRevision] = await orderReader(home)(state, get);
  assert.equal(withRevision.history.find(x => x.commit === b).feedback[0].reply, '修改已完成');
  await writeFile(join(dir, `${key}.status.json`), JSON.stringify({ ...first, commit: b, requestHash: createHash('sha256').update(JSON.stringify(first)).digest('hex'), text: '错误回复' }));
  const [reloaded] = await orderReader(home)(state, get);
  assert.equal(reloaded.history.find(x => x.commit === a).feedback[0].reply, undefined);
});

test("history groups verified deliveries by full commit and leaves unowned material on its turn", () => {
  const a = "a".repeat(40), b = "b".repeat(40), unknown = "c".repeat(40);
  const delivery = (id, commit) => ({ ...run(id, "a"), summary: `检查通过，本地提交 ${commit}；完成 ${id}`, createdAt: `2025-01-0${id}` });
  const discussion = { ...run(5, "a"), summary: "讨论回复", feedback: [
    { itemId: "a", commit: a, kind: "discuss", text: "旧版本" },
    { itemId: "a", commit: unknown, kind: "discuss", text: "无法归属" },
  ] };
  const runs = [discussion, delivery(4, b), delivery(3, a), delivery(2, b), delivery(1, a)];
  const [order] = buildOrders({ runs, cards: [], recentCards: [] }, [], deliveredRuns(runs));
  assert.equal(order.commit, b);
  assert.deepEqual(order.history.filter(x => x.kind === "commit").map(x => x.commit), [a, b]);
  assert.deepEqual(order.history.find(x => x.commit === a).feedback.map(x => x.text), ["旧版本"]);
  assert.equal(order.history.find(x => x.commit === a).runId, 3);
  assert.ok(order.history.some(x => x.kind === "run" && x.run.id === 1));
  assert.ok(order.history.some(x => x.kind === "run" && x.run.id === 5 && x.run.feedback.some(f => f.text === "无法归属")));
});

test("history follows displayed timestamps when runs overlap", () => {
  const s = { runs: [
    { ...run(2, "a", "queued"), createdAt: "2025-01-01T10:03:00Z" },
    { ...run(1, "a"), createdAt: "2025-01-01T10:00:00Z", finishedAt: "2025-01-01T10:05:00Z", summary: `检查通过，本地提交 ${"a".repeat(40)}；完成` },
  ], cards: [], recentCards: [] };
  assert.deepEqual(buildOrders(s, [], deliveredRuns(s.runs))[0].history.map(entry => entry.kind), ["run", "commit"]);
});

test("incomplete hashes cannot replace a verified delivery", () => {
  const s = { runs: [
    { ...run(2, "a"), summary: `检查通过，本地提交 ${"b".repeat(41)}；完成` },
    { ...run(1, "a"), summary: `检查通过，本地提交 ${"a".repeat(40)}；完成` },
  ], cards: [], recentCards: [] };
  const [order] = buildOrders(s, [], deliveredRuns(s.runs));
  assert.equal(order.commit, "a".repeat(40));
  assert.equal(order.history.filter(entry => entry.kind === "commit").length, 1);
});

test("no delivery retains ordinary turns", () => {
  const [order] = buildOrders({ runs: [run(1, "a", "failed")], cards: [], recentCards: [] }, []);
  assert.equal(order.commit, undefined);
  assert.equal(order.history[0].run.id, 1);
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
