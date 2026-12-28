import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { evidenceRequest, productEvidence, serveEvidence } from './product-evidence.mjs';
import { orderReader } from './orders.mjs';
import { operationStore } from './operation.mjs';
import { submitFeedback } from './feedback.mjs';
import { desktopLogin } from './desktop-login.mjs';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const port = Number(process.env.AUTOLOOP_DASHBOARD_PORT ?? 4321);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid dashboard port');
const address = `127.0.0.1:${port}`;
const configPath = join(process.env.AGENT_AUTOLOOP_HOME ?? join(homedir(), '.agent-autoloop'), 'config.json');
const home = dirname(configPath);
const desktop = desktopLogin(home, port);
const readOrders = orderReader(home);
const { operationFor, releasesFor, startOperation } = operationStore(home);
const assets = new Map([
  ['/orders.js', ['orders.js', 'text/javascript']],
  ['/auth.js', ['auth.js', 'text/javascript']],
  ['/orders.css', ['orders.css', 'text/css']],
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
};

const statePath = /^\/api\/(?:state(?:\?before=[1-9]\d*)?|runs\/[1-9]\d*\/why|health)$/;
const cardAction = /^\/api\/cards\/([1-9]\d*)\/(answer|resolve)$/;
const runAction = /^\/api\/runs\/([1-9]\d*)\/(cancel)$/;
const maxBodyBytes = 64 * 1024;
const maxCancelBytes = 1024 * 1024;
const launchSecret = process.env.DASHBOARD_LAUNCH_SECRET ?? randomBytes(32).toString('hex');
if (launchSecret.length < 32) throw new Error('Dashboard launch secret must be at least 32 characters');
const session = randomBytes(32).toString('hex');
let bootstrapAvailable = true;
const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const hasSession = request => equal(request.headers['x-dashboard-session'], session);

createServer(async (request, response) => {
  const send = (status, type, body) => {
    response.writeHead(status, { ...headers, 'Content-Type': `${type}; charset=utf-8` });
    response.end(body);
  };
  const fail = (status, message) => send(status, 'application/json', JSON.stringify({ message }));
  if (request.headers.host !== address) return fail(403, '请使用启动时显示的本机地址');
  const path = request.url ?? '/';
  if (path === '/api/session') {
    if (request.method === 'GET' && request.headers['sec-fetch-site'] === 'same-origin') return hasSession(request) ? send(200, 'application/json', '{}') : fail(403, '请登录');
    if (request.method !== 'POST' || request.headers.origin !== `http://${address}` || request.headers['sec-fetch-site'] !== 'same-origin' || request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return fail(403, '请在工作台登录');
    let data = '';
    try { for await (const chunk of request) { data += chunk; if (data.length > 4096) return fail(413, '提交内容过长'); } }
    catch { return; }
    const input = new URLSearchParams(data);
    if (!desktop.redeem(input.get('ticket'))) {
      if (!bootstrapAvailable || !equal(input.get('secret'), launchSecret)) return fail(403, '登录凭据不正确或已使用');
      bootstrapAvailable = false;
    }
    return send(200, 'application/json', JSON.stringify({ token: session }));
  }
  const [, id, action] = cardAction.exec(path) ?? runAction.exec(path) ?? [];
  const operation = path === '/api/operations';
  const feedback = path === '/api/feedback';
  const writing = action !== undefined || operation || feedback;
  if (writing && !hasSession(request)) return fail(403, '请先使用启动密钥登录');
  if (action && !Number.isSafeInteger(Number(id))) return fail(400, '编号不正确');
  if (request.method !== (writing ? 'POST' : 'GET')) return fail(405, '这个地址不支持此操作');
  const asset = assets.get(path);
  if (asset) return send(200, asset[1], readFileSync(new URL(asset[0], import.meta.url)));
  const evidence = evidenceRequest(path);
  if (!writing && !evidence && !statePath.test(path)) return fail(404, '页面不存在');
  if (request.headers['sec-fetch-site'] !== 'same-origin' ||
      (evidence && request.headers.origin !== undefined && request.headers.origin !== `http://${address}`) ||
      (writing && request.headers.origin !== `http://${address}`)) {
    return fail(403, '请在事项工作台内操作');
  }

  let body;
  if (writing) {
    if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      return fail(415, '提交格式不正确');
    }
    try {
      const chunks = [];
      const limit = action === 'cancel' ? maxCancelBytes : maxBodyBytes;
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > limit) return fail(413, '提交内容超过中台限制');
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, '提交格式不正确');
      if (operation) {
        try {
          const { url, owner } = JSON.parse(readFileSync(configPath, 'utf8'));
          if (typeof owner !== 'string' || !owner) throw new Error('本地配置缺少本人的密钥');
          const readHub = async route => {
            const res = await fetch(new URL(route, url), { headers: { Authorization: `Bearer ${owner}` }, redirect: 'error', signal: AbortSignal.timeout(5000) });
            if (!res.ok) throw new Error('无法核对当前工单');
            return res.json();
          };
          const state = await readHub('/v1/state');
          const orders = await readOrders(state, readHub, { includeLocal: false });
          const order = orders.find(order => order.id === input.itemId && order.commit === input.commit && order.status === '已本地提交');
          if (!order) return fail(409, '工单或提交已变化，请刷新数据');
          const current = await readHub('/v1/state');
          const latestOrders = await readOrders(current, readHub, { includeLocal: false });
          if (!latestOrders.some(order => order.id === input.itemId && order.commit === input.commit && order.status === '已本地提交')) return fail(409, '工单或提交已变化，请刷新数据');
          startOperation(input);
        } catch (error) { return fail(400, error.message); }
        return send(202, 'application/json', JSON.stringify({ accepted: true }));
      } else if (feedback) {
        body = input;
      } else if (action === 'answer') {
        const { choice, text } = input;
        if (Number.isSafeInteger(choice) && choice >= 0 && text === undefined) body = { choice };
        else if (choice === undefined && typeof text === 'string' && text.trim()) body = { text: text.trim() };
        else return fail(400, '请选择一个选项或填写文字');
      } else if (Object.keys(input).length === 0) {
        body = action === 'resolve' ? { reason: '本人在工作台关闭了待确认卡片' } : {};
      } else if (action === 'cancel' && Object.keys(input).length === 1 && Object.hasOwn(input, 'condition')) {
        body = { condition: input.condition };
      } else {
        return fail(400, '取消请求格式不正确');
      }
    } catch {
      return fail(400, '提交格式不正确');
    }
  }

  try {
    const { url, owner } = JSON.parse(readFileSync(configPath, 'utf8'));
    if (typeof owner !== 'string' || !owner) return fail(503, '本地配置缺少本人的密钥');
    if (feedback) {
      const get = async route => {
        const res = await fetch(new URL(route, url), { headers: { Authorization: `Bearer ${owner}` }, redirect: 'error', signal: AbortSignal.timeout(4000) });
        if (!res.ok) throw new Error('Unavailable history');
        return res.json();
      };
      const orders = await readOrders(await get('/v1/state'), get, { includeLocal: false });
      const result = await submitFeedback(body, orders, process.env.FEEDBACK_RELAY_URL, process.env.FEEDBACK_RELAY_TOKEN_FILE);
      return send(result.status, 'application/json', JSON.stringify(result));
    }
    const hubPath = evidence ? '/v1/state' : path === '/api/health' ? '/healthz' : path.replace('/api/', '/v1/');
    const result = await fetch(new URL(hubPath, url), {
      method: writing ? 'POST' : 'GET',
      headers: path === '/api/health' ? {} : {
        Authorization: `Bearer ${owner}`,
        ...(writing && { 'Content-Type': 'application/json' }),
      },
      body: writing ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (result.status === 401 || result.status === 403) return fail(503, '中台拒绝了当前本机配置的密钥');
    if (result.status === 404) return fail(404, writing ? '找不到这项记录，请刷新数据' : '中台没有返回这项数据');
    if (writing && [400, 409].includes(result.status)) {
      const { error } = await result.json();
      return fail(result.status, typeof error === 'string' ? error : '中台未接受这次提交');
    }
    if (!result.ok) return fail(502, `中台返回 HTTP ${result.status}`);
    const data = await result.json();
    if (path === '/api/state' || evidence) {
      try {
        data.orders = await readOrders(data, async route => {
          const res = await fetch(new URL(route, url), {
            headers: { Authorization: `Bearer ${owner}` }, redirect: 'error', signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) throw new Error('Unavailable history');
          return res.json();
        }, { includeLocal: !evidence });
        if (evidence) {
          if (await serveEvidence(home, data.orders, evidence, request.headers.range, response, headers)) return;
          return fail(404, '找不到这份产品证据');
        }
        for (const order of data.orders) {
          for (const entry of order.history ?? []) {
            if (entry.kind === 'commit') {
              entry.productEvidence = await productEvidence(home, { id: order.id, commit: entry.commit });
              entry.operation = operationFor(order.id, entry.commit);
              entry.releases = releasesFor(order.id, entry.commit);
            }
          }
          if (order.commit) {
            order.productEvidence = order.history?.find(entry => entry.kind === 'commit' && entry.commit === order.commit)?.productEvidence ?? [];
            order.operation = operationFor(order.id, order.commit);
          }
        }
      } catch {
        if (response.headersSent) return response.destroy();
        if (evidence) return fail(404, '找不到这份产品证据');
        data.orderError = '工单读取失败，请刷新重试。';
      }
    }
    send(200, 'application/json', JSON.stringify(data));
  } catch (error) {
    if (error.code === 'ENOENT') return fail(503, '未找到本地中台配置');
    fail(503, writing ? '暂时无法确认提交结果，请刷新数据后再试' : '暂时无法读取中台数据');
  }
}).listen(port, '127.0.0.1', async () => {
  try { await desktop.listen(); }
  catch { console.error('桌面自动登录通道未启动'); }
  console.log(`http://${address}/\n一次性启动密钥：${launchSecret}`);
});
