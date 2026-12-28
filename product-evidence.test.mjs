// Prevent serving unrelated local files, mixing commits, or restarting playback on refresh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { receiverFixture } from './test-delivery-fixture.mjs';

const commit = 'a'.repeat(40);
const receipt = hash => `检查通过，本地提交 ${hash}；已验收`;
const base = `/api/product-evidence/T-1/${commit}/`;
const clip = base + encodeURIComponent('录屏 1.webm');
const note = '验收 #1%.txt';
const content = '第一步\n<script>alert(1)</script>';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function fixture(t, extraEnv = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dashboard-evidence-'));
  const runs = ['T-1', 'T-2', '../outside'].map((subject, i) => ({
    id: i + 1, state: i === 1 ? 'queued' : 'done', summary: receipt(commit),
    rule: 'issue-tracker-receive', events: [{ source: 'issue-tracker', subject }],
  }));
  const install = await receiverFixture(home);
  await install(runs);
  const requests = [];
  let beforeReply = async () => {};
  const hub = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, path: req.url, authorization: req.headers.authorization, body });
    await beforeReply(req.url);
    if (req.url === '/v1/events') return res.end(JSON.stringify({ routed: ['issue-tracker-receive'] }));
    res.end(JSON.stringify(req.url === '/v1/state' ? { runs, cards: [], recentCards: [] } : []));
  });
  const url = `http://127.0.0.1:${await listen(hub)}`;
  await writeFile(join(home, 'config.json'), JSON.stringify({ url, owner: 'dashboard-owner' }));
  const root = join(home, 'product-evidence');
  const dir = join(root, 'T-1', commit);
  for (const folder of [dir, join(root, 'T-1', 'b'.repeat(40)), join(root, 'T-2', commit), join(home, 'outside', commit)]) {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, note), content);
  }
  await writeFile(join(dir, '录屏 1.webm'), '0123456789');
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const secret = 'test-launch-secret-12345678901234567890';
  let relay;
  if (extraEnv.ISSUE_TRACKER_SOURCE_KEY_FILE) {
    const tokenFile = join(home, 'relay-token');
    await writeFile(tokenFile, 'test-relay-token-12345678901234567890123', { mode: 0o600 });
    const relayReservation = createServer(); const relayPort = await listen(relayReservation); await new Promise(resolve => relayReservation.close(resolve));
    relay = spawn(process.execPath, ['feedback-relay.mjs', '--test-local-http'], { cwd: new URL('.', import.meta.url), env: { ...process.env, FEEDBACK_RELAY_PORT: String(relayPort), FEEDBACK_RELAY_TOKEN_FILE: tokenFile, ISSUE_TRACKER_SOURCE_KEY_FILE: extraEnv.ISSUE_TRACKER_SOURCE_KEY_FILE, FEEDBACK_HUB_URL: url } });
    extraEnv = { ...extraEnv, FEEDBACK_RELAY_URL: `http://127.0.0.1:${relayPort}`, FEEDBACK_RELAY_TOKEN_FILE: tokenFile };
    await Promise.race([once(relay.stdout, 'data'), once(relay, 'exit').then(() => { throw Error('Relay stopped'); })]);
  }
  let child;
  let token;
  const origin = `http://127.0.0.1:${port}`;
  const restart = async () => {
    if (child?.kill()) await once(child, 'exit');
    child = spawn(process.execPath, ['server.mjs'], {
      cwd: new URL('.', import.meta.url),
      env: { ...process.env, AGENT_AUTOLOOP_HOME: home, AUTOLOOP_DASHBOARD_PORT: String(port), ...extraEnv, DASHBOARD_LAUNCH_SECRET: secret },
    });
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error('Server stopped'); })]);
    const login = await fetch(origin + '/api/session', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin }, body: new URLSearchParams({ secret }), redirect: 'manual' });
    token = (await login.json()).token;
  };
  await restart();
  t.after(async () => {
    if (child.kill()) await once(child, 'exit');
    if (relay?.kill()) await once(relay, 'exit');
    hub.close();
    await rm(home, { recursive: true, force: true });
  });
  const get = (path, headers, options) => fetch(`${origin}${path}`, {
    ...options, headers: { 'Sec-Fetch-Site': 'same-origin', 'x-dashboard-session': token, ...headers },
  });
  const orders = async () => (await (await get('/api/state')).json()).orders;
  return { home, root, dir, runs, get, orders, requests, install, restart, setBeforeReply: fn => { beforeReply = fn; } };
}

