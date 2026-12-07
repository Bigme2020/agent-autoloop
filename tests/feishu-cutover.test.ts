// Failure modes: reloading the mention rule changes claimed work, reuses a DSH session in Pi, or loses history and deduplication on rollback.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setup } from "./helpers.ts";
import { hubClient } from "../protocol/client.ts";

const home = setup("feishu-cutover");
const file = join(home, "rules.json");
process.env.AGENT_AUTOLOOP_RULES = file;
const rules = {
  sources: { "feishu-mentions": { name: "飞书提及" } },
  agents: {
    dsh: { name: "DSH", worker: "dsh-worker", use: "command", command: ["dsh", "{prompt}"] },
    pi: { name: "Pi", worker: "pi-worker", use: "feishu-pi", access: "read" },
  },
  channels: { feishu: { name: "飞书", answerers: ["ou_owner"] } },
  rules: [
    {
      name: "处理飞书提及",
      when: { source: "feishu-mentions", types: ["mention.received"] },
      to: "dsh",
      cwd: home,
      prompt: "处理资料",
      parallel: 4,
    },
    {
      name: "验证 DSH 工作区连接",
      when: { source: "feishu-mentions", types: ["workspace.check"] },
      to: "dsh",
      cwd: home,
      prompt: "验证连接",
    },
  ],
};
writeFileSync(file, JSON.stringify(rules));
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset;
after(() => {
  Date.now = realNow;
});
const runtime = await import("../host/runtime.ts");
const { serve } = await import("../host/http.ts");
const sourceKey = runtime.addKey("source", "feishu-mentions");
const dshKey = runtime.addKey("worker", "dsh-worker");
const piKey = runtime.addKey("worker", "pi-worker");
const ownerKey = runtime.addKey("owner", "owner");
const channelKey = runtime.addKey("channel", "feishu");
const server = serve(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const address = server.address();
assert.ok(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}`;
const source = hubClient(url, sourceKey);
const dsh = hubClient(url, dshKey);
const pi = hubClient(url, piKey);
const owner = hubClient(url, ownerKey);
const channel = hubClient(url, channelKey);
const work = (client: typeof dsh, claim: string) => client.work({ claim, wait: 0, running: [], capacity: true });
const event = (id: string, subject = id, type = "mention.received") =>
  source.event({ id, subject, type, summary: "合成资料" });
const reload = () => {
  writeFileSync(file, JSON.stringify(rules));
  assert.equal(runtime.reloadRules().problem, undefined);
};

test("same hub cuts over and rolls back while preserving claimed work, history and deduplication", async () => {
  await event("om_old");
  const old = (await work(dsh, "old")).job;
  assert.equal(old.agent.id, "dsh");
  await dsh.started(old.run, old.token, { session: "dsh-session" });
  await dsh.result(old.run, old.token, { outcome: "done", summary: "DSH 已完成", session: "dsh-session" });
  await event("om_retry");
  const failed = (await work(dsh, "failed")).job;
  await dsh.result(failed.run, failed.token, { outcome: "failed", error: "临时故障", session: "dsh-retry-session" });
  await event("om_held");
  const held = (await work(dsh, "held")).job;
  await event("om_queued");
  rules.rules[0].to = "pi";
  rules.rules.pop();
  reload();
  const again = (await work(dsh, "held")).job;
  assert.equal(again.run, held.run);
  assert.equal(again.agent.id, "dsh");
  await dsh.result(again.run, again.token, { outcome: "done", summary: "原领取完成" });
  assert.equal((await event("om_old")).duplicate, true);
  assert.deepEqual((await event("om_no_match", "om_no_match", "workspace.check")).routed, []);
  const queued = (await work(pi, "queued")).job;
  assert.equal(queued.agent.id, "pi");
  assert.equal(queued.context.events[0].subject, "om_queued");
  assert.equal(queued.session, null);
  await pi.result(queued.run, queued.token, {
    outcome: "done",
    summary: "Pi 已完成",
    notice: [{ title: "进展", text: "已处理" }],
    ask: [{ title: "请确认", text: "继续吗", options: ["继续", "停止"] }],
  });
  const cards = [(await channel.nextCard(0)).card, (await channel.nextCard(0)).card];
  assert.deepEqual(new Set(cards.map((c: { kind: string }) => c.kind)), new Set(["notice", "ask"]));
  for (const card of cards) await channel.delivered(card.id, card.version, `om_card_${card.id}`);
  const ask = cards.find((c: { kind: string }) => c.kind === "ask");
  await assert.rejects(channel.answer(ask.id, { choice: 0, by: "ou_other", ref: `om_card_${ask.id}` }));
  await assert.rejects(channel.answer(ask.id, { choice: 0, by: "ou_owner", ref: "om_wrong" }));
  await channel.answer(ask.id, { choice: 0, by: "ou_owner", ref: `om_card_${ask.id}` });
  const continuation = (await work(pi, "answer")).job;
  assert.equal(continuation.context.answers[0].card, ask.id);
  await pi.result(continuation.run, continuation.token, { outcome: "done", summary: "已续办" });
  offset += 6 * 60_000;
  runtime.tick();
  const retry = (await work(pi, "retry")).job;
  assert.equal(retry.run, failed.run);
  assert.equal(retry.agent.id, "pi");
  assert.equal(retry.session, null);
  await pi.result(retry.run, retry.token, { outcome: "done", summary: "重试完成" });
  assert.ok((await owner.state()).runs.some((row: { summary?: string }) => row.summary === "DSH 已完成"));
  assert.ok(JSON.stringify(await owner.why(old.run)).includes("dsh-session"));
  rules.rules[0].to = "dsh";
  reload();
  await event("om_after");
  const rollback = (await work(dsh, "rollback")).job;
  assert.equal(rollback.agent.id, "dsh");
  await dsh.result(rollback.run, rollback.token, { outcome: "done", summary: "回退完成" });
  assert.equal((await event("om_old")).duplicate, true);
});
