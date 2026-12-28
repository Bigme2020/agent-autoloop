// Construct local receiver records for tests that need an established delivery.
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

export async function receiverFixture(home, existingRepo) {
  const repo = existingRepo ?? join(home, 'receiver-repo');
  if (!existingRepo) {
    await mkdir(repo, { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
  }
  await writeFile(join(home, 'receiver.draft.json'), JSON.stringify({ repo }));
  const common = execFileSync('git', ['-C', repo, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim();
  const workspace = join(resolve(repo, common), 'issue-tracker-workspaces');
  for (const name of ['turns', 'receipts', 'commit-intents']) await mkdir(join(workspace, name), { recursive: true });
  return async runs => {
    for (const run of runs) {
      const match = /^检查通过，本地提交 ([a-f0-9]{40}|[a-f0-9]{64})；/.exec(run.summary ?? '');
      if (run.state !== 'done' || !match) continue;
      const itemId = run.events.find(event => event.source === 'issue-tracker')?.subject;
      const key = createHash('sha256').update(`issue-receiver-run:${run.id}`).digest('hex');
      await writeFile(join(workspace, 'turns', `${run.id}.json`), JSON.stringify({ key }));
      await writeFile(join(workspace, 'receipts', `${key}.txt`), `${run.summary}\n`);
      await writeFile(join(workspace, 'commit-intents', `${key}.json`), JSON.stringify({ itemId, commit: match[1], installed: match[1] }));
    }
  };
}

export function deliveredRuns(runs) {
  return new Map(runs.flatMap(run => {
    const match = /^检查通过，本地提交 ([a-f0-9]{40}|[a-f0-9]{64})；/.exec(run.summary ?? '');
    const itemId = run.events.find(event => event.source === 'issue-tracker')?.subject;
    return match ? [[run.id, { itemId, commit: match[1] }]] : [];
  }));
}
