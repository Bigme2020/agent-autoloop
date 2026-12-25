// Failure modes: stale or unauthenticated controls reach a different Pi, retries duplicate input,
// a disconnected terminal looks busy, or continuing a pause answers a business decision.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { terminalControl } from "../examples/recipes/issue-tracker/terminal-control.ts";
import { hubClient } from "../protocol/client.ts";
import { setup } from "./helpers.ts";

const home = setup("terminal-control");
const save = (file: string, data: unknown) =>
  writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data), { mode: 0o600 });
function fixture(run = 1, stage: "alignment" | "development" = "alignment") {
  const stateDirectory = mkdtempSync(join(home, "state-"));
  const round = createHash("sha256").update(`issue-receiver-run:${run}`).digest("hex");
  const identity = { itemId: "issue", stage, session: "session", round };
  const launch = `${round}.${stage}-launch.json`;
  const path = join(stateDirectory, launch);
  const controls = `${path}.controls`;
  const target = { launch, identity };
  save(path, { identity, cwd: stateDirectory, ownerHandoff: true, surface: { window: "w", workspace: "ws", id: "s" } });
  mkdirSync(controls, { mode: 0o700 });
  save(`${path}.native`, String(process.pid));
  const history = (kind: string) =>
    appendFileSync(`${path}.history`, JSON.stringify({ ...identity, kind, at: new Date().toISOString() }) + "\n", {
      mode: 0o600,
    });
  const cmux = join(stateDirectory, "cmux");
  writeFileSync(
    cmux,
    `#!/bin/sh
case "$*" in
  *list-windows*) echo '[{"id":"w"}]';;
  *list-workspaces*) echo '{"workspaces":[{"id":"ws"}]}';;
  *list-panes*) echo '{"panes":[{"surface_ids":["s"]}]}';;
esac\n`,
    { mode: 0o700 },
  );
  const config = { stateDirectory, cmux, timeoutMs: 1000 };
  return { config, path, controls, target, history };
}

test("same UUID publishes one private complete message, waits for ack and replays only identical input", async () => {
  const { config, path, controls, target, history } = fixture();
  history("started");
  const request = { ...target, kind: "supplement" as const, id: randomUUID(), text: "/confirm\n中文 $(touch bad)" };
  const base = join(controls, request.id);
  const both = Promise.all([terminalControl(request, config), terminalControl(request, config)]);
  assert.deepEqual(readdirSync(controls), [`${request.id}.json`]);
  assert.deepEqual(JSON.parse(readFileSync(`${base}.json`, "utf8")), {
    kind: "supplement",
    id: request.id,
    text: request.text,
  });
  await assert.rejects(terminalControl({ ...request, text: "different" }, config));
  save(`${base}.ack`, { status: "received" });
  assert.deepEqual(
    (await both).map((x) => x.status),
    ["received", "received"],
  );
  const pause = { ...target, kind: "pause" as const, id: "018f72de-b0da-7ee5-a825-44d85cd22512" };
  assert.equal((await terminalControl(pause, { ...config, timeoutMs: 10 })).status, "pending");
  assert.deepEqual(JSON.parse(readFileSync(join(controls, `${pause.id}.json`), "utf8")), {
    kind: "pause",
    id: pause.id,
  });
  save(join(controls, `${pause.id}.ack`), { status: "rejected" });
  assert.equal((await terminalControl(pause, config)).status, "rejected");
  save(`${path}.result`, { status: 0, transcript: JSON.stringify({ kind: "paused" }) });
  assert.equal((await terminalControl(request, config)).status, "received");
  await assert.rejects(terminalControl({ ...pause, id: randomUUID() }, config));
});

test("completed native session accepts discussion until it closes and never accepts another pause", async () => {
  const { config, path, controls, target } = fixture();
  save(`${path}.result`, { status: 0, transcript: JSON.stringify({ kind: "completed", text: "ok" }) });
  await assert.rejects(terminalControl({ ...target, kind: "pause", id: randomUUID() }, config));
  const request = { ...target, kind: "supplement" as const, text: "为什么？", id: randomUUID() };
  const sent = terminalControl(request, config);
  save(join(controls, `${request.id}.ack`), { status: "received" });
  assert.equal((await sent).status, "received");
  save(`${path}.closed`, "");
  await assert.rejects(terminalControl({ ...request, id: randomUUID() }, config));
});

