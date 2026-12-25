import { parentPort, workerData } from 'node:worker_threads';
import { open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

try {
  const { input, executor, config } = workerData;
  const file = await open(config, 'r');
  let trusted;
  try {
    const info = await file.stat();
    if (!info.isFile() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) throw new Error('执行配置文件必须仅限当前用户访问');
    trusted = JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
  const { executeLocalWorkItemOperation } = await import(pathToFileURL(executor).href);
  if (typeof executeLocalWorkItemOperation !== 'function') throw new Error('执行程序接口无效');
  const result = await executeLocalWorkItemOperation(input, trusted, progress => parentPort.postMessage({ progress }));
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : '执行程序失败' });
}
