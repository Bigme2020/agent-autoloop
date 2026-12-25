import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const types = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.webm', 'video/webm'],
  ['.mp4', 'video/mp4'], ['.txt', 'text/plain; charset=utf-8'],
]);
const component = value => typeof value === 'string' && value && !value.startsWith('.') && !/[/\\\x00-\x1f\x7f]/.test(value);
const fileType = name => component(name) && types.get(extname(name).toLowerCase());
const regular = stat => stat.isFile() && stat.nlink === 1;

export function evidenceRequest(path) {
  const match = /^\/api\/product-evidence\/([^/?]+)\/([0-9a-f]{40}|[0-9a-f]{64})\/([^/?]+)$/.exec(path);
  if (!match) return;
  try {
    const id = decodeURIComponent(match[1]);
    const commit = match[2];
    const name = decodeURIComponent(match[3]);
    if (component(id) && fileType(name)) return { id, commit, name };
  } catch {
    return;
  }
}

// Match directory entries literally even on case-insensitive filesystems.
async function directory(home, order) {
  if (!component(order?.id) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(order.commit)) return;
  let dir = join(home, 'product-evidence');
  if (!(await lstat(dir)).isDirectory()) return;
  for (const part of [order.id, order.commit]) {
    if (!(await readdir(dir)).includes(part)) return;
    dir = join(dir, part);
    if (!(await lstat(dir)).isDirectory()) return;
  }
  return dir;
}

export async function productEvidence(home, order) {
  const dir = await directory(home, order).catch(() => null);
  if (!dir) return [];
  const files = [];
  for (const name of (await readdir(dir).catch(() => [])).sort()) {
    const type = fileType(name);
    if (!type) continue;
    const stat = await lstat(join(dir, name)).catch(() => null);
    if (stat && regular(stat)) files.push({ name, kind: type.split('/')[0], modified: stat.mtimeMs });
  }
  return files;
}

function byteRange(range, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || !size) return;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  if (start <= end) return { start, end };
}

export async function serveEvidence(home, orders, target, range, response, headers) {
  const owner = orders.find(o => o.id === target.id && o.history?.some(entry => entry.kind === 'commit' && entry.commit === target.commit));
  const order = owner && { id: owner.id, commit: target.commit };
  const dir = await directory(home, order);
  if (!dir || !(await readdir(dir)).includes(target.name)) return false;
  const path = join(dir, target.name);
  const before = await lstat(path);
  if (!regular(before)) return false;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    // Recheck the path after opening, then stream only from this descriptor.
    const stat = await file.stat();
    if (!regular(stat) || stat.dev !== before.dev || stat.ino !== before.ino) return false;
    if (await directory(home, order) !== dir) return false;
    const current = await lstat(path);
    if (!regular(current) || current.dev !== stat.dev || current.ino !== stat.ino) return false;
    const { size } = stat;
    const type = fileType(target.name);
    const out = { ...headers, 'Content-Type': type, 'Content-Length': size };
    const video = type.startsWith('video/');
    if (video) out['Accept-Ranges'] = 'bytes';
    let span;
    if (video && range !== undefined) {
      span = byteRange(range, size);
      if (!span) {
        response.writeHead(416, { ...out, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
        response.end();
        return true;
      }
      out['Content-Range'] = `bytes ${span.start}-${span.end}/${size}`;
      out['Content-Length'] = span.end - span.start + 1;
    }
    response.writeHead(span ? 206 : 200, out);
    await pipeline(file.createReadStream(span), response);
    return true;
  } finally {
    await file.close();
  }
}
