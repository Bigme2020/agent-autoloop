// Failure mode: a process impersonating the relay must not learn its reusable secret or submit feedback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { submitFeedback } from './feedback.mjs';

test('an impersonated relay receives neither the token nor feedback', async t => {
  const home = await mkdtemp(join(tmpdir(), 'relay-impersonation-'));
  const token = 'secret-relay-token-12345678901234567890';
  const file = join(home, 'token'); await writeFile(file, token);
  const requests = [];
  const server = createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; requests.push(JSON.stringify({ url: req.url, headers: req.headers, body })); res.end(JSON.stringify({ nonce: 'a'.repeat(64), proof: 'b'.repeat(64) })); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(home, { recursive: true, force: true }); });
  const input = { id: '123e4567-e89b-42d3-a456-426614174000', itemId: 'T-1', commit: 'a'.repeat(40), kind: 'discuss', text: 'private feedback' };
  const result = await submitFeedback(input, [{ id: 'T-1', commit: input.commit, status: '已本地提交' }], `http://127.0.0.1:${server.address().port}`, file);
  assert.equal(result.status, 503); assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0], /secret-relay-token|private feedback/);
});
