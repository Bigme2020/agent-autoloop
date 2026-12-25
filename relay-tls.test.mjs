// Failure mode: a local impostor or remote plaintext endpoint must not receive the collector bearer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('relay rejects plaintext hubs by default and permits only explicitly opted-in loopback tests', { timeout: 8000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'relay-policy-'));
  const token = join(home, 'token'), key = join(home, 'key');
  await writeFile(token, 'relay-token-12345678901234567890123456'); await writeFile(key, 'source-secret');
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const children = [];
  t.after(async () => { for (const child of children) if (child.exitCode === null && child.signalCode === null && child.kill()) await once(child, 'exit'); await rm(home, { recursive: true, force: true }); });
  async function start(url, args = [], extra = {}) {
    const child = spawn(process.execPath, ['feedback-relay.mjs', ...args], { cwd: new URL('.', import.meta.url), env: { ...process.env, FEEDBACK_RELAY_PORT: String(port), FEEDBACK_RELAY_TOKEN_FILE: token, ISSUE_TRACKER_SOURCE_KEY_FILE: key, FEEDBACK_HUB_URL: url, ...extra } });
    children.push(child);
    return Promise.race([once(child.stdout, 'data').then(() => ({ running: true, child })), once(child, 'exit').then(([code]) => ({ running: false, code, child }))]);
  }
  assert.equal((await start('http://127.0.0.1:12345')).running, false);
  assert.equal((await start('http://127.0.0.1:12345', [], { FEEDBACK_TEST_LOCAL_HTTP: 'true' })).running, false);
  assert.equal((await start('http://example.test:12345', ['--test-local-http'])).running, false);
  assert.equal((await start('https://127.0.0.1:12345', [], { NODE_TLS_REJECT_UNAUTHORIZED: '0' })).running, false);
  const allowed = await start('http://127.0.0.1:12345', ['--test-local-http']); assert.equal(allowed.running, true);
});