test("reject wrong identity, path escapes, exposed files, symlinked controls and superseded rounds", async () => {
  const { config, path, target, controls, history } = fixture();
  history("started");
  const input = { ...target, kind: "pause" as const, id: randomUUID() };
  for (const change of [
    { itemId: "other" },
    { stage: "development" as const },
    { session: "other" },
    { round: "f".repeat(64) },
  ])
    await assert.rejects(terminalControl({ ...input, identity: { ...target.identity, ...change } }, config));
  await assert.rejects(terminalControl({ ...input, launch: `../${target.launch}` }, config));
  await assert.rejects(terminalControl({ ...input, id: "../escape" }, config));
  chmodSync(path, 0o644);
  await assert.rejects(terminalControl(input, config));
  chmodSync(path, 0o600);
  renameSync(controls, `${controls}.other`);
  symlinkSync(`${controls}.other`, controls);
  await assert.rejects(terminalControl(input, config));
  unlinkSync(controls);
  renameSync(`${controls}.other`, controls);
  symlinkSync("missing-next-round", `${path}.next`);
  await assert.rejects(terminalControl(input, config));
  assert.equal((await terminalControl({ ...target, kind: "status" }, config)).status, "superseded");
  assert.deepEqual(readdirSync(controls), []);
});

test("status requires a started Pi, a reachable surface and no result, and preserves a settled round", async () => {
  const { config, path, target, history } = fixture();
  const status = async () => (await terminalControl({ ...target, kind: "status" }, config)).status;
  save(`${path}.started`, "");
  assert.equal(await status(), "starting");
  history("started");
  assert.equal(await status(), "running");
  const disconnected = { ...config, cmux: join(home, "missing") };
  assert.equal((await terminalControl({ ...target, kind: "status" }, disconnected)).status, "pending-verification");
  history("interrupted");
  assert.equal(await status(), "interrupted");
  history("resumed");
  assert.equal(await status(), "running");
  save(`${path}.result`, { status: 0, transcript: JSON.stringify({ kind: "completed", text: "private" }) });
  assert.equal(await status(), "completed");
  history("waiting-confirmation");
  save(`${path}.closed`, "");
  assert.equal((await terminalControl({ ...target, kind: "status" }, disconnected)).status, "waiting-confirmation");
  const configFile = join(home, "config.json");
  save(configFile, config);
  const cli = spawnSync(process.execPath, ["examples/recipes/issue-tracker/terminal-control.ts", configFile], {
    encoding: "utf8",
    input: JSON.stringify({ ...target, kind: "status", stateDirectory: "/" }),
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).status, "waiting-confirmation");
  assert.ok(!cli.stdout.includes("private"));
});

test("hangup needs proof of disappearance, cancellation needs verified exit", async () => {
  const { config, path, target, history } = fixture();
  const status = async () => (await terminalControl({ ...target, kind: "status" }, config)).status;
  history("started");
  save(`${path}.result`, { status: null, transcript: "", hungUp: true });
  save(`${path}.closed`, "");
  assert.equal(await status(), "pending-verification");
  save(config.cmux, readFileSync(config.cmux, "utf8").replace('["s"]', '["other"]'));
  assert.equal(await status(), "interrupted");
  rmSync(`${path}.closed`);
  history("cancelled");
  save(`${path}.result`, { status: null, transcript: "", hungUp: false });
  assert.equal(await status(), "pending-verification");
  save(`${path}.closed`, "");
  assert.equal(await status(), "stopped");
});

