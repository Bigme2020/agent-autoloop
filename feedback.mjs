import { readFile } from 'node:fs/promises';
import { randomBytes, createHmac, timingSafeEqual, createHash, createCipheriv } from 'node:crypto';

export function validateFeedback(input) {
  const { id, itemId, commit, kind, text } = input;
  if (Object.keys(input).length !== 5 || typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      typeof itemId !== 'string' || !itemId || typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit) ||
      !['discuss', 'revise'].includes(kind) || typeof text !== 'string' || !text.trim() || [...text].length > 10000 || [...JSON.stringify(input)].length > 4000)
    return { status: 400, message: '请填写有效的反馈内容。' };
}

export async function submitFeedback(input, orders, relayUrl, tokenFile) {
  const invalid = validateFeedback(input); if (invalid) return invalid;
  const order = orders.find(order => order.id === input.itemId);
  if (!order || order.commit !== input.commit || order.status === '已停止' || order.status === '本轮已停止')
    return { status: 409, message: '工单或提交已变化，或工作项已停止，请刷新后核对。' };
  try {
    const url = new URL(relayUrl);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid relay URL');
    const token = (await readFile(tokenFile, 'utf8')).trim();
    if (token.length < 32) throw new Error('Invalid relay token');
    const clientNonce = randomBytes(32).toString('hex');
    const mac = value => createHmac('sha256', token).update(value).digest('hex');
    const challenge = await fetch(new URL(`/challenge?nonce=${clientNonce}`, url), { headers: { 'X-Relay-Proof': mac(`client:${clientNonce}`) }, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!challenge.ok) throw new Error('Relay unavailable');
    const { nonce, proof } = await challenge.json();
    const expected = mac(`server:${clientNonce}:${nonce}`);
    if (typeof nonce !== 'string' || !/^[0-9a-f]{64}$/.test(nonce) || typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof) || !timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(expected, 'hex'))) throw new Error('Untrusted relay');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(token).digest(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(input), 'utf8'), cipher.final()]);
    const body = JSON.stringify({ iv: iv.toString('hex'), ciphertext: encrypted.toString('hex'), tag: cipher.getAuthTag().toString('hex') });
    const result = await fetch(new URL('/feedback', url), { method: 'POST', headers: { 'X-Relay-Nonce': nonce, 'X-Relay-Proof': mac(`request:${nonce}:${body}`), 'Content-Type': 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(6000) });
    const responseBody = await result.text();
    const responseProof = result.headers.get('x-relay-proof');
    const responseExpected = mac(`response:${nonce}:${result.status}:${responseBody}`);
    if (typeof responseProof !== 'string' || !/^[0-9a-f]{64}$/.test(responseProof) || !timingSafeEqual(Buffer.from(responseProof, 'hex'), Buffer.from(responseExpected, 'hex'))) throw new Error('Untrusted relay response');
    return { ...JSON.parse(responseBody), status: result.status };
  } catch {
    return { status: 503, message: '暂时无法确认反馈结果，请保留内容并重试。' };
  }
}
