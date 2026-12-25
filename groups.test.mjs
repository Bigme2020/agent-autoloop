// Prevent counting multiple cards or runs as separate orders, or closing an order on a single finished run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const group = runInNewContext(readFileSync(new URL('./orders.js', import.meta.url), 'utf8') + '\norderGroups');
const order = (status) => ({ status, open: [], active: [], runs: [{ state: 'done' }] });

test('each matching order appears once even with several cards and rounds', () => {
  const waiting = { ...order('等你确认'), open: [{}, {}], runs: Array(6).fill({ state: 'done' }) };
  const closed = { ...order('卡片已关闭'), runs: Array(3).fill({ state: 'done' }) };
  const groups = group([waiting, closed]);
  assert.deepEqual(groups.orders, [waiting, closed]);
  assert.deepEqual(groups.attention, [waiting]);
  assert.equal(groups.processing.length, 0);
  assert.equal(groups.done.length, 0);
  const running = { ...order('处理中'), active: [{}, {}] };
  assert.deepEqual(group([waiting, running]).processing, [running]);
});

test('only delivery or an explicit work item stop ends local work', () => {
  const finished = ['已本地提交', '已停止'].map(order);
  const others = ['待核实', '已暂停', '本轮已停止', '等待接单', '卡片已关闭'].map(order);
  assert.deepEqual(group([...finished, ...others]).done, finished);
  const feedback = { ...order('处理中'), commit: 'a'.repeat(40), active: [{}] };
  assert.deepEqual(group([feedback]).done, [feedback]);
});