test('a version change while history is read rejects the stale request and concurrent requests start once', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs'), config = join(dir, 'config.json'), log = join(dir, 'calls');
  await writeFile(config, JSON.stringify({ log }), { mode: 0o600 });
  await writeFile(executor, `import { appendFileSync } from 'node:fs'; export async function executeLocalWorkItemOperation(request, config) { appendFileSync(config.log, 'call\\n'); await new Promise(r => setTimeout(r, 300)); return {...request,status:'released',project:'demo',environment:'002',buildNo:102,url:'https://example.test/'}; }`);
  const { get, runs, install, setBeforeReply } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  const headers = { Origin: new URL((await get('/')).url).origin, 'Content-Type': 'application/json' };
  const start = hash => get('/api/operations', headers, { method: 'POST', body: JSON.stringify({ kind:'release', itemId:'T-1', commit:hash }) });
  let unblock, reached;
  const paused = new Promise(r => { reached = r; });
  const gate = new Promise(r => { unblock = r; });
  setBeforeReply(async path => { if (path === '/v1/runs/1/why') { reached(); await gate; } });
  const stale = start(commit);
  await paused;
  const next = 'b'.repeat(40);
  runs.push({ ...runs[0], id: 99, summary: receipt(next) });
  await install(runs);
  unblock();
  assert.equal((await stale).status, 409);
  setBeforeReply(async () => {});
  const results = await Promise.all([start(next), start(next)]);
  assert.deepEqual(results.map(r => r.status).sort(), [202, 400]);
  for (let i = 0; i < 100; i++) { try { if ((await readFile(log, 'utf8')).trim()) break; } catch {} await new Promise(r => setTimeout(r, 10)); }
  assert.equal((await readFile(log, 'utf8')).trim(), 'call');
});

test('storage failure after starting leaves the service available and result pending verification', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs'), config = join(dir, 'config.json'), gate = join(dir, 'gate');
  await writeFile(config, JSON.stringify({ gate }), { mode: 0o600 });
  await writeFile(executor, `import { existsSync } from 'node:fs'; export async function executeLocalWorkItemOperation(request, config) { while (!existsSync(config.gate)) await new Promise(r => setTimeout(r, 10)); return {...request,status:'released',project:'demo',environment:'002',buildNo:102,url:'https://example.test/'}; }`);
  const { home, get, orders, restart } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  const headers = { Origin: new URL((await get('/')).url).origin, 'Content-Type': 'application/json' };
  assert.equal((await get('/api/operations', headers, { method: 'POST', body: JSON.stringify({ kind:'release', itemId:'T-1', commit }) })).status, 202);
  const storage = join(home, 'dashboard-operations'), backup = join(home, 'backup');
  await rename(storage, backup);
  await writeFile(storage, 'unavailable');
  await writeFile(gate, '');
  let operation;
  for (let i = 0; i < 100; i++) { operation = (await orders()).find(o => o.id === 'T-1').operation; if (operation?.status === 'unknown') break; await new Promise(r => setTimeout(r, 20)); }
  assert.equal(operation?.status, 'unknown');
  await rm(storage);
  await rename(backup, storage);
  await restart();
  assert.equal((await orders()).find(o => o.id === 'T-1').operation.status, 'unknown');
});

test('an unreadable history record preserves other history and blocks new releases', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs'), config = join(dir, 'config.json');
  await writeFile(config, '{}', { mode: 0o600 });
  await writeFile(executor, `export async function executeLocalWorkItemOperation(request) { return {...request,status:'released',project:'demo',environment:'002',buildNo:102,url:'https://example.test/'}; }`);
  const { home, get, orders, restart } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  const headers = { Origin: new URL((await get('/')).url).origin, 'Content-Type': 'application/json' };
  const start = () => get('/api/operations', headers, { method: 'POST', body: JSON.stringify({ kind:'release', itemId:'T-1', commit }) });
  assert.equal((await start()).status, 202);
  for (let i = 0; i < 100; i++) { if ((await orders()).find(o => o.id === 'T-1').operation?.status === 'released') break; await new Promise(r => setTimeout(r, 20)); }
  await writeFile(join(home, 'dashboard-operations', 'f'.repeat(64) + '.json'), '{');
  await restart();
  assert.equal((await orders()).find(o => o.id === 'T-1').operation?.environment, '002');
  const response = await start();
  assert.equal(response.status, 400);
  assert.match(await response.text(), /发布记录无法读取/);
});

