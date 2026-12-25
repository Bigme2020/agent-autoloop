import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual, randomBytes, createHmac, createHash, createDecipheriv } from 'node:crypto';
import { validateFeedback } from './feedback.mjs';

const port = Number(process.env.FEEDBACK_RELAY_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid relay port');
const token = readFileSync(process.env.FEEDBACK_RELAY_TOKEN_FILE, 'utf8').trim();
if (token.length < 32) throw new Error('Invalid relay token');
const sourceKey = readFileSync(process.env.ISSUE_TRACKER_SOURCE_KEY_FILE, 'utf8').trim();
if (!sourceKey || token === sourceKey) throw new Error('Invalid source key');
const hub = new URL(process.env.FEEDBACK_HUB_URL);
const testLocalHttp = process.argv.slice(2).length === 1 && process.argv[2] === '--test-local-http';
if (process.argv.length > 2 && !testLocalHttp) throw new Error('Invalid arguments');
if (hub.username || hub.password || (hub.protocol !== 'https:' && !(testLocalHttp && hub.protocol === 'http:' && hub.hostname === '127.0.0.1'))) throw new Error('Invalid hub URL');
if (hub.protocol === 'https:' && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('TLS certificate verification must be enabled');
const challenges = new Map();
const seenClients = new Map();
const mac = value => createHmac('sha256', token).update(value).digest('hex');
const matches = (value, expected) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && timingSafeEqual(Buffer.from(value, 'hex'), Buffer.from(expected, 'hex'));
createServer(async (req, res) => {
  let verifiedNonce;
  const send = (status, body) => {
    const data = JSON.stringify(body);
    const proof = verifiedNonce ? { 'X-Relay-Proof': mac(`response:${verifiedNonce}:${status}:${data}`) } : {};
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...proof }); res.end(data);
  };
  const challenge = /^\/challenge\?nonce=([0-9a-f]{64})$/.exec(req.url);
  if (req.method === 'GET' && challenge) {
    if (!matches(req.headers['x-relay-proof'], mac(`client:${challenge[1]}`))) return send(403, { message: '未授权' });
    const now = Date.now();
    for (const [key, expiry] of challenges) if (expiry < now) challenges.delete(key);
    for (const [key, expiry] of seenClients) if (expiry < now) seenClients.delete(key);
    if (seenClients.has(challenge[1])) return send(403, { message: '未授权' });
    if (seenClients.size >= 1024) return send(503, { message: '请稍后重试' });
    seenClients.set(challenge[1], now + 10000);
    const nonce = randomBytes(32).toString('hex'); challenges.set(nonce, now + 10000);
    return send(200, { nonce, proof: mac(`server:${challenge[1]}:${nonce}`) });
  }
  if (req.method !== 'POST' || req.url !== '/feedback') return send(403, { message: '未授权' });
  try {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 65536) return send(413, { message: '内容过长' }); chunks.push(chunk); }
    const data = Buffer.concat(chunks).toString('utf8');
    const nonce = req.headers['x-relay-nonce']; const expiry = challenges.get(nonce); challenges.delete(nonce);
    if (!expiry || expiry < Date.now() || !matches(req.headers['x-relay-proof'], mac(`request:${nonce}:${data}`))) return send(403, { message: '未授权' });
    verifiedNonce = nonce;
    const encrypted = JSON.parse(data);
    if (!/^[0-9a-f]{24}$/.test(encrypted.iv) || !/^[0-9a-f]{32}$/.test(encrypted.tag) || !/^(?:[0-9a-f]{2})+$/.test(encrypted.ciphertext)) return send(400, { message: '格式不正确' });
    const decipher = createDecipheriv('aes-256-gcm', createHash('sha256').update(token).digest(), Buffer.from(encrypted.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(encrypted.tag, 'hex'));
    const input = JSON.parse(Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext, 'hex')), decipher.final()]).toString('utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) return send(400, { message: '格式不正确' });
    const invalid = validateFeedback(input); if (invalid) return send(invalid.status, invalid);
    const { id, itemId } = input;
    const result = await fetch(new URL('/v1/events', hub), { method: 'POST', headers: { Authorization: `Bearer ${sourceKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id, type: 'issue.feedback', subject: itemId, summary: '本人提交了工单反馈', detail: JSON.stringify(input) }), redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!result.ok) return send(502, { message: '中台未接受反馈，请检查配置后重试。' });
    const receipt = await result.json();
    if (!Array.isArray(receipt.routed) || !receipt.routed.includes('issue-tracker-receive')) return send(422, { code: 'unrouted', message: '反馈已登记，但没有匹配接收规则。请检查规则后重试。' });
    send(200, { message: '反馈已接收，等待处理。' });
  } catch { send(503, { message: '暂时无法确认反馈结果，请保留内容并重试。' }); }
}).listen(port, '127.0.0.1', () => console.log(`Feedback relay listening on 127.0.0.1:${port}`));
