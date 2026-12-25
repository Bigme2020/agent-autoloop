/* Isolated screenshots exercise the workbench through its existing browser entry point. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const older = '6358ce971da482bc0015554ce3dbfd49ddeb60a3';
const current = '8f4c2e1a55cbcc793f487beee9afd06656bf7313';
const id = 'DEMO-142';
const at = hour => `2026-12-18T${hour}:08:00+08:00`;
const run = (id, hour, summary, extras = {}) => ({ id, state: 'done', createdAt: at(hour), summary, ...extras });
const alignment = run(31, '09', '确认配送规则，补齐结算页的优惠和运费展示范围。');
const interrupted = run(33, '11', '检查没有完成，保留了上一次交付。', { state: 'cancelled', reason: '开发会话已断开。', nextStep: '恢复会话后重新运行结算检查。' });
const failed = run(35, '14', '自动检查停在空地址场景。', { state: 'failed', reason: '未选择地址时仍显示预计送达时间。', nextStep: '修复空地址后重跑结算用例。' });
const discussion = run(47, '17', '已确认优惠明细按使用顺序显示。讨论没有产生新的提交。');
const files = [
  { kind: 'image', name: '结算页截图.png' },
  { kind: 'video', name: '结算操作录屏.mp4' },
  { kind: 'text', name: '试用说明.txt' },
];
const states = {
  default: '当前提交', 'no-commit': '无提交', 'read-only': '当前不可操作',
  push: '正在推送', build: '正在打包', deploy: '正在部署', success: '发布成功',
  failure: '发布失败', unknown: '结果待核实', revise: '勾选要求修改', 'draft-change': '版本变化待确认',
};
const assets = new Map([
  ['/style.css', ['style.css', 'text/css']], ['/orders.css', ['orders.css', 'text/css']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']], ['/app.js', ['app.js', 'text/javascript']],
  ['/orders.js', ['orders.js', 'text/javascript']],
]);
const trial = (environment, buildNo) => ({ environment, buildNo, url: `/trial/${environment}` });
const entry = (commit, runId, hour, summary, additions) => ({ kind: 'commit', commit, runId, at: at(hour), summary, ...additions });
const record = run => ({ kind: 'run', run });

function fixture(state, released) {
  const operation = ['push', 'build', 'deploy'].includes(state) || released
    ? { status: 'running', stage: released ? 'push' : state }
    : state === 'failure'
      ? { status: 'failed', stage: 'deploy', reason: '测试环境未返回健康确认，请核对部署记录后重试。' }
      : state === 'unknown' ? { status: 'unknown' } : undefined;
  const order = {
    id, title: '结算页显示优惠明细与预计送达', scope: '核对优惠、运费和送达时间在结算页的显示。',
    status: state === 'read-only' ? '已停止' : '已本地提交', design: '有设计稿', role: '我负责前端实现',
    commit: current, cards: [], open: [], active: [], runs: [discussion, failed, interrupted, alignment],
    history: [record(alignment), entry(older, 32, '10', '完成优惠明细首版。', {
      releases: [trial('001', 101)],
      feedback: [{ kind: 'revise', text: '请补充无地址时的提示。', reply: '已安排在下一次提交调整。', at: at('10') }],
    }), record(interrupted), record(failed), entry(current, 46, '16', '补齐优惠明细，并在选择地址后显示预计送达时间。', {
      productEvidence: files, operation, releases: state === 'success' ? [trial('002', 102)] : [],
      feedback: [{ kind: 'discuss', text: '优惠券和会员折扣可以同时使用吗？', reply: '可以，明细分别显示两笔优惠。', at: at('16') }],
    }), record(discussion)],
  };
  if (state === 'no-commit') {
    const pending = { id: 64, runId: 33, version: 1, kind: 'ask', state: 'open', retry: true,
      title: '核对中断 · 结算页', text: '请恢复终端连接后继续核对结算规则。', options: ['重新核对并继续', '稍后再说'] };
    Object.assign(order, { title: '核对结算页配送规则', status: '核对中断', commit: undefined,
      cards: [pending], open: [pending], runs: [interrupted, alignment], history: [record(alignment), record(interrupted)] });
  }
  return { now: at('18'), timezone: 'Asia/Shanghai', orders: [order] };
}

function bootstrap(state) {
  return `
const state = ${JSON.stringify(state)};
const variantKey = 'demo-detail-variant';
let released = false;
const track = window.fetch.bind(window);
if (sessionStorage.getItem(variantKey) !== state) {
  sessionStorage.setItem(variantKey, state);
  sessionStorage.removeItem('issue-feedback:${id}');
  if (state === 'revise') sessionStorage.setItem('issue-feedback:${id}', '{"kind":"revise","commit":"${current}"}');
  if (state === 'draft-change') sessionStorage.setItem('issue-feedback:${id}', ${JSON.stringify(JSON.stringify({
    commit: older, kind: 'revise', text: '请把预计送达的提示放到配送选项旁，方便比较时间。',
  }))});
}
window.fetch = (resource, options) => {
  if (resource === '/api/state') return track('/api/state?state=' + state + (released ? '&released=1' : ''), options);
  if (resource === '/api/operations' && options?.method === 'POST') released = true;
  return track(resource, options);
};`;
}

const server = createServer(async (request, response) => {
  const send = (status, type, body) => {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; form-action 'none'" });
    response.end(body);
  };
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const selected = url.searchParams.get('state');
    const state = Object.hasOwn(states, selected) ? selected : 'default';
    if (request.method === 'POST' && ['/api/operations', '/api/feedback', '/api/cards/64/answer', '/api/cards/64/resolve'].includes(url.pathname)) {
      request.resume();
      return send(200, 'application/json', JSON.stringify({ changed: true, message: '预览已接收。' }));
    }
    if (request.method !== 'GET') return send(405, 'text/plain', 'Method not allowed');
    if (url.pathname === '/') {
      const links = Object.entries(states).map(([value, label]) => `<a href="/?state=${value}"${state === value ? ' aria-current="page"' : ''}>${label}</a>`).join('');
      const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
      return send(200, 'text/html; charset=utf-8', html
        .replace('<script defer src="/auth.js"></script>', `<link rel="stylesheet" href="/preview.css"><script defer src="/preview.js?state=${state}"></script>`)
        .replace('<body>', `<body><details class="preview-switch"><summary>固定数据预览 · ${states[state]}</summary><nav aria-label="切换预览状态">${links}</nav></details>`));
    }
    if (url.pathname === '/preview.js') return send(200, 'text/javascript', bootstrap(state));
    if (url.pathname === '/preview.css') return send(200, 'text/css', await readFile(new URL('./preview-detail.css', import.meta.url)));
    if (url.pathname === '/api/state') return send(200, 'application/json', JSON.stringify(fixture(state, url.searchParams.get('released') === '1')));
    const asset = assets.get(url.pathname);
    if (asset) return send(200, asset[1], await readFile(new URL(asset[0], import.meta.url)));
    const evidence = `/api/product-evidence/${id}/${current}/`;
    if (url.pathname === evidence + encodeURIComponent(files[0].name)) return send(200, 'image/png', await readFile(new URL('./preview-checkout.png', import.meta.url)));
    if (url.pathname === evidence + encodeURIComponent(files[1].name)) return send(200, 'video/mp4', await readFile(new URL('./preview-checkout.mp4', import.meta.url)));
    if (url.pathname === evidence + encodeURIComponent(files[2].name)) return send(200, 'text/plain; charset=utf-8', '选择配送地址后，结算页会显示预计送达时间。\n展开优惠明细，核对会员折扣和优惠券分别列出。');
    if (['/trial/001', '/trial/002'].includes(url.pathname)) return send(200, 'text/plain; charset=utf-8', `固定数据预览 · ${url.pathname.slice(7)}`);
    return send(404, 'text/plain', 'Fixture not found');
  } catch {
    return send(500, 'text/plain', 'Fixture failed');
  }
});
const port = Number(process.argv[2] ?? 0);
server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