test('a temporary progress write failure does not discard a later verified release', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs'), config = join(dir, 'config.json'), progressGate = join(dir, 'progress'), resultGate = join(dir, 'result');
  await writeFile(config, JSON.stringify({ progressGate, resultGate }), { mode: 0o600 });
  await writeFile(executor, `import { existsSync } from 'node:fs'; export async function executeLocalWorkItemOperation(request, config, progress) { while (!existsSync(config.progressGate)) await new Promise(r => setTimeout(r, 10)); progress({...request,stage:'deploy'}); while (!existsSync(config.resultGate)) await new Promise(r => setTimeout(r, 10)); return {...request,status:'released',project:'demo',environment:'002',buildNo:102,url:'https://example.test/'}; }`);
  const { home, get, orders, restart } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  const headers = { Origin: new URL((await get('/')).url).origin, 'Content-Type': 'application/json' };
  assert.equal((await get('/api/operations', headers, { method: 'POST', body: JSON.stringify({ kind:'release', itemId:'T-1', commit }) })).status, 202);
  const storage = join(home, 'dashboard-operations'), backup = join(home, 'backup');
  await rename(storage, backup);
  await writeFile(storage, 'unavailable');
  await writeFile(progressGate, '');
  let operation;
  for (let i = 0; i < 100; i++) { operation = (await orders()).find(o => o.id === 'T-1').operation; if (operation?.status === 'unknown') break; await new Promise(r => setTimeout(r, 20)); }
  assert.equal(operation?.status, 'unknown');
  await rm(storage);
  await rename(backup, storage);
  await writeFile(resultGate, '');
  for (let i = 0; i < 100; i++) { operation = (await orders()).find(o => o.id === 'T-1').operation; if (operation?.status === 'released') break; await new Promise(r => setTimeout(r, 20)); }
  assert.equal(operation?.environment, '002');
  await restart();
  assert.equal((await orders()).find(o => o.id === 'T-1').operation.status, 'released');
});

test('release survives restart on the initiating verified commit and interrupted release is unknown', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs'), config = join(dir, 'config.json'), gate = join(dir, 'gate');
  await writeFile(config, JSON.stringify({ gate }), { mode: 0o600 });
  await writeFile(executor, `import { existsSync } from 'node:fs'; export async function executeLocalWorkItemOperation(request, config, progress) { progress({...request,stage:'deploy'}); while (!existsSync(config.gate)) await new Promise(r => setTimeout(r, 10)); return {...request,status:'released',project:'demo',environment:'002',buildNo:102,url:'https://example.test/'}; }`);
  const { home, get, runs, orders, install, restart } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  const headers = { Origin: new URL((await get('/')).url).origin, 'Content-Type': 'application/json' };
  const start = hash => get('/api/operations', headers, { method: 'POST', body: JSON.stringify({ kind:'release', itemId:'T-1', commit:hash }) });
  const history = async hash => (await orders()).find(o => o.id === 'T-1').history.find(e => e.commit === hash)?.operation;
  const wait = async (hash, status) => { for (let i = 0; i < 100; i++) { const operation = await history(hash); if (operation?.status === status) return operation; await new Promise(r => setTimeout(r, 20)); } assert.fail(`missing ${status}`); };
  assert.equal((await start(commit)).status, 202);
  await wait(commit, 'running');
  const next = 'b'.repeat(40);
  runs.push({ ...runs[0], id: 99, summary: receipt(next) });
  await install(runs);
  await writeFile(gate, '');
  assert.equal((await wait(commit, 'released')).environment, '002');
  assert.equal(await history(next), undefined);
  await restart();
  assert.equal((await history(commit)).environment, '002');
  await rm(gate);
  assert.equal((await start(next)).status, 202);
  await wait(next, 'running');
  await chmod(join(home, 'dashboard-operations'), 0o500);
  try {
    await restart();
    assert.equal((await history(next)).status, 'unknown');
    assert.equal((await history(commit)).url, 'https://example.test/');
  } finally { await chmod(join(home, 'dashboard-operations'), 0o700); }
});

