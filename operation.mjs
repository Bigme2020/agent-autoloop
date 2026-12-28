import { Worker } from 'node:worker_threads';
import { isAbsolute, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';

const stages = new Set(['push', 'build', 'deploy']);
const key = (itemId, commit) => JSON.stringify([itemId, commit]);

export function operationStore(home) {
  const dir = join(home, 'dashboard-operations');
  const jobs = new Map();
  let unreadable = false;
  let names = [];
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    names = readdirSync(dir);
  } catch { unreadable = true; }
  const save = (id, record) => {
    const path = join(dir, createHash('sha256').update(id).digest('hex') + '.json');
    const temp = path + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
    renameSync(temp, path);
  };
  for (const name of names.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
    try {
      const record = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const job = record.operation;
      const id = key(job.itemId, job.commit);
      if (typeof job.itemId !== 'string' || !job.itemId || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(job.commit) || !['push', 'release'].includes(job.kind) || !['running', 'unknown', 'failed', 'released', 'pushed', 'already-pushed'].includes(job.status) || name !== createHash('sha256').update(id).digest('hex') + '.json' || !Array.isArray(record.releases) || !record.releases.every(release => release && typeof release.environment === 'string' && release.environment.trim() && Number.isSafeInteger(release.buildNo) && release.buildNo > 0 && typeof release.url === 'string' && /^https?:\/\//.test(release.url))) throw new Error('invalid record');
      if (job.status === 'released' && (job.kind !== 'release' || record.releases.length === 0)) throw new Error('invalid record');
      if (job.status === 'running') job.status = 'unknown';
      jobs.set(id, record);
    } catch { unreadable = true; }
  }
  return {
    operationFor: (itemId, commit) => jobs.get(key(itemId, commit))?.operation,
    releasesFor: (itemId, commit) => jobs.get(key(itemId, commit))?.releases ?? [],
    startOperation(input) {
      if (!input || !['push', 'release'].includes(input.kind) || typeof input.itemId !== 'string' || !input.itemId || input.itemId.length > 256 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.commit) || Object.keys(input).length !== 3) throw new Error('操作请求格式不正确');
      const executor = process.env.DASHBOARD_OPERATION_EXECUTOR;
      const config = process.env.DASHBOARD_OPERATION_CONFIG;
      if (!executor || !config || !isAbsolute(executor) || !isAbsolute(config)) throw new Error('未配置本地执行程序或配置文件');
      if (unreadable) throw new Error('发布记录无法读取，请先检查数据目录');
      const id = key(input.itemId, input.commit);
      const previous = jobs.get(id);
      if (['running', 'unknown'].includes(previous?.operation.status)) throw new Error('此提交的操作正在进行或结果待核实');
      const job = { ...input, status: 'running', stage: 'push', stages: ['push'] };
      const record = { operation: job, releases: previous?.releases ?? [] };
      try { save(id, record); } catch { throw new Error('发布记录保存失败，请检查数据目录'); }
      jobs.set(id, record);
      const fail = reason => { if (jobs.get(id) !== record || job.status !== 'running') return; Object.assign(job, { status: 'failed', reason }); save(id, record); };
      const handle = action => (...args) => {
        if (jobs.get(id) !== record) return;
        const releaseCount = record.releases.length;
        try { action(...args); }
        catch {
          record.releases.length = releaseCount;
          job.status = 'unknown';
          job.reason = '发布记录保存失败，请核对测试环境';
          console.error('发布记录保存失败，请核对测试环境');
        }
      };
      let worker;
      try { worker = new Worker(new URL('./operation-worker.mjs', import.meta.url), { workerData: { input, executor, config } }); }
      catch (error) { fail('无法启动本地执行程序'); throw error; }
      worker.on('message', handle(({ progress, result, error }) => {
        if (progress?.itemId === input.itemId && progress.commit === input.commit && stages.has(progress.stage) && job.status !== 'unknown') {
          job.stage = progress.stage;
          if (!job.stages.includes(progress.stage)) job.stages.push(progress.stage);
          save(id, record);
        }
        if (error) { if (job.status !== 'unknown') fail(error); return; }
        if (!result) return;
        if (result.itemId !== input.itemId || result.commit !== input.commit) return fail('执行程序返回的提交不匹配');
        if (result.status === 'failed' && typeof result.reason === 'string' && (!result.stage || stages.has(result.stage))) Object.assign(job, result, { stage: result.stage || job.stage });
        else if (input.kind === 'push' && ['pushed', 'already-pushed'].includes(result.status)) Object.assign(job, result);
        else if (input.kind === 'release' && result.status === 'released' && typeof result.project === 'string' && typeof result.environment === 'string' && result.environment.trim() && Number.isSafeInteger(result.buildNo) && result.buildNo > 0 && typeof result.url === 'string' && /^https?:\/\//.test(result.url)) {
          Object.assign(job, result);
          record.releases.push({ environment: result.environment, buildNo: result.buildNo, url: result.url });
        } else return fail('执行程序未返回有效结果');
        save(id, record);
      }));
      worker.on('error', handle(() => fail('无法启动本地执行程序')));
      worker.on('exit', handle(() => { if (job.status === 'running') fail('执行程序未返回有效结果'); }));
      return job;
    },
  };
}
