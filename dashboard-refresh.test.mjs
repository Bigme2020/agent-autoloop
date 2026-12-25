// Verify the detail view keeps current evidence, operations, and feedback aligned across refreshes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('finished item, feedback, polling, item switch and successive evidence stay in sync', async () => {
  let active;
  class Node {
    constructor(tag, text, className) { Object.assign(this, { tag, textContent: text || '', className: className || '', dataset: {}, children: [], handlers: {} }); }
    append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
    remove() { if (this.parent) { if (this === active || this.descendants().includes(active)) active = undefined; this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } }
    replaceChildren(...nodes) { for (const node of [...this.children]) node.remove(); this.append(...nodes); }
    before(...nodes) { let i = this.parent.children.indexOf(this); for (const node of nodes) { node.remove(); node.parent = this.parent; this.parent.children.splice(i++, 0, node); } }
    after(...nodes) { let i = this.parent.children.indexOf(this) + 1; for (const node of nodes) { node.remove(); node.parent = this.parent; this.parent.children.splice(i++, 0, node); } }
    querySelectorAll(selector) { const nodes = this.children.flatMap(node => [node, ...node.querySelectorAll(selector)]); if (selector === 'details[open]') return nodes.filter(node => node.tag === 'details' && node.open); if (selector === '.card-answer') return nodes.filter(node => node.className === 'card-answer'); return []; }
    querySelector(selector) { return this.children.flatMap(node => [node, ...node.descendants()]).find(node => selector === 'img' ? node.tag === 'img' : node.className.split(' ').includes(selector.slice(1))); }
    descendants() { return this.children.flatMap(node => [node, ...node.descendants()]); }
    setAttribute() {} removeAttribute(name) { delete this[name]; } scrollBy() {} getBoundingClientRect() { return { left: 0 }; } addEventListener(name, handler) { this.handlers[name] = handler; }
    focus() { active = this; } showModal() { this.open = true; } close() { this.open = false; }
  }
  const el = (...args) => new Node(...args);
  const nodes = Object.fromEntries(['reader', 'detail-id', 'detail-title', 'evidence-dialog', 'evidence-title'].map(id => [id, el('div')]));
  nodes['evidence-dialog'].append(el('img'));
  const requests = []; const storage = new Map();
  const render = runInNewContext((await readFile(new URL('./orders.js', import.meta.url), 'utf8')) + '\nrenderOrder', {
    el, get: id => nodes[id], badge: el, timestamp: el, timelineEntry: el, runState: () => '完成',
    document: { querySelector: () => null }, sessionStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) },
    crypto: { randomUUID: () => '123e4567-e89b-42d3-a456-426614174000' },
    fetch: async (url, options) => { requests.push([url, options && JSON.parse(options.body)]); return { ok: true, json: async () => ({ message: '已接收' }) }; },
  });
  const pane = el('section');
  const body = el('div');
  pane.append(nodes.reader);
  nodes.reader.append(body);
  const make = (id, commit, evidence, status = '已本地提交', operation) => ({ id, commit, title: id, status, operation, runs: [{ id: 1 }], cards: [], open: [], active: [], productEvidence: evidence });
  const image = [{ name: 'first.png', kind: 'image', modified: 1 }];
  const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40);
  const find = (tag, text) => pane.descendants().find(node => node.tag === tag && (!text || node.textContent.includes(text)));
  const openCommit = commit => body.descendants().find(node => node.className === 'history-record' &&
    node.descendants().some(child => child.tag === 'code' && child.textContent === commit.slice(0, 8))).handlers.click();
  render(body, make('T-1', a, image));
  assert.equal(find('textarea'), undefined);
  openCommit(a);
  const text = find('textarea'); text.value = '第一轮'; text.handlers.input(); text.focus();
  const running = { status: 'running', stage: 'deploy', stages: ['push', 'build', 'deploy'] };
  render(body, make('T-1', a, image, '处理中', running));
  assert.equal(find('textarea'), text); assert.equal(active, text);
  text.value += '继续输入'; text.handlers.input();
  assert.equal(text.value, '第一轮继续输入');
  assert.ok(find('p', '正在部署'));
  const form = find('form'); await form.handlers.submit({ preventDefault() {} });
  assert.equal(requests[0][1].commit, a);
  render(body, make('T-1', a, image, '处理中', { status: 'failed', stage: 'deploy', reason: 'fixture failure' }));
  assert.ok(find('p', '部署失败：fixture failure'));
  pane.querySelector('.evidence-zoom').handlers.click();
  assert.equal(nodes['evidence-dialog'].open, true);
  render(body, make('T-2', a, image));
  assert.equal(find('aside'), undefined);
  assert.equal(nodes['evidence-dialog'].open, false); assert.equal(nodes['evidence-dialog'].querySelector('img').src, undefined);
  render(body, make('T-1', a, image));
  openCommit(a);
  pane.querySelector('.evidence-zoom').handlers.click();
  render(body, make('T-1', b, [{ name: 'second.webm', kind: 'video', modified: 2 }]));
  assert.equal(nodes['evidence-dialog'].open, false); assert.equal(nodes['evidence-dialog'].querySelector('img').src, undefined);
  openCommit(b);
  assert.ok(find('video')); assert.equal(find('img'), undefined);
  render(body, make('T-1', c, []));
  openCommit(c);
  assert.ok(find('p', '暂无产品证据'));
  const again = find('textarea'); again.value = '第二轮'; again.handlers.input();
  const modify = find('input'); modify.checked = true; modify.handlers.change();
  await find('form').handlers.submit({ preventDefault() {} });
  assert.equal(requests[1][1].commit, c); assert.equal(requests[1][1].kind, 'revise');
});