test('manual release starts once and polling reports the initiating commit', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-executor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs');
  const config = join(dir, 'private.json');
  await writeFile(config, '{}', { mode: 0o600 });
  await writeFile(executor, `export async function executeLocalWorkItemOperation(request, config, progress) { progress({...request,stage:'push'}); await new Promise(resolve => setTimeout(resolve, 50)); return {...request,status:'released',project:'demo',environment:'002',buildNo:102,url:'https://example.test/'}; }`);
  const { get } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  const request = { kind: 'release', itemId: 'T-1', commit };
  const res = await get('/api/operations', { Origin: new URL((await get('/')).url).origin, 'Content-Type': 'application/json' }, { method: 'POST', body: JSON.stringify(request) });
  assert.equal(res.status, 202);
  let state;
  for (let i = 0; i < 50; i++) {
    state = (await (await get('/api/state')).json()).orders.find(o => o.id === 'T-1').operation;
    if (state?.status === 'released') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(state?.status, 'released');
  assert.equal(state.commit, commit);
  assert.equal(state.buildNo, 102);
  assert.equal(state.environment, '002');
  const history = (await (await get('/api/state')).json()).orders.find(o => o.id === 'T-1').history;
  assert.equal(history.find(entry => entry.commit === commit).operation.environment, '002');
});

test('push then release without evidence keeps the server responsive', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-executor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs'), config = join(dir, 'private.json'), log = join(dir, 'calls');
  await writeFile(config, JSON.stringify({ log }), { mode: 0o600 });
  await writeFile(executor, `import { appendFileSync } from 'node:fs'; export async function executeLocalWorkItemOperation(request, config, progress) { appendFileSync(config.log, JSON.stringify(request)+'\\n'); if (request.kind === 'push') return {...request,status:'pushed'}; progress({...request,stage:'build'}); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); progress({...request,stage:'deploy'}); return {...request,status:'released',project:'demo',environment:'002',buildNo:42,url:'https://example.test/'}; }`);
  const { get, dir: evidenceDir } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  await rm(evidenceDir, { recursive: true });
  const origin = new URL((await get('/')).url).origin;
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  const start = kind => get('/api/operations', headers, { method: 'POST', body: JSON.stringify({ kind, itemId: 'T-1', commit }) });
  const current = async () => (await (await get('/api/state')).json()).orders.find(o => o.id === 'T-1');
  const waitFor = async status => { for (let i = 0; i < 100; i++) { const order = await current(); if (order.operation?.status === status) return order; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(`missing ${status}`); };
  assert.equal((await current()).productEvidence.length, 0);
  assert.equal((await start('push')).status, 202);
  assert.equal((await waitFor('pushed')).operation.status, 'pushed');
  assert.equal((await start('release')).status, 202);
  const before = Date.now();
  assert.equal((await current()).operation.status, 'running');
  assert.ok(Date.now() - before < 150);
  const released = await waitFor('released');
  assert.deepEqual(released.operation.stages, ['push', 'build', 'deploy']);
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line).kind), ['push', 'release']);
});

