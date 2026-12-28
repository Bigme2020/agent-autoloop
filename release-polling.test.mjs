// A briefly unavailable state endpoint must not hide progress after a release is accepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('an accepted release keeps polling after consecutive state read failures', async () => {
  const orders = await readFile(new URL('./orders.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
  const refreshCode = app.slice(app.indexOf('async function json('), app.indexOf('function timestamp('));
  const intervalCode = app.slice(app.lastIndexOf('setInterval(() => {'));
  const callbacks = [];
  const nodes = new Map();
  const get = id => { if (!nodes.has(id)) nodes.set(id, { replaceChildren() {}, focus() {} }); return nodes.get(id); };
  let reads = 0;
  const commit = 'a'.repeat(40);
  const state = { now: '2025-01-01T00:00:00Z', orders: [{ id: 'T-1', commit, active: [], operation: { status: 'released', stage: 'deploy' } }] };
  let api;
  const context = {
    get, el: () => ({}), render() { if (reads === 3) api.select('other'); }, time: () => '', AbortSignal,
    document: { hidden: false, activeElement: null, body: {}, querySelector: () => null },
    setInterval: callback => callbacks.push(callback),
    fetch: async url => {
      if (url === '/api/operations') return { ok: true, json: async () => ({ accepted: true }) };
      reads++;
      if (reads <= 2) return { ok: false, status: 503, json: async () => ({ message: '暂不可用' }) };
      if (reads === 3) return { ok: true, json: async () => ({ ...state, orders: [{ id: 'T-1', active: [] }] }) };
      if (reads === 4) return { ok: true, json: async () => ({ ...state, orders: [{ ...state.orders[0], operation: { status: 'running', stage: 'deploy' } }] }) };
      return { ok: true, json: async () => state };
    },
  };
  api = runInNewContext(`${orders}\nlet latest = { orders: [{ id: 'T-1', active: [] }] }, selectedKey = 'T-1', refreshTask; const staleCancels = new Set();\n${refreshCode}\n${intervalCode}\n({ requestRelease, getLatest: () => latest, select: id => { selectedKey = id; } })`, context);
  await api.requestRelease({ id: 'T-1', commit });
  assert.equal(reads, 2);
  await callbacks[0]();
  // The interval callback starts an asynchronous refresh without returning it.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 3);
  await callbacks[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 4);
  assert.equal(api.getLatest().orders[0].operation.status, 'running');
  await callbacks[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 5);
  assert.equal(api.getLatest().orders[0].operation.status, 'released');
});

test('accepted releases of different commits retain independent polling markers', async () => {
  const source = await readFile(new URL('./orders.js', import.meta.url), 'utf8');
  const api = runInNewContext(`${source}\n({ requestRelease, pending: () => acceptedReleases.size })`, {
    fetch: async () => ({ ok: true, json: async () => ({ accepted: true }) }),
    refresh: async () => false,
  });
  await api.requestRelease({ id: 'T-1', commit: 'a'.repeat(40) });
  await api.requestRelease({ id: 'T-1', commit: 'b'.repeat(40) });
  assert.equal(api.pending(), 2);
});
