import { Worker } from 'node:worker_threads';
import { isAbsolute } from 'node:path';

const jobs = new Map();
const key = (itemId, commit) => JSON.stringify([itemId, commit]);
const stages = new Set(['push', 'build', 'deploy']);

export function operationFor(itemId, commit) {
  return jobs.get(key(itemId, commit));
}

export function startOperation(input) {
  if (!input || !['push', 'release'].includes(input.kind) || typeof input.itemId !== 'string' || !input.itemId || input.itemId.length > 256 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.commit) || Object.keys(input).length !== 3) throw new Error('操作请求格式不正确');
  const executor = process.env.DASHBOARD_OPERATION_EXECUTOR;
  const config = process.env.DASHBOARD_OPERATION_CONFIG;
  if (!executor || !config || !isAbsolute(executor) || !isAbsolute(config)) throw new Error('未配置本地执行程序或配置文件');
  const id = key(input.itemId, input.commit);
  if (jobs.get(id)?.status === 'running') throw new Error('此提交的操作正在进行');
  const job = { ...input, status: 'running', stage: 'push', stages: ['push'] };
  const worker = new Worker(new URL('./operation-worker.mjs', import.meta.url), { workerData: { input, executor, config } });
  jobs.set(id, job);
  const fail = reason => Object.assign(job, { status: 'failed', reason });
  worker.on('message', ({ progress, result, error }) => {
    if (progress?.itemId === input.itemId && progress.commit === input.commit && stages.has(progress.stage)) {
      job.stage = progress.stage;
      if (!job.stages.includes(progress.stage)) job.stages.push(progress.stage);
    }
    if (error) return fail(error);
    if (!result) return;
    if (result.itemId !== input.itemId || result.commit !== input.commit) return fail('执行程序返回的提交不匹配');
    if (result.status === 'failed' && typeof result.reason === 'string' && (!result.stage || stages.has(result.stage))) Object.assign(job, result, { stage: result.stage || job.stage });
    else if (input.kind === 'push' && ['pushed', 'already-pushed'].includes(result.status)) Object.assign(job, result);
    else if (input.kind === 'release' && result.status === 'released' && typeof result.project === 'string' && typeof result.environment === 'string' && result.environment.trim() && Number.isSafeInteger(result.buildNo) && result.buildNo > 0 && typeof result.url === 'string' && /^https?:\/\//.test(result.url)) Object.assign(job, result);
    else fail('执行程序未返回有效结果');
  });
  worker.on('error', () => fail('无法启动本地执行程序'));
  worker.on('exit', () => { if (job.status === 'running') fail('执行程序未返回有效结果'); });
  return job;
}
