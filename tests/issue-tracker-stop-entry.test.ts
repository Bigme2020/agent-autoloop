// Failure mode: the local stop entry leaks controller credentials to its verifier or cannot stop an authenticated run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { hubClient } from "../protocol/client.ts";
import { setup } from "./helpers.ts";

const root = setup("issue-stop-entry");
const launch = promisify(execFile);
const entry = fileURLToPath(new URL("../examples/recipes/issue-tracker/stop-run.ts", import.meta.url));

test("the local stop command requires verifier isolation and sends one notice", async (t) => {
  const rules = {
    sources: { "issue-tracker": { name: "Tracker" } },
    agents: { receiver: { name: "Receiver", worker: "receiver", use: "command", command: ["true"] } },
    rules: [
      {
        name: "issue-tracker-receive",
        when: { source: "issue-tracker", types: ["issue.ready"] },
        to: "receiver",
        cwd: root,
      },
    ],
  };
  const rulesPath = join(root, "stop-rules.json");
  writeFileSync(rulesPath, JSON.stringify(rules));
  process.env.AGENT_AUTOLOOP_RULES = rulesPath;
  const runtime = await import("../host/runtime.ts");
  const { serve } = await import("../host/http.ts");
  const sourceKey = runtime.addKey("source", "issue-tracker");
  const workerKey = runtime.addKey("worker", "receiver");
  const keyPath = join(root, "owner-key");
  writeFileSync(keyPath, runtime.addKey("owner", "owner"), { mode: 0o600 });
  const server = serve(0);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const hubUrl = `http://127.0.0.1:${address.port}`;
  const verifierHome = join(root, "verifier-home");
  const stateDirectory = join(root, "workspace-state");
  mkdirSync(verifierHome);
  mkdirSync(stateDirectory);
  const detail = join(verifierHome, "detail.json");
  const sourceKeyPath = join(root, "source-key");
  writeFileSync(sourceKeyPath, sourceKey, { mode: 0o600 });
  const verifier = join(verifierHome, "verify");
  const fakePi = join(verifierHome, "fake-pi.mjs");
  const noticeLog = join(root, "notice-log");
  const notify = join(root, "notify");
  const profile = `(version 1) (allow default) (deny file-read-data ${[keyPath, sourceKeyPath].map((path) => `(literal ${JSON.stringify(realpathSync(path))})`).join(" ")})`;
  const writeLauncher = (isolated: boolean) =>
    writeFileSync(
      verifier,
      `#!${process.execPath}\nconst assert = require('node:assert/strict');\nassert.deepEqual(Object.keys(process.env).filter(key => key !== '__CF_USER_TEXT_ENCODING').sort(), ['HOME', 'PATH']);\nassert.equal(process.cwd(), process.env.HOME);\nconst [node, ...args] = process.argv.slice(2);\nassert.match(args[1], /^A-1[34]$/);\nconst child = require('node:child_process').spawnSync(${isolated ? '"/usr/bin/sandbox-exec"' : "node"}, ${isolated ? `["-p", ${JSON.stringify(profile)}, node, ...args]` : "args"}, {stdio: 'inherit'});\nprocess.exit(child.status ?? 1);\n`,
      { mode: 0o700 },
    );
  writeLauncher(false);
  writeFileSync(
    fakePi,
    `#!${process.execPath}\nimport assert from 'node:assert/strict';\nimport {readFileSync} from 'node:fs';\nimport {pathToFileURL} from 'node:url';\nassert.deepEqual(Object.keys(process.env).filter(key => key !== '__CF_USER_TEXT_ENCODING').sort(), ['HOME', 'ISSUE_TRACKER_STOP_DETAIL_ID', 'ISSUE_TRACKER_STOP_DETAIL_OUTPUT', 'PATH', 'TMPDIR']);\nassert.ok(process.argv.includes('--no-tools'));\nassert.equal(readFileSync('tracker-read-key', 'utf8'), 'fixture-only');\nfor (const path of ${JSON.stringify([keyPath, sourceKeyPath])}) assert.throws(() => readFileSync(path), {code: /^(EACCES|EPERM)$/});\nconst entry = process.argv[process.argv.lastIndexOf('-e') + 1];\nconst {default: extension} = await import(pathToFileURL(entry));\nlet run;\nextension({on(name, fn) { assert.equal(name, 'session_start'); run = fn; }, events: {emit(name, request) {\n  assert.equal(name, 'pi-mcp-adapter:runtime-tool-call:v1');\n  assert.equal(request.server, 'tt-mcp');\n  assert.equal(request.tool, 'issue_tracker_detail');\n  assert.deepEqual(request.args, {data: {target: {id: process.env.ISSUE_TRACKER_STOP_DETAIL_ID}}});\n  request.result = Promise.resolve({ok: true, result: {details: {mcpResult: {structuredContent: {data: JSON.parse(readFileSync('detail.json', 'utf8'))}}}}});\n}}});\nawait run(null, {shutdown() {}});\n`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(verifierHome, "stop-detail.json"),
    JSON.stringify({ pi: fakePi, adapter: fakePi, mcpConfig: fakePi }),
  );
  writeFileSync(join(verifierHome, "tracker-read-key"), "fixture-only");
  writeFileSync(
    notify,
    `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(noticeLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`,
    { mode: 0o700 },
  );
  const cmuxLog = join(root, "cmux-log");
  const cmux = join(root, "cmux");
  writeFileSync(
    cmux,
    `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(cmuxLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nif (process.argv.includes('workspace-2')) process.exit(1);\n`,
    { mode: 0o700 },
  );
  const alignmentPath = join(stateDirectory, `${createHash("sha256").update("A-13").digest("hex")}.alignment.json`);
  const alignment = JSON.stringify({ entry: { window: "window-1", workspace: "workspace-1", surface: "surface-1" } });
  writeFileSync(alignmentPath, alignment);
  const config = join(root, "stop-config.json");
  writeFileSync(
    config,
    JSON.stringify({
      hubUrl,
      ownerKeyFile: keyPath,
      collectorKeyFile: sourceKeyPath,
      stateDirectory,
      verifier,
      verifierHome,
      categoryId: "pilot",
      memberId: "me",
      notify,
      cmux,
    }),
  );
  const env = {
    ...process.env,
    ISSUE_TRACKER_SOURCE_KEY_FILE: "/fixture/source-key",
    AGENT_AUTOLOOP_KEY: "fixture-owner-key",
  };
  const poll = async () =>
    JSON.parse((await launch(process.execPath, [entry, config], { env, timeout: 8_000 })).stdout);
  await hubClient(hubUrl, sourceKey).event({
    id: "local-stop",
    type: "issue.ready",
    subject: "A-13",
    detail: JSON.stringify({ id: "A-13", excluded: [], unassigned: [] }),
  });
  const worker = hubClient(hubUrl, workerKey);
  const { job } = await worker.work({ claim: "working", wait: 0, running: [], capacity: true });
  assert.ok(job);
  const isolateFixture = process.platform === "darwin";
  if (isolateFixture) writeLauncher(true);
  assert.deepEqual(await poll(), { stopped: [], paused: ["A-13"] });
  assert.equal(existsSync(noticeLog), false);
  assert.deepEqual(runtime.cancels("receiver"), []);
  writeFileSync(
    detail,
    JSON.stringify({
      id: "A-13",
      rootId: "A-13",
      parentId: null,
      title: "Test",
      type: "ITEM",
      categoryId: "pilot",
      ownerId: "me",
      collaborators: [],
      status: "COMPLETED",
      deletedAt: null,
      titleDocumentUrl: null,
      description: "test",
    }),
  );
  writeLauncher(false);
  assert.deepEqual(await poll(), { stopped: [], paused: ["A-13"] });
  assert.deepEqual(runtime.cancels("receiver"), []);
  assert.equal(existsSync(noticeLog), false);
  if (!isolateFixture) return;
  writeLauncher(true);
  const validDetail = readFileSync(detail, "utf8");
  writeFileSync(detail, validDetail.replace('"deletedAt":null', '"deletedAt":1e999'));
  assert.deepEqual(await poll(), { stopped: [], paused: ["A-13"] });
  assert.deepEqual(runtime.cancels("receiver"), []);
  writeFileSync(detail, validDetail);
  assert.deepEqual(await poll(), { stopped: ["A-13"], paused: [] });
  assert.deepEqual(runtime.cancels("receiver"), [job.run]);
  await worker.result(job.run, job.token, { outcome: "cancelled" });
  assert.deepEqual(await poll(), { stopped: [], paused: [] });
  assert.equal(readFileSync(noticeLog, "utf8").trim().split("\n").length, 1);
  assert.equal(readFileSync(alignmentPath, "utf8"), alignment);
  assert.deepEqual(JSON.parse(readFileSync(cmuxLog, "utf8").trim()), [
    "rename-workspace",
    "--window",
    "window-1",
    "--workspace",
    "workspace-1",
    "A-13 · Test · 已停止",
  ]);

  const nextId = "A-14";
  writeFileSync(detail, validDetail.replaceAll("A-13", nextId));
  const nextAlignment = join(stateDirectory, `${createHash("sha256").update(nextId).digest("hex")}.alignment.json`);
  writeFileSync(nextAlignment, alignment.replace("workspace-1", "workspace-2"));
  await hubClient(hubUrl, sourceKey).event({
    id: "local-stop-stale-cmux",
    type: "issue.ready",
    subject: nextId,
    detail: JSON.stringify({ id: nextId, excluded: [], unassigned: [] }),
  });
  const { job: nextJob } = await worker.work({ claim: "working-next", wait: 0, running: [], capacity: true });
  assert.ok(nextJob);
  assert.deepEqual(await poll(), { stopped: [nextId], paused: [] });
  assert.deepEqual(runtime.cancels("receiver"), [nextJob.run]);
  await worker.result(nextJob.run, nextJob.token, { outcome: "cancelled" });
  assert.deepEqual(await poll(), { stopped: [], paused: [] });
  assert.equal(readFileSync(noticeLog, "utf8").trim().split("\n").length, 2);
});