test('same-commit feedback during deploy and after failure uses only the source key for events', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-executor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs');
  const config = join(dir, 'private.json');
  const keyFile = join(dir, 'source.key');
  const gate = join(dir, 'fail-deploy');
  await writeFile(keyFile, 'feedback-source', { mode: 0o600 });
  await writeFile(config, JSON.stringify({ gate, token: 'deploy-token' }), { mode: 0o600 });
  await writeFile(executor, `
    import { existsSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    export async function executeLocalWorkItemOperation(request, config, progress) {
      if (config.token !== 'deploy-token') throw Error('wrong deploy credential');
      progress({ ...request, stage: 'deploy' });
      while (!existsSync(config.gate)) await setTimeout(10);
      return { ...request, status: 'failed', stage: 'deploy', reason: 'deployment failed' };
    }
  `);
  const { get, orders, requests } = await fixture(t, {
    DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config, ISSUE_TRACKER_SOURCE_KEY_FILE: keyFile,
  });
  const headers = { Origin: new URL((await get('/')).url).origin, 'Content-Type': 'application/json' };
  const post = (path, body) => get(path, headers, { method: 'POST', body: JSON.stringify(body) });
  const item = { itemId: 'T-1', commit };
  const waitForDeploy = async status => {
    for (let i = 0; i < 100; i++) {
      const order = (await orders()).find(o => o.id === item.itemId);
      assert.doesNotMatch(JSON.stringify(order), /dashboard-owner|feedback-source|deploy-token/);
      if (order.operation?.stage === 'deploy' && order.operation.status === status) return order;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(`deploy never reached ${status}`);
  };
  assert.equal((await post('/api/operations', { ...item, kind: 'release' })).status, 202);
  await waitForDeploy('running');
  const during = { ...item, id: crypto.randomUUID(), kind: 'discuss', text: '部署中' };
  assert.equal((await post('/api/feedback', during)).status, 200);
  await writeFile(gate, '');
  const failed = await waitForDeploy('failed');
  assert.equal(failed.operation.reason, 'deployment failed');
  assert.equal(failed.commit, commit);
  assert.equal((await get(clip)).status, 200);
  const after = { ...item, id: crypto.randomUUID(), kind: 'revise', text: '部署失败后' };
  assert.equal((await post('/api/feedback', after)).status, 200);
  const events = [];
  for (const { method, path, authorization, body } of requests) {
    assert.doesNotMatch(body, /dashboard-owner|feedback-source|deploy-token/);
    if (method === 'GET') {
      assert.equal(authorization, 'Bearer dashboard-owner');
    } else {
      assert.equal(method, 'POST');
      assert.equal(path, '/v1/events');
      assert.equal(authorization, 'Bearer feedback-source');
      const event = JSON.parse(body);
      assert.equal(event.type, 'issue.feedback');
      assert.equal(event.subject, item.itemId);
      events.push(JSON.parse(event.detail));
    }
  }
  assert.deepEqual(events, [during, after]);
});

test('operations keep old results separate and reject cross-origin requests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-executor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs'), config = join(dir, 'private.json');
  await writeFile(config, '{}', { mode: 0o600 });
  await writeFile(executor, `export async function executeLocalWorkItemOperation(request, config, progress) { progress({...request,stage:'build'}); await new Promise(resolve => setTimeout(resolve, 150)); return {...request,status:'failed',stage:'deploy',reason:'deployment failed'}; }`);
  const { get, runs, install } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  const origin = new URL((await get('/')).url).origin;
  const options = { method: 'POST', body: JSON.stringify({ kind: 'release', itemId: 'T-1', commit }) };
  assert.equal((await get('/api/operations', { Origin: 'https://evil.test', 'Content-Type': 'application/json' }, options)).status, 403);
  assert.equal((await get('/api/operations', { Origin: origin, 'Content-Type': 'application/json' }, options)).status, 202);
  assert.equal((await get('/api/operations', { Origin: origin, 'Content-Type': 'application/json' }, options)).status, 400);
  runs[0].summary = receipt('b'.repeat(40));
  await install(runs);
  await new Promise(resolve => setTimeout(resolve, 200));
  const current = (await (await get('/api/state')).json()).orders.find(o => o.id === 'T-1');
  assert.equal(current.commit, 'b'.repeat(40));
  assert.equal(current.operation, undefined);
  runs[0].summary = receipt(commit);
  await install(runs);
  const previous = (await (await get('/api/state')).json()).orders.find(o => o.id === 'T-1').operation;
  assert.equal(previous.status, 'failed');
  assert.equal(previous.stage, 'deploy');
  assert.equal(previous.reason, 'deployment failed');
});

test('historical evidence belongs to the verified order and exact commit', async t => {
  const { root, runs, get, orders, install } = await fixture(t);
  const old = 'b'.repeat(40);
  runs[0].id = 10;
  await mkdir(join(root, 'T-2', old), { recursive: true });
  await writeFile(join(root, 'T-2', old, note), 'other order');
  const currentOnly = 'current-only.txt';
  await writeFile(join(root, 'T-1', commit, currentOnly), 'current');
  await writeFile(join(root, 'T-1', old, note), 'old version');
  runs.push({ id: 4, state: 'done', summary: receipt(old), rule: 'issue-tracker-receive', events: [{ source: 'issue-tracker', subject: 'T-1' }] });
  await install(runs);
  const order = (await orders()).find(o => o.id === 'T-1');
  assert.equal(order.commit, commit);
  const oldEntry = order.history.find(e => e.kind === 'commit' && e.commit === old);
  assert.deepEqual(oldEntry.productEvidence.map(f => f.name), [note]);
  assert.equal(await (await get(`/api/product-evidence/T-1/${old}/${encodeURIComponent(note)}`)).text(), 'old version');
  assert.equal((await get(`/api/product-evidence/T-1/${old}/${currentOnly}`)).status, 404);
  assert.equal((await get(`/api/product-evidence/T-2/${old}/${encodeURIComponent(note)}`)).status, 404);
});

