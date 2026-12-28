// Prevent missing launch history from hiding development blockers or leaking the worker receipt.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./orders.js", import.meta.url), "utf8");
const verification = {
  id: 72,
  runId: 14,
  title: "开发结果待验证",
  text: "开发结果尚未通过提交前的验证，请核对后继续。",
  options: ["继续核对", "稍后处理"],
  state: "open",
};
const run = {
  id: 14,
  state: "done",
  steps: [],
  summary:
    "本轮停在菜单的开发前检查。当前执行账户读取任务 worktree 的 `.git` 时，`git status` 返回了 `Permission denied`。配置的 `private-tool` 对当前账户也不可读、不可执行。\nAuthorization: Bearer secret\n打开会话：run-command",
};

function render(card, runs, overrides = {}) {
  const nodes = [];
  function el(tag, text, className) {
    const node = {
      tag,
      text,
      className,
      dataset: {},
      children: [],
      append(...items) {
        this.children.push(...items);
      },
      replaceChildren(...items) {
        this.children = items;
      },
      addEventListener(name, callback) { this[name] = callback; },
      showModal() { this.open = true; },
      focus() {}, after() {},
      setAttribute() {},
      removeAttribute() {},
      scrollBy() {},
      getBoundingClientRect: () => ({ left: 0 }),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    nodes.push(node);
    return node;
  }
  const renderOrder = runInNewContext(source + "\nrenderOrder", {
    el,
    get: (id) => id === "evidence-dialog" ? { querySelector: () => ({ removeAttribute() {} }) } : el(id),
    badge: (label) => el("badge", label),
    timestamp: () => el("time"),
    runState: (run) => run.state,
    time: () => "",
    cancelButton: () => el("button"),
    timelineEntry: (title) => el("li", title),
    answerPanel: () => el("form"),
    answerErrors: new Map(),
    answering: new Set(),
  });
  const main = el("main");
  renderOrder(main, {
    id: "a",
    title: "菜单",
    open: [card],
    cards: [card],
    runs,
    active: [],
    status: "等你确认",
    approval: { choice: 0 },
    development: false,
    ...overrides,
  });
  const button = nodes.find(n => n.className === "history-record" && n.children[1]?.children[0]?.text === `第 ${card.runId} 轮`);
  button?.click();
  const text = (node) => node
    ? [node.text, ...node.children.map(text)].filter(Boolean).join(" ")
    : "";
  return {
    all: text(main),
    header: text(nodes.find((n) => n.tag === "badge")),
    steps: text(nodes.find((n) => n.className === "order-steps")),
    prompt: text(nodes.find((n) => n.className === "order-next") ?? el("p")),
    details: text(nodes.find((n) => n.dataset.section === `run-${card.runId}`)),
  };
}

test("unmatched feedback keeps its verified reply on the original round", () => {
  const card = { ...verification, title: "确认范围", state: "decided" };
  const view = render(card, [{ ...run, summary: '本轮处理完毕', feedback: [{ kind: 'discuss', text: '旧问题', reply: '旧问题的回复' }] }], { open: [] });
  assert.match(view.details, /旧问题的回复/);
});

test("ordinary rounds keep their reply summary even when a card provides the title", () => {
  const card = { ...verification, title: "确认范围", state: "decided" };
  const view = render(card, [{ ...run, summary: "讨论回复：优惠可以叠加。" }], { open: [], active: [{ id: 15, state: "unknown" }] });
  assert.match(view.all, /讨论回复：优惠可以叠加。/);
  assert.match(view.details, /确认范围/);
});

test("verification shows the same turn's preflight failure without claiming a launch or commit", () => {
  const view = render(verification, [run]);
  assert.match(view.header, /开发与验证/);
  assert.match(view.steps, /开发 检查受阻/);
  assert.doesNotMatch(view.steps, /已启动|待启动|已提交|本地检查通过/);
  for (const text of [view.prompt, view.details]) {
    assert.match(
      text,
      /本轮摘要.*开发前检查.*(?:权限|无权).*Git.*(?:执行|运行)/,
    );
    assert.doesNotMatch(
      text,
      /git status|private-tool|secret|run-command|Bearer/,
    );
  }
  assert.ok(view.prompt.includes(verification.text));
});

test("a different turn's receipt cannot explain this card or override a later commit", () => {
  const latest = { ...run, id: 15 };
  const view = render(
    verification,
    [latest, { ...run, summary: "token=secret" }],
    { commit: "b".repeat(40) },
  );
  assert.match(view.steps, /开发 已提交/);
  assert.doesNotMatch(view.prompt, /开发前检查|secret|token/);
});

test("verification alone means pending verification, approval alone still means waiting for launch", () => {
  const pending = render(verification, [
    { ...run, summary: "待你处理：开发结果待验证" },
  ]);
  assert.match(pending.steps, /开发 待验证/);
  assert.doesNotMatch(pending.prompt, /待你处理|本轮摘要/);
  const other = render({ ...verification, title: "确认资料" }, [run]);
  assert.match(other.steps, /开发 待启动/);
  assert.doesNotMatch(other.prompt, /开发前检查/);
});

test("a generic log reason does not replace a specific recovery instruction", () => {
  const card = {
    ...verification,
    title: "请核对工作项和访问权限",
    retry: true,
    text: "设计版本已变化，请重新确认范围。",
  };
  const view = render(card, [{ ...run, reason: "工单核对程序执行失败。" }]);
  assert.ok(view.prompt.includes(card.text));
});

test("expanding a verification log cannot restore a raw summary through the receipt or activity data", async () => {
  const app = readFileSync(new URL("./app.js", import.meta.url), "utf8");
  const functions = ["timelineEntry", "renderTimeline", "renderRunLog"].map(
    (name) =>
      app.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n}`))[0],
  );
  const shown = [];
  const el = (tag, text) => {
    if (text) shown.push(text);
    return { isConnected: true, append() {}, replaceChildren() {} };
  };
  const log = runInNewContext(functions.join("\n") + "\nrenderRunLog", {
    el,
    asList: (value) => value ?? [],
    runState: () => "已完成",
    factLabels: {},
    json: async () => [
      { type: "finish", seq: 1, changes: [{ row: { result: run.summary } }] },
    ],
  });
  log(el("section"), run, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(shown.includes("finish · #1"));
  assert.doesNotMatch(shown.join(" "), /secret|git status|run-command/);
});

test("answering a card does not expose the original receipt between turns", () => {
  const view = render({ ...verification, state: "done", choice: 0 }, [run], {
    open: [],
  });
  assert.doesNotMatch(view.all, /secret|private-tool|run-command|git status/);
  assert.match(view.details, /开发前检查受阻/);
});

test("the stock access prompt still uses a more precise known failure", () => {
  const reason = "无法连接终端工作区。";
  const card = {
    ...verification,
    title: "请核对工作项和访问权限",
    retry: true,
    text: "暂时无法核对资料或继续会话，请检查连接和权限。打开会话：run-command",
  };
  const view = render(card, [{ ...run, reason }]);
  assert.ok(view.prompt.includes(reason));
  assert.doesNotMatch(view.prompt, /run-command|开发前检查/);
});

test("a successful preflight followed by an unrelated error is not a preflight blocker", () => {
  const view = render(verification, [
    { ...run, summary: "开发前检查已通过。验证部署时返回 Permission denied。" },
  ]);
  assert.match(view.steps, /开发 待验证/);
  assert.doesNotMatch(view.prompt, /检查受阻/);
});

for (const [title, text, step] of [
  [
    "未配置开发检查",
    "接单程序未配置有效的 developmentCheck，无法验证改动。请让管理员补全接收配置，再选「继续核对」。",
    "检查未配置",
  ],
  [
    "本轮没有可提交的改动",
    "任务目录与当前提交一致，未运行提交前检查。请查看原开发会话，核对未改动的原因。需要接着开发时选「继续核对」。",
    "无可提交改动",
  ],
  [
    "开发检查失败",
    "提交前检查失败，改动尚未提交。请在原开发会话核对项目检查，修复后选「继续核对」。",
    "检查失败",
  ],
]) {
  test(`${title} keeps the receiver's explanation and development stage`, () => {
    const card = { ...verification, title, text };
    const latest = {
      ...run,
      summary: "token=secret",
      reason: "工单核对程序执行失败。",
    };
    const view = render(card, [latest]);
    assert.match(view.header, /开发与验证/);
    assert.ok(view.steps.includes(`开发 ${step}`));
    assert.doesNotMatch(view.steps, /已提交|本地检查通过/);
    for (const section of [view.prompt, view.details]) {
      assert.ok(section.includes(title));
      assert.ok(section.includes(text));
    }
    const answered = render(
      { ...card, state: "decided", choice: 0 },
      [latest],
      { open: [] },
    );
    assert.doesNotMatch(answered.all, /secret|开发结果待验证/);
  });
}

test("a new development session supersedes the previous turn's blocker", () => {
  const latest = {
    id: 15,
    state: "claimed",
    steps: [{ stage: "development", kind: "started" }],
  };
  const view = render(
    { ...verification, state: "decided", choice: 0 },
    [latest, run],
    {
      open: [],
      active: [latest],
      status: "处理中",
      development: true,
    },
  );
  assert.match(view.header, /处理中 · 开发与验证/);
  assert.match(view.steps, /开发 已启动/);
  assert.doesNotMatch(view.steps, /检查受阻|待启动/);
  assert.match(view.details, /开发前检查受阻/);
});
