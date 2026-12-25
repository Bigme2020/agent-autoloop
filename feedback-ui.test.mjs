// Verify feedback drafts survive refresh, retries, and commit changes.
// Failure mode: feedback controls must retain their intended behavior and safely handle user input.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('draft survives refresh, preserves retry id, and keeps edits made during submission', async () => {
  const source = await readFile(new URL('./orders.js', import.meta.url), 'utf8');
  const data = new Map(); const requests = []; let complete;
  const el = (tag, textContent, className) => ({ tag, textContent, className, children: [], listeners: {},
    append(...nodes) { this.children.push(...nodes); }, setAttribute() {}, focus() {},
    addEventListener(name, handler) { this.listeners[name] = handler; },
  });
  const feedbackForm = runInNewContext(source + '\nfeedbackForm', {
    el, sessionStorage: { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) },
    crypto: { randomUUID: () => '123e4567-e89b-42d3-a456-426614174000' },
    fetch: async (_url, options) => { requests.push(JSON.parse(options.body)); return await new Promise(resolve => { complete = resolve; }); },
  });
  const order = { id: 'T-1', commit: 'a'.repeat(40) };
  const form = feedbackForm(order).children[1];
  const [, text, choice, submit] = form.children;
  const modify = choice.children.find(node => node.tag === 'input');
  assert.ok(modify, 'the form has a modification checkbox');
  assert.equal(modify.type, 'checkbox');
  assert.equal(modify.checked, false);
  assert.equal(submit.textContent, '提交反馈');
  assert.equal(form.children.filter(node => node.type === 'submit').length, 1);
  text.value = '为什么换行？'; text.listeners.input();
  const again = feedbackForm(order).children[1];
  assert.equal(again.children[1].value, '为什么换行？');
  const newer = feedbackForm({ ...order, commit: 'b'.repeat(40) }).children[1];
  const newerText = newer.children.find(node => node.tag === 'textarea');
  assert.equal(newerText.value, '为什么换行？');
  const newerSubmit = newer.children.find(node => node.type === 'submit');
  assert.equal(newerSubmit.disabled, true);
  await newer.listeners.submit({ preventDefault() {} });
  assert.equal(requests.length, 0);
  const confirm = newer.children.find(node => node.tag === 'div').children.find(node => node.tag === 'button');
  confirm.listeners.click();
  assert.equal(newerSubmit.disabled, false);
  const pending = newer.listeners.submit({ preventDefault() {} });
  complete({ ok: false, json: async () => ({ message: '请重试' }) });
  await pending;
  const retry = newer.listeners.submit({ preventDefault() {} });
  assert.equal(requests[1].id, requests[0].id);
  assert.deepEqual(Object.keys(requests[1]).sort(), ['commit', 'id', 'itemId', 'kind', 'text']);
  const reopened = feedbackForm({ ...order, commit: 'b'.repeat(40) }).children[1];
  const reopenedText = reopened.children[1];
  reopenedText.value = '还有一个问题'; reopenedText.listeners.input();
  complete({ ok: true, json: async () => ({ message: '已接收' }) });
  await retry;
  assert.equal(reopenedText.value, '还有一个问题');
  assert.equal(feedbackForm({ ...order, commit: 'b'.repeat(40) }).children[1].children[1].value, '还有一个问题');
  assert.equal(requests[0].kind, 'discuss');
  assert.equal(requests[0].commit, 'b'.repeat(40));
  const another = feedbackForm({ id: 'T-2', commit: 'c'.repeat(40) }).children[1];
  assert.equal(another.children[1].value, '');
  const otherChoice = another.children.find(node => node.className === 'feedback-choice');
  otherChoice.children.find(node => node.tag === 'input').checked = true;
  another.children[1].value = '请修改';
  another.children[1].listeners.input();
  const revision = another.listeners.submit({ preventDefault() {} });
  assert.equal(requests[2].kind, 'revise');
  assert.equal(requests[2].itemId, 'T-2');
  complete({ ok: true, json: async () => ({ message: '已接收' }) });
  await revision;
  assert.equal(feedbackForm({ ...order, commit: 'b'.repeat(40) }).children[1].children[1].value, '还有一个问题');
});