test('64-character verified deliveries and empty historical directories remain version-specific', async t => {
  const { root, runs, get, orders, install } = await fixture(t);
  const long = 'c'.repeat(64);
  const empty = 'd'.repeat(40);
  runs[0].id = 10;
  const dir = join(root, 'T-1', long);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, note), 'long commit');
  runs.push(...[long, empty].map((hash, index) => ({ id: 5 + index, state: 'done', summary: receipt(hash), rule: 'issue-tracker-receive', events: [{ source: 'issue-tracker', subject: 'T-1' }] })));
  await install(runs);
  const order = (await orders()).find(o => o.id === 'T-1');
  assert.equal(order.commit, commit);
  const history = order.history;
  assert.deepEqual(history.find(e => e.commit === empty).productEvidence, []);
  assert.deepEqual(history.find(e => e.commit === long).productEvidence.map(f => f.name), [note]);
  assert.equal(await (await get(`/api/product-evidence/T-1/${long}/${encodeURIComponent(note)}`)).text(), 'long commit');
});

test('stale requests never launch, failed workers can retry, and results stay with the initiating commit', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dashboard-executor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const executor = join(dir, 'executor.mjs'), config = join(dir, 'private.json'), log = join(dir, 'calls'), gate = join(dir, 'gate');
  await writeFile(config, JSON.stringify({ log, gate }), { mode: 0o600 });
  await writeFile(executor, `import { appendFileSync, readFileSync, existsSync } from 'node:fs';
    export async function executeLocalWorkItemOperation(request, config, progress) {
      appendFileSync(config.log, 'call\\n');
      progress({...request, stage:'deploy'});
      if (readFileSync(config.log, 'utf8').trim().split('\\n').length === 1) process.exit(1);
      while (!existsSync(config.gate)) await new Promise(resolve => setTimeout(resolve, 10));
      return {...request, status:'released', project:'demo', environment:'002', buildNo:102, url:'https://example.test/'};
    }`);
  const { get, runs, orders, install } = await fixture(t, { DASHBOARD_OPERATION_EXECUTOR: executor, DASHBOARD_OPERATION_CONFIG: config });
  const headers = { Origin: new URL((await get('/')).url).origin, 'Content-Type': 'application/json' };
  const start = hash => get('/api/operations', headers, { method: 'POST', body: JSON.stringify({ kind:'release', itemId:'T-1', commit:hash }) });
  const current = async () => (await orders()).find(o => o.id === 'T-1');
  const wait = async (hash, status) => { for (let i = 0; i < 100; i++) { const item = (await current()).history.find(e => e.commit === hash); if (item?.operation?.status === status) return item.operation; await new Promise(resolve => setTimeout(resolve, 20)); } assert.fail(`missing ${status}`); };
  assert.equal((await start('b'.repeat(40))).status, 409);
  await assert.rejects(readFile(log));
  assert.equal((await start(commit)).status, 202);
  assert.equal((await wait(commit, 'failed')).stage, 'deploy');
  assert.equal((await start(commit)).status, 202);
  assert.equal((await start(commit)).status, 400);
  runs.push({ ...runs[0], id: 99, summary: receipt('b'.repeat(40)) });
  await install(runs);
  await writeFile(gate, '');
  const old = await wait(commit, 'released');
  assert.equal(old.environment, '002');
  assert.equal(old.buildNo, 102);
  assert.equal((await current()).commit, 'b'.repeat(40));
  assert.equal((await start(commit)).status, 409);
  assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 2);
});

