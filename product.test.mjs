// Protect the full approved text while presenting a short product view for new and legacy cards.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const plan = runInNewContext(
  readFileSync(new URL("./orders.js", import.meta.url), "utf8") +
    "\nproductView",
);
const card = {
  rule: "issue-tracker-receive",
  options: ["确认逻辑开发", "继续讨论"],
  text: "范围：可先做：app · 点开菜单。前端分工依据：用户选择\n验收项：点击可打开。交付录屏。\n待验项：核对截图",
};
test("legacy card keeps the complete terms behind the disclosure", () => {
  const view = plan(card);
  assert.equal(view.summary, "点开菜单。");
  assert.equal(view.delivery, "录屏。");
  assert.equal(view.full, card.text);
});
test("new card shows product scope, acceptance and evidence, with all original terms available", () => {
  const text =
    card.text +
    "\n产品方案：菜单展开\n产品验收：关闭后可以再打开\n交付内容：动画录屏\n设计资料：原型\n设计版本：2";
  const view = plan({ ...card, text });
  assert.equal(view.summary, "菜单展开");
  assert.equal(view.acceptance, "关闭后可以再打开");
  assert.equal(view.delivery, "动画录屏");
  assert.equal(view.full, text);
  assert.equal(plan({ ...card, rule: "other" }), null);
  assert.equal(plan({ ...card, text: "请在接单机上读完整份约定" }), null);
});
