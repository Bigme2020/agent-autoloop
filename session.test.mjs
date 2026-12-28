// Failure mode: forged local browser headers must not authorize privileged dashboard actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('launch secret creates one session and forged headers alone cannot write', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dashboard-session-'));
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('.', import.meta.url), env: { ...process.env, AGENT_AUTOLOOP_HOME: home, AUTOLOOP_DASHBOARD_PORT: String(port), DASHBOARD_LAUNCH_SECRET: 'test-launch-secret-12345678901234567890' } });
  t.after(async () => { if (child.kill()) await once(child, 'exit'); await rm(home, { recursive: true, force: true }); });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error('Server stopped before listening'); })]);
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', origin: base };
  for (const path of ['/api/feedback', '/api/operations', '/api/cards/1/answer', '/api/cards/1/resolve', '/api/runs/1/cancel']) assert.equal((await fetch(base + path, { method: 'POST', headers, body: '{}' })).status, 403);
  const login = secret => fetch(base + '/api/session', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin: base }, body: new URLSearchParams({ secret }), redirect: 'manual' });
  assert.equal((await login('wrong')).status, 403);
  const response = await login('test-launch-secret-12345678901234567890'); assert.equal(response.status, 200);
  const token = (await response.json()).token; assert.equal(response.headers.get('set-cookie'), null);
  assert.equal((await login('test-launch-secret-12345678901234567890')).status, 403);
  assert.notEqual((await fetch(base + '/api/feedback', { method: 'POST', headers: { ...headers, 'x-dashboard-session': token }, body: '{}' })).status, 403);

  const socketPath = join(home, `login-${port}.sock`);
  const mode = (await stat(home)).mode & 0o777;
  assert.equal(mode, 0o700);
  const socket = await stat(socketPath);
  assert.ok(socket.isSocket());
  assert.equal(socket.mode & 0o777, 0o600);
  const issue = () => new Promise((resolve, reject) => {
    const req = request({ socketPath, path: '/', method: 'POST' }, res => {
      let body = '';
      res.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
        assert.equal(res.statusCode, 200);
        resolve(JSON.parse(body).ticket);
      });
    });
    req.on('error', reject).end();
  });
  const redeem = (ticket, origin = base) => fetch(base + '/api/session', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin },
    body: new URLSearchParams({ ticket }),
  });
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
  assert.equal((await redeem('wrong')).status, 403);
  for (let attempt = 0; attempt < 2; attempt++) {
    const ticket = await issue();
    assert.match(ticket, /^[a-f0-9]{64}$/);
    assert.equal((await redeem(ticket, 'http://127.0.0.1:8000')).status, 403);
    const accepted = await redeem(ticket);
    assert.equal(accepted.status, 200);
    const sessionCheck = await fetch(base + '/api/session', {
      headers: { 'sec-fetch-site': 'same-origin', 'x-dashboard-session': (await accepted.json()).token },
    });
    assert.equal(sessionCheck.status, 200);
    assert.equal((await redeem(ticket)).status, 403);
  }
});