test('only current committed orders have evidence, with UTF-8 text and supported flat files', async t => {
  const { dir, runs, get, orders } = await fixture(t);
  const images = ['图.png', 'a.jpg', 'b.jpeg', 'c.webp', 'd.gif'];
  for (const name of [...images, 'e.mp4', 'unsafe.svg', 'test.html', '.hidden.png']) await writeFile(join(dir, name), 'file');
  await mkdir(join(dir, 'sub.png'));
  const list = await orders();
  const files = list.find(o => o.id === 'T-1').productEvidence;
  assert.deepEqual(files.map(f => f.name).sort(), [...images, 'e.mp4', '录屏 1.webm', note].sort());
  assert.ok(list.filter(o => o.id !== 'T-1').every(o => !o.productEvidence?.length));
  assert.ok(!JSON.stringify(list).includes('alert(1)'));
  const path = base + encodeURIComponent(note);
  const res = await get(path);
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(await res.text(), content);
  assert.equal((await get(base + 'e.mp4')).headers.get('content-type'), 'video/mp4');
  for (const other of [path.replace('T-1', 'T-2'), path.replace('T-1', 't-1'), path.replace(commit, 'b'.repeat(40)), path.replace(commit, commit.slice(1))]) {
    assert.equal((await get(other)).status, 404);
  }
  runs[0].summary = receipt('b'.repeat(40));
  assert.equal((await get(path)).status, 404);
  runs[0].summary = receipt('a'.repeat(64));
  assert.ok(!(await orders()).find(o => o.id === 'T-1').productEvidence?.length);
});

test('reject invalid paths, cross-origin reads and links at every level, even after listing', async t => {
  const { root, home, dir, get, orders } = await fixture(t);
  for (const headers of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'https://elsewhere.invalid' }]) {
    assert.equal((await get(clip, headers)).status, 403);
  }
  const secret = join(home, 'secret.txt');
  await writeFile(secret, 'private');
  await symlink(secret, join(dir, 'link.txt'));
  await link(secret, join(dir, 'hard.txt'));
  await writeFile(join(dir, 'sample.html'), 'private');
  for (const name of ['link.txt', 'hard.txt', 'sample.html', '%2e%2e%2fsecret.txt', 'a%5cb.txt', 'bad%00.txt', '%ff.txt', 'sub/file.txt']) {
    assert.equal((await get(base + name)).status, 404);
  }
  const files = (await orders()).find(o => o.id === 'T-1').productEvidence;
  assert.equal(files.length, 2);
  for (const path of [join(dir, '录屏 1.webm'), dir, join(root, 'T-1'), root]) {
    await rename(path, path + '-moved');
    await symlink(path + '-moved', path);
    assert.equal((await get(clip)).status, 404);
    await rm(path);
    await rename(path + '-moved', path);
  }
});