test("real hub checks exact run and claim on stop, and resumes once via the matching open pause card", async (t) => {
  const runtime = await import("../host/runtime.ts");
  const { serve } = await import("../host/http.ts");
  const server = serve(0);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const hubUrl = `http://127.0.0.1:${address.port}`;
  const ownerKeyFile = join(home, "owner.key");
  const key = runtime.addKey("owner", "workbench");
  const hub = hubClient(hubUrl, key);
  function start(id: string) {
    runtime.ingest("app", { id, type: "feedback.new", subject: id });
    const job = runtime.claimNext("w1", id);
    assert.ok(job);
    const { config, target, path, history } = fixture(job.run, "development");
    const turns = join(config.stateDirectory, "turns");
    mkdirSync(turns, { mode: 0o700 });
    save(join(turns, `${job.run}.json`), { key: target.identity.round });
    history("started");
    return { job, config: { ...config, hubUrl, ownerKeyFile }, target: { ...target, run: job.run }, path, history };
  }
  const first = start("one");
  const condition = (await hub.state()).runs[0].cancelCondition;
  const stop = { ...first.target, kind: "stop" as const, condition };
  save(ownerKeyFile, "wrong");
  await assert.rejects(terminalControl(stop, first.config));
  save(ownerKeyFile, key);
  await assert.rejects(terminalControl({ ...stop, run: stop.run + 1 }, first.config));
  const firstTurn = join(first.config.stateDirectory, "turns", `${stop.run}.json`);
  save(firstTurn, { key: "d".repeat(64) });
  await assert.rejects(terminalControl(stop, first.config));
  save(firstTurn, { key: first.target.identity.round });
  await assert.rejects(
    terminalControl({ ...stop, condition: { ...condition, issued: condition.issued + 1 } }, first.config),
  );
  assert.equal((await hub.state()).runs[0].stopping, false);
  assert.equal((await terminalControl(stop, first.config)).status, "stopping");
  assert.equal((await hub.state()).runs[0].stopping, true);
  runtime.finish(first.job.run, first.job.token, { outcome: "cancelled" });
  const next = start("two");
  const ask = {
    title: "开发已暂停",
    text: "暂停",
    options: ["继续开发", "保持暂停"],
    about: `issue-tracker-dispatch:${"a".repeat(64)}\nissue-continuation:${"b".repeat(64)}`,
  };
  next.history("paused");
  save(`${next.path}.result`, { status: 0, transcript: JSON.stringify({ kind: "paused" }) });
  save(`${next.path}.owner-card`, { run: next.job.run, about: ask.about });
  const continuations = join(next.config.stateDirectory, "continuations");
  mkdirSync(continuations, { mode: 0o700 });
  const reference = ask.about.split("\n")[0];
  const token = "b".repeat(64);
  const pause = {
    reference,
    pauseOrigin: next.target.identity,
    pauseCwd: next.config.stateDirectory,
    pauseReason: "paused",
  };
  save(join(continuations, `${token}.json`), pause);
  const active = join(continuations, `${createHash("sha256").update(`${reference}:development`).digest("hex")}.open`);
  save(active, token);
  runtime.finish(next.job.run, next.job.token, {
    outcome: "done",
    summary: "暂停",
    ask: [ask, { ...ask, title: "验收截图", options: ["通过", "修改"] }],
  });
  const cards = (await hub.state()).cards;
  const card = cards.find((row: { title: string }) => row.title === ask.title);
  const resume = {
    ...next.target,
    kind: "resume" as const,
    card: card.id,
    version: card.version,
    text: "先看预览\n!echo original",
  };
  await assert.rejects(terminalControl({ ...resume, version: card.version + 1 }, next.config));
  await assert.rejects(
    terminalControl(
      { ...resume, card: cards.find((row: { title: string }) => row.title === "验收截图").id },
      next.config,
    ),
  );
  save(active, "c".repeat(64));
  await assert.rejects(terminalControl(resume, next.config));
  save(active, token);
  assert.equal((await terminalControl(resume, next.config)).status, "resumed");
  await assert.rejects(terminalControl(resume, next.config));
  const continued = runtime.claimNext("w1", "continue");
  assert.deepEqual(
    continued?.context.answers.map((answer) => [answer.card, answer.choice]),
    [[card.id, 0]],
  );
  assert.equal(continued?.context.answers[0]?.text, resume.text);
  assert.equal(continued?.context.events.length, 1);
  assert.equal(continued?.context.events[0].type, "card.answered");
  assert.ok(continued);

  await t.test("failed resume binds the original launch to the replacement card's run and round", async () => {
    const run = continued.run;
    const pauseRound = createHash("sha256").update(`issue-receiver-run:${run}`).digest("hex");
    const replacement = "c".repeat(64);
    const about = `${reference}\nissue-continuation:${replacement}`;
    const route = join(continuations, `${replacement}.json`);
    const turn = join(next.config.stateDirectory, "turns", `${run}.json`);
    save(`${next.path}.owner-card`, { run, about });
    save(active, replacement);
    runtime.finish(run, continued.token, { outcome: "done", summary: "恢复受阻", ask: [{ ...ask, about }] });
    const latest = (await hub.state()).cards.find((row: { title: string }) => row.title === ask.title);
    assert.notEqual(latest.id, card.id);
    const retry = { ...resume, run, card: latest.id, version: latest.version };
    save(turn, { key: pauseRound });
    save(route, { ...pause, pauseRound });
    await assert.rejects(terminalControl(retry, next.config));
    save(route, { ...pause, pauseRound, pauseRun: next.job.run });
    await assert.rejects(terminalControl(retry, next.config));
    save(route, { ...pause, pauseRound, pauseRun: run });
    save(turn, { key: next.target.identity.round });
    await assert.rejects(terminalControl(retry, next.config));
    save(turn, { key: pauseRound });
    assert.equal((await terminalControl(retry, next.config)).status, "resumed");
    await assert.rejects(terminalControl(retry, next.config));
    assert.deepEqual(
      runtime.claimNext("w1", "retry")?.context.answers.map((answer) => answer.card),
      [latest.id],
    );
  });
});
