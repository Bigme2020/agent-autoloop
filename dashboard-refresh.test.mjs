// Prevent stale detail views after refresh and reversed reading order in the record track.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { buildOrders } from './orders.mjs';
import { deliveredRuns } from './test-delivery-fixture.mjs';

test('finished item, feedback, polling, item switch and successive evidence stay in sync', async () => {
  let active;
  class Node {
    constructor(tag, text, className) { Object.assign(this, { tag, textContent: text || '', className: className || '', dataset: {}, children: [], handlers: {} }); }
    append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
    remove() { if (this.parent) { if (this === active || this.descendants().includes(active)) active = undefined; this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } }
    replaceChildren(...nodes) { for (const node of [...this.children]) node.remove(); this.append(...nodes); }
    insertBefore(node, reference) {
      node.remove();
      node.parent = this;
      this.children.splice(this.children.indexOf(reference), 0, node);
    }
    before(...nodes) { let i = this.parent.children.indexOf(this); for (const node of nodes) { node.remove(); node.parent = this.parent; this.parent.children.splice(i++, 0, node); } }
    after(...nodes) { let i = this.parent.children.indexOf(this) + 1; for (const node of nodes) { node.remove(); node.parent = this.parent; this.parent.children.splice(i++, 0, node); } }
    querySelectorAll(selector) { const nodes = this.children.flatMap(node => [node, ...node.querySelectorAll(selector)]); if (selector === 'details[open]') return nodes.filter(node => node.tag === 'details' && node.open); if (selector === '.card-answer') return nodes.filter(node => node.className === 'card-answer'); return []; }
    querySelector(selector) { return this.children.flatMap(node => [node, ...node.descendants()]).find(node => selector === 'img' ? node.tag === 'img' : node.className.split(' ').includes(selector.slice(1))); }
    descendants() { return this.children.flatMap(node => [node, ...node.descendants()]); }
    setAttribute() {} removeAttribute(name) { delete this[name]; }
    scrollBy({ left }) { this.scrollLeft = (this.scrollLeft || 0) + left; }
    getBoundingClientRect() {
      if (this.className === 'history-track') return { left: 0, right: 200 };
      if (this.className === 'history-card') { const left = this.parent.children.indexOf(this) * 120 - (this.parent.scrollLeft || 0); return { left, right: left + 100 }; }
      return { left: 0, right: 0 };
    }
    get offsetWidth() { return 100; }
    get clientWidth() { return 200; }
    addEventListener(name, handler) { this.handlers[name] = handler; }
    focus() { active = this; } showModal() { this.open = true; }
    close() { this.open = false; this.handlers.close?.(); }
  }
  const el = (...args) => new Node(...args);
  const nodes = Object.fromEntries(['reader', 'detail-id', 'detail-title', 'evidence-dialog', 'evidence-title'].map(id => [id, el('div')]));
  nodes['evidence-dialog'].append(el('img'));
  const requests = []; const storage = new Map(); let copied;
  const render = runInNewContext((await readFile(new URL('./orders.js', import.meta.url), 'utf8')) + '\nrenderOrder', {
    el, get: id => nodes[id], badge: el, timestamp: el, timelineEntry: el, runState: () => '完成',
    document: { querySelector: () => null }, navigator: { clipboard: { writeText: async value => { copied = value; } } }, sessionStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) },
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
  render(body, { ...make('T-1', a, image), history: [{
    kind: 'commit', commit: a, summary: '\n  补齐配送地址。\n完整检查记录。',
  }] });
  assert.equal(find('textarea'), undefined);
  const drawer = () => pane.querySelector('.record-drawer');
  openCommit(a);
  assert.equal(drawer().tag, 'dialog');
  assert.equal(drawer().open, true);
  assert.match(drawer().querySelector('.record-summary-preview').textContent, /^补齐配送地址。/);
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
  assert.equal(drawer(), undefined);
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

  const delivery = (id, commit) => ({ id, rule: 'issue-tracker-receive', state: 'done', events: [{ source: 'issue-tracker', subject: 'REAL-42' }], summary: `检查通过，本地提交 ${commit}；完成` });
  const discussion = { ...delivery(4, b), summary: '后续讨论', feedback: [
    { itemId: 'REAL-42', commit: a, kind: 'discuss', text: '旧版本反馈' },
    { itemId: 'REAL-42', commit: b, kind: 'revise', text: '当前版本反馈' },
    { itemId: 'REAL-42', commit: c, kind: 'discuss', text: '未知版本资料' },
  ] };
  const runs = [discussion, delivery(3, b), delivery(2, a), delivery(1, a)];
  const [real] = buildOrders({ runs, cards: [], recentCards: [] }, [], deliveredRuns(runs));
  render(body, real);
  await find('button', '复制编号').handlers.click();
  assert.equal(copied, 'REAL-42');
  assert.equal(body.descendants().filter(node => node.className === 'history-card' && node.dataset.currentCommit === 'true').length, 1);
  assert.equal(body.descendants().filter(node => node.className === 'history-card').length, 4);
  const track = body.querySelector('.history-track');
  assert.deepEqual(track.children.map(node => node.dataset.label), [
    '第 4 轮', '提交 bbbbbbbb，当前提交', '提交 aaaaaaaa', '第 1 轮',
  ]);
  const currentCard = track.children[1];
  assert.equal(track.children[0].getBoundingClientRect().left, track.getBoundingClientRect().left);
  const press = key => track.handlers.keydown({ key, target: track, preventDefault() {} });
  press('ArrowRight');
  assert.equal(track.scrollLeft, 120);
  press('ArrowLeft');
  assert.equal(track.scrollLeft, 0);
  track.scrollLeft = 50;
  const partiallyVisible = body.descendants().find(node => node.className === 'history-card');
  partiallyVisible.children[0].handlers.click();
  assert.equal(track.scrollLeft, 50, 'opening a partially visible record keeps the track in place');
  const panel = drawer();
  let finishExit;
  panel.getAnimations = () => [{ finished: new Promise(resolve => { finishExit = resolve; }) }];
  panel.handlers.click({ target: panel, clientX: 1, clientY: 1 });
  assert.equal(panel.open, false, 'clicking the backdrop in the fallback closes the drawer');
  assert.equal(drawer(), panel, 'the drawer stays mounted while its exit transition runs');
  finishExit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drawer(), undefined, 'the closed drawer is removed after its exit');
  assert.equal(active, partiallyVisible.children[0], 'dismissal restores focus to the record');
  assert.equal(track.scrollLeft, 50, 'closing the record keeps the track in place');
  openCommit(a);
  assert.ok(find('p', '历史提交'));
  assert.ok(find('p', '旧版本反馈'));
  assert.equal(find('p', '当前版本反馈'), undefined);
  assert.equal(body.descendants().find(node => node.className === 'history-card' && node.dataset.currentCommit === 'true'), currentCard);
  openCommit(b);
  assert.ok(find('p', '当前版本反馈'));
  assert.equal(find('p', '旧版本反馈'), undefined);
  const discussionButton = body.descendants().find(node => node.className === 'history-card' && node.dataset.label === '第 4 轮').children[0];
  discussionButton.handlers.click();
  assert.ok(find('p', '提问 · 未知版本资料'));
});