test('native video can seek using single closed, open and suffix byte ranges', async t => {
  const { get } = await fixture(t);
  const res = await get(clip);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'video/webm');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await res.text(), '0123456789');
  assert.match((await get('/')).headers.get('content-security-policy'), /media-src 'self'/);
  for (const [range, span, data] of [['0-1', '0-1', '01'], ['7-', '7-9', '789'], ['-2', '8-9', '89'], ['9-77', '9-9', '9']]) {
    const part = await get(clip, { Range: `bytes=${range}` });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes ${span}/10`);
    assert.equal(part.headers.get('content-length'), String(data.length));
    assert.equal(await part.text(), data);
  }
  for (const range of ['10-', '5-1', '-0', '-', '0-1,4-5']) {
    const part = await get(clip, { Range: `bytes=${range}` });
    assert.equal(part.status, 416);
    assert.equal(part.headers.get('content-range'), 'bytes */10');
  }
});

test('release controls are inert until clicked and submit the displayed identity', async () => {
  const source = await readFile(new URL('./orders.js', import.meta.url), 'utf8');
  const calls = [];
  const el = (tag, textContent, className) => ({
    tag, textContent, className, children: [], handlers: {},
    append(...nodes) { this.children.push(...nodes); },
    setAttribute() {}, addEventListener(name, fn) { this.handlers[name] = fn; },
  });
  const render = runInNewContext(source + '\nrenderOperation', {
    el, fetch: async (url, options) => { calls.push([url, JSON.parse(options.body)]); return { ok: true, json: async () => ({}) }; }, refresh: async () => {},
  });
  const order = { id: 'T-1', commit, status: '已本地提交' };
  const section = render(order, { canPublish: true });
  assert.equal(calls.length, 0);
  assert.equal(section.children.some(node => node.textContent === '提交分支'), false);
  const published = render({ ...order, operation: { status: 'released', environment: '002', buildNo: 102, url: 'https://example.test/' } }, { canPublish: true });
  assert.equal(published.children.find(node => node.className === 'release-success').children[0].textContent, '已发布到测试环境 002');
  const publish = section.children.find(node => node.tag === 'button');
  assert.equal(publish.textContent, '发布测试环境');
  const pending = publish.handlers.click();
  assert.equal(publish.disabled, true);
  await publish.handlers.click();
  await pending;
  assert.deepEqual(calls.map(call => call[1]), [{ kind: 'release', itemId: 'T-1', commit }]);
});

test('switching commits replaces same-named evidence while refresh preserves unchanged media', async () => {
  const source = await readFile(new URL('./orders.js', import.meta.url), 'utf8');
  const el = (tag, textContent, className) => ({
    tag, textContent, className, dataset: {}, children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    querySelector(selector) { return this.children.find(node => '.' + node.className === selector); },
    setAttribute() {}, addEventListener() {},
  });
  const render = runInNewContext(source + '\nrenderProductEvidence', { el });
  const section = el('section');
  const file = { name: 'same.mp4', kind: 'video', modified: 1 };
  render({ id: 'T-1', commit, productEvidence: [file] }, section);
  const first = section.children[1].children[0];
  render({ id: 'T-1', commit, productEvidence: [file] }, section);
  assert.equal(section.children[1].children[0], first);
  const old = 'b'.repeat(40);
  render({ id: 'T-1', commit: old, productEvidence: [file] }, section);
  const second = section.children[1].children[0];
  assert.notEqual(second, first);
  assert.equal(second.children[1].src, `/api/product-evidence/T-1/${old}/same.mp4`);
  render({ id: 'T-1', commit: old, productEvidence: [] }, section);
  assert.equal(section.children[1].textContent, '暂无产品证据');
});

test('detail keeps the player connected through polling and renders text as data', async () => {
  const source = await readFile(new URL('./orders.js', import.meta.url), 'utf8');
  const el = (tag, textContent, className) => ({
    tag, textContent, className, dataset: {}, children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    querySelectorAll() { return []; },
    querySelector(selector) { return this.children.find(node => '.' + node.className === selector); },
    getBoundingClientRect: () => ({ left: 0 }), scrollBy() {}, removeAttribute() {},
    showModal() { this.open = true; },
    addEventListener(name, callback) { this[name] = callback; }, setAttribute() {}, remove() {}, before() {}, after() {}, focus() {},
  });
  let drawer;
  const reader = el('section');
  reader.after = node => { drawer = node; };
  const dialogImage = { removeAttribute() {} };
  const dialog = { open: false, querySelector: () => dialogImage };
  const render = runInNewContext(source + '\nrenderOrder', {
    el, get: id => id === 'evidence-dialog' ? dialog : id === 'reader' ? reader : el(id), badge: el, timestamp: el, runState: () => '已完成',
    fetch: async path => ({ ok: path === base + encodeURIComponent(note), text: async () => content }),
  });
  const body = el('div');
  const order = {
    id: 'T-1', status: '已本地提交', commit, runs: [{ id: 1, summary: receipt(commit) }],
    cards: [], open: [], active: [], productEvidence: [
      { name: '录屏 1.webm', kind: 'video' }, { name: note, kind: 'text' }, { name: '截图.png', kind: 'image' },
    ],
  };
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  const find = tag => flatten(drawer).find(node => node.tag === tag);
  const showCommit = root => flatten(root).find(node => node.className === 'history-record' &&
    flatten(node).some(child => child.tag === 'code' && child.textContent === commit.slice(0, 8))).click();
  render(body, order);
  assert.equal(drawer, undefined);
  showCommit(body);
  await new Promise(resolve => setImmediate(resolve));
  const video = find('video');
  assert.equal(video?.src, clip);
  assert.equal(video.controls, true);
  assert.equal(find('pre').textContent, content);
  assert.equal(find('img').alt, '截图.png');
  assert.ok(flatten(drawer).some(node => node.tag === 'textarea'));
  assert.ok(flatten(drawer).some(node => node.tag === 'button' && node.textContent === '提交反馈'));
  assert.ok(flatten(drawer).some(node => node.tag === 'input' && node.type === 'checkbox' && !node.checked));
  body.replaceChildren = () => assert.fail('the player would be detached');
  render(body, structuredClone(order));
  assert.equal(find('video'), video);
  const pending = el('div');
  render(pending, { ...order, status: '待核实' });
  showCommit(pending);
  assert.ok(find('video'));
});
