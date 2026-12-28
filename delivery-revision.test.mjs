// Prevent a revision's installed commit from being attributed to an unrelated feedback event.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { orderReader } from './orders.mjs';
import { receiverFixture } from './test-delivery-fixture.mjs';

test('a linked revision and its installed intent establish a new delivery', async t => {
  const home = await mkdtemp(join(tmpdir(), 'revision-proof-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const install = await receiverFixture(home);
  const workspace = join(home, 'receiver-repo', '.git', 'issue-tracker-workspaces');
  for (const dir of ['revisions', 'feedback']) await mkdir(join(workspace, dir), { recursive: true });
  const digest = value => createHash('sha256').update(value).digest('hex');
  const previous = 'a'.repeat(40), commit = 'b'.repeat(40);
  const feedback = { id: 'revision-1', itemId: 'ticket', commit: previous, kind: 'revise', text: '请修改' };
  const detail = JSON.stringify(feedback), hash = digest(detail), key = digest(JSON.stringify(['issue-tracker', feedback.id]));
  const turn = digest('issue-receiver-run:2');
  const first = { id: 1, rule: 'issue-tracker-receive', state: 'done', events: [{ source: 'issue-tracker', subject: 'ticket' }], summary: `检查通过，本地提交 ${previous}；完成` };
  const revised = { ...first, id: 2, summary: `检查通过，本地提交 ${commit}；修改完成` };
  await install([first, revised]);
  // Revision installs under the feedback key, not the turn key.
  await rm(join(workspace, 'commit-intents', `${turn}.json`));
  await writeFile(join(workspace, 'commit-intents', `${key}.json`), JSON.stringify({ itemId: 'ticket', commit, installed: commit, revision: key, head: previous }));
  await writeFile(join(workspace, 'revisions', `${key}.json`), JSON.stringify({ key, firstTurn: turn, id: feedback.id, requestHash: hash, itemId: feedback.itemId, commit: previous }));
  const status = { id: feedback.id, itemId: feedback.itemId, commit: previous, kind: 'revise', requestHash: hash, deliveredCommit: commit, summary: '修改完成' };
  await writeFile(join(workspace, 'receipts', `${turn}.txt.inputs`), JSON.stringify({ events: [feedback.id], answers: [], timers: [], revision: key }));
  await writeFile(join(workspace, 'feedback', `${key}.status.json`), JSON.stringify(status));
  const state = { runs: [revised, first], cards: [], recentCards: [] };
  const get = async path => path.includes('/2/') ? [{ seq: 1, changes: [
    { table: 'run_events', key: '2:10', row: { run_id: 2, event_id: 10 } },
    { table: 'events', row: { id: 10, source: 'issue-tracker', type: 'issue.feedback', subject: 'ticket', key: feedback.id, detail } },
  ] }] : [];
  const pending = { ...revised, state: 'claimed', summary: undefined };
  let [order] = await orderReader(home)({ ...state, runs: [pending, first] }, get, { includeLocal: false });
  assert.equal(order.commit, undefined);
  [order] = await orderReader(home)(state, get, { includeLocal: false });
  assert.equal(order.commit, commit);
  assert.equal(order.history.find(entry => entry.commit === previous).feedback[0].reply, '修改完成');
  const later = { ...revised, id: 3 };
  await install([later]);
  const laterTurn = digest('issue-receiver-run:3');
  await rm(join(workspace, 'commit-intents', `${laterTurn}.json`));
  await writeFile(join(workspace, 'receipts', `${laterTurn}.txt.inputs`), JSON.stringify({ events: [], answers: [8], timers: [], revision: key }));
  [order] = await orderReader(home)({ ...state, runs: [later, revised, first] }, get, { includeLocal: false });
  assert.equal(order.commit, commit);
  assert.equal(order.history.find(entry => entry.commit === commit).runId, 3);
  await writeFile(join(workspace, 'feedback', `${key}.status.json`), JSON.stringify({ ...status, requestHash: '0'.repeat(64) }));
  [order] = await orderReader(home)(state, get, { includeLocal: false });
  assert.equal(order.commit, undefined);
});
