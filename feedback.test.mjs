// Verify feedback validation and routing for the current work item and commit.
// Failure mode: feedback must cross the collector boundary only through an authenticated relay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { submitFeedback } from './feedback.mjs';
import { receiverFixture } from './test-delivery-fixture.mjs';

const commit = 'a'.repeat(40), id = '123e4567-e89b-42d3-a456-426614174000';
const secret = 'launch-secret-123456789012345678901234';
const token = 'relay-token-12345678901234567890123456';
async function listen(server) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; }
async function freePort() { const server = createServer(); const port = await listen(server); await new Promise(resolve => server.close(resolve)); return port; }

test('feedback requires a session, current delivery and an authenticated collector relay', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dashboard-feedback-'));
  let child, relay, untrustedRelay, hub, tlsHub;
  t.after(async () => {
    for (const process of [child, relay, untrustedRelay]) if (process && process.exitCode === null && process.signalCode === null && process.kill()) await once(process, 'exit');
    if (hub?.listening) await new Promise(resolve => hub.close(resolve));
    if (tlsHub?.listening) await new Promise(resolve => tlsHub.close(resolve));
    await rm(home, { recursive: true, force: true });
  });
  const events = []; let routed = ['issue-tracker-receive'];
  const run = { id: 1, state: 'done', rule: 'issue-tracker-receive', summary: `检查通过，本地提交 ${commit}；完成`, events: [{ source: 'issue-tracker', subject: 'T-1' }] };
  const runs = [run];
  await (await receiverFixture(home))([run]);
  hub = createServer(async (req, res) => {
    if (req.url === '/v1/events') { let data = ''; for await (const chunk of req) data += chunk; events.push({ auth: req.headers.authorization, body: JSON.parse(data) }); return res.end(JSON.stringify({ routed })); }
    res.end(JSON.stringify(req.url === '/v1/state' ? { runs, cards: [], recentCards: [] } : []));
  });
  const cert = join(home, 'cert.pem'), certKey = join(home, 'cert-key.pem');
  execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', certKey, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  tlsHub = createHttpsServer({ key: await readFile(certKey), cert: await readFile(cert) }, async (req, res) => {
    let data = ''; for await (const chunk of req) data += chunk;
    events.push({ auth: req.headers.authorization, body: JSON.parse(data) });
    res.end(JSON.stringify({ routed }));
  });
  const tlsPort = await listen(tlsHub);
  const hubPort = await listen(hub), relayPort = await freePort(), port = await freePort();
  await writeFile(join(home, 'config.json'), JSON.stringify({ url: `http://127.0.0.1:${hubPort}`, owner: 'owner-secret' }));
  const key = join(home, 'source.key'), tokenFile = join(home, 'relay.token');
  await writeFile(key, 'source-secret'); await writeFile(tokenFile, token, { mode: 0o600 });
  const untrustedPort = await freePort();
  untrustedRelay = spawn(process.execPath, ['feedback-relay.mjs'], { cwd: new URL('.', import.meta.url), env: { ...process.env, FEEDBACK_RELAY_PORT: String(untrustedPort), FEEDBACK_RELAY_TOKEN_FILE: tokenFile, ISSUE_TRACKER_SOURCE_KEY_FILE: key, FEEDBACK_HUB_URL: `https://127.0.0.1:${tlsPort}`, NODE_EXTRA_CA_CERTS: '', NODE_TLS_REJECT_UNAUTHORIZED: '1' } });
  await Promise.race([once(untrustedRelay.stdout, 'data'), once(untrustedRelay, 'exit').then(() => { throw Error('Untrusted relay stopped'); })]);
  const untrustedInput = { id, itemId: 'T-1', commit, kind: 'discuss', text: '证书不可信' };
  assert.equal((await submitFeedback(untrustedInput, [{ id: 'T-1', commit, status: '已本地提交' }], `http://127.0.0.1:${untrustedPort}`, tokenFile)).status, 503);
  assert.equal(events.length, 0);
  relay = spawn(process.execPath, ['feedback-relay.mjs'], { cwd: new URL('.', import.meta.url), env: { ...process.env, FEEDBACK_RELAY_PORT: String(relayPort), FEEDBACK_RELAY_TOKEN_FILE: tokenFile, ISSUE_TRACKER_SOURCE_KEY_FILE: key, FEEDBACK_HUB_URL: `https://127.0.0.1:${tlsPort}`, NODE_EXTRA_CA_CERTS: cert } });
  child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('.', import.meta.url), env: { ...process.env, AGENT_AUTOLOOP_HOME: home, AUTOLOOP_DASHBOARD_PORT: String(port), DASHBOARD_LAUNCH_SECRET: secret, FEEDBACK_RELAY_URL: `http://127.0.0.1:${relayPort}`, FEEDBACK_RELAY_TOKEN_FILE: tokenFile, ISSUE_TRACKER_SOURCE_KEY_FILE: '/not-accessible-to-dashboard' } });
  const ready = process => Promise.race([once(process.stdout, 'data'), once(process, 'exit').then(() => { throw Error('Process stopped before listening'); })]);
  await Promise.all([ready(child), ready(relay)]);
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(base + '/api/session', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin: base }, body: new URLSearchParams({ secret }), redirect: 'manual' });
  const sessionToken = (await login.json()).token;
  const post = (body, extra = {}) => fetch(base + '/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', origin: base, 'x-dashboard-session': sessionToken, ...extra }, body: JSON.stringify(body) });
  const input = { id, itemId: 'T-1', commit, kind: 'discuss', text: '为什么换行？' };
  assert.equal((await fetch(`http://127.0.0.1:${relayPort}/feedback`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' }, body: JSON.stringify(input) })).status, 403);
  assert.equal((await post(input, { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await post({ ...input, commit: 'b'.repeat(40) })).status, 409);
  assert.equal((await post({ ...input, text: 'x'.repeat(4000) })).status, 400);
  assert.equal(events.length, 0);
  assert.equal((await post(input)).status, 200);
  assert.equal(events[0].auth, 'Bearer source-secret');
  assert.deepEqual(JSON.parse(events[0].body.detail), input);
  const revision = { ...input, id: '123e4567-e89b-42d3-a456-426614174002', kind: 'revise', text: '请修改' };
  assert.equal((await post(revision)).status, 200);
  assert.deepEqual(JSON.parse(events[1].body.detail), revision);
  const newCommit = 'b'.repeat(40);
  const turn = createHash('sha256').update('issue-receiver-run:2').digest('hex');
  const workspace = join(home, 'receiver-repo', '.git', 'issue-tracker-workspaces');
  await mkdir(join(workspace, 'deliveries'));
  await writeFile(join(workspace, 'turns', '2.json'), JSON.stringify({ key: turn }));
  await writeFile(join(workspace, 'commit-intents', `${turn}.json`), JSON.stringify({ itemId: 'T-1', commit: newCommit, installed: newCommit }));
  await writeFile(join(workspace, 'deliveries', '2.json'), JSON.stringify({ itemId: 'T-1', commit: newCommit, intentKey: turn, turnKey: turn }));
  runs.unshift({ ...run, id: 2, summary: '待你处理：进度回写中断' });
  assert.equal((await post({ ...input, id: '123e4567-e89b-42d3-a456-426614174003' })).status, 409);
  runs.shift();
  routed = ['unrelated-rule'];
  const unrouted = await post({ ...input, id: '123e4567-e89b-42d3-a456-426614174001' });
  assert.equal(unrouted.status, 422); assert.equal((await unrouted.json()).code, 'unrouted');
});
