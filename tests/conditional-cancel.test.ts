// Failure modes: a stale owner cancellation stops a later claim or a changed event set; a missing run is not treated as stale; a rejected condition writes facts; manual cancellation stops working.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { setup } from "./helpers.ts";

setup("conditional-cancel");
const { serve } = await import("../host/http.ts");
const hub = await import("../host/runtime.ts");
const source = hub.addKey("source", "app");
const owner = hub.addKey("owner", "owner");
const server = serve(0, "127.0.0.1", { commit: "test" });
let base = "";
before(async () => {
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
async function request(path: string, key: string, body?: unknown) {
  const response = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("conditional owner cancellation compares claim and complete event membership atomically", async () => {
  const start = Date.now() + 1000;
  const at = (minutes: number) => start + minutes * 60_000;
  await request("/v1/events", source, { id: "first", type: "feedback.new", subject: "#1" });
  const first = hub.claimNext("w1", "first-claim", at(0))!;
  const state = async () =>
    (await request("/v1/state", owner)).body.runs.find((run: { id: number }) => run.id === first.run);
  const initial = await state();
  assert.ok(Number.isSafeInteger(initial.cancelCondition.issued));
  assert.equal(initial.cancelCondition.events.length, 1);
  await request("/v1/events", source, { id: "second", type: "feedback.new", subject: "#1" });
  hub.finish(first.run, first.token, { outcome: "failed" }, at(1));
  const second = hub.claimNext("w1", "second-claim", at(7))!;
  assert.equal(second.run, first.run);
  const current = await state();
  assert.notEqual(current.cancelCondition.issued, initial.cancelCondition.issued);
  assert.equal(current.cancelCondition.events.length, 2);
  const facts = () => hub.one<{ n: number }>("SELECT COUNT(*) AS n FROM facts")!.n;
  const beforeCount = facts();
  const missingUrl = `/v1/runs/${Number.MAX_SAFE_INTEGER}/cancel`;
  assert.equal((await request(missingUrl, owner, { condition: initial.cancelCondition })).status, 409);
  assert.equal((await request(missingUrl, owner, {})).status, 404);
  assert.equal(facts(), beforeCount);
  const url = `/v1/runs/${first.run}/cancel`;
  assert.equal((await request(url, owner, { condition: initial.cancelCondition })).status, 409);
  assert.equal(
    (await request(url, owner, { condition: { ...current.cancelCondition, issued: initial.cancelCondition.issued } }))
      .status,
    409,
  );
  assert.equal(
    (await request(url, owner, { condition: { ...current.cancelCondition, events: initial.cancelCondition.events } }))
      .status,
    409,
  );
  assert.equal((await request(url, owner, { condition: { issued: current.cancelCondition.issued } })).status, 400);
  assert.equal((await request(url, source, { condition: current.cancelCondition })).status, 401);
  assert.equal(facts(), beforeCount);
  assert.equal((await state()).stopping, false);
  const attempt = "cf44d970-382e-4ea6-8f63-bdbfd9c91c91";
  assert.equal((await request(url, owner, { condition: current.cancelCondition, attempt: "invalid" })).status, 400);
  assert.equal((await request(url, owner, { condition: current.cancelCondition, attempt })).status, 200);
  assert.equal((await state()).stopping, true);
  hub.finish(second.run, second.token, { outcome: "cancelled" }, at(8));
  const evidence = (await request(`/v1/runs/${first.run}/why`, owner)).body.filter(
    (fact: { type: string }) => fact.type === "cancel",
  );
  assert.equal(evidence.length, 1);
  assert.deepEqual(evidence[0].meta, { run: first.run, attempt, condition: current.cancelCondition });
  await request("/v1/events", source, { id: "third", type: "feedback.new", subject: "#2" });
  const manual = hub.claimNext("w1", "manual-claim", at(9))!;
  assert.equal((await request(`/v1/runs/${manual.run}/cancel`, owner, {})).status, 200);
  assert.ok(hub.cancels("w1").includes(manual.run));
});
