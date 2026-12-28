// Failure mode: opening from the desktop leaves the ticket visible or asks for manual login.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('desktop login clears the address and authenticates before actions', async () => {
  const ticket = 'a'.repeat(64);
  const location = new URL(`http://127.0.0.1:4322/#desktop-login=${ticket}`);
  const storage = new Map();
  const calls = [];
  const window = {
    prompt() { assert.fail('desktop login asked for manual input'); },
    async fetch(path, options) {
      assert.equal(location.hash, '');
      calls.push(path);
      if (path === '/api/session') {
        assert.equal(options.body.get('ticket'), ticket);
        return { ok: true, json: async () => ({ token: 'browser-session' }) };
      }
      assert.equal(options.headers.get('X-Dashboard-Session'), 'browser-session');
    },
  };
  runInNewContext(await readFile(new URL('./auth.js', import.meta.url), 'utf8'), {
    window, location, Headers, URL, URLSearchParams,
    sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    history: { replaceState: (_state, _title, url) => { location.href = new URL(url, location).href; } },
  });
  await window.fetch('/api/feedback', { method: 'POST' });
  assert.equal(location.href, 'http://127.0.0.1:4322/');
  assert.deepEqual(calls, ['/api/session', '/api/feedback']);
});
