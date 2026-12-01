// Failure modes: the source credential reaches Pi, or a pending event is lost between collection and publication.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("a recovery receipt does not publish pending work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-run-"));
  const pi = join(dir, "pi");
  writeFileSync(
    pi,
    `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ISSUE_TRACKER_RECEIPT_FILE, '待你处理：恢复读取\\n\\n\x60\x60\x60agent-autoloop\\n{"ask":[{"title":"请恢复读取"}]}\\n\x60\x60\x60');`,
    { mode: 0o700 },
  );
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    writeFileSync(join(dir, "source.key"), "fake-source-key", { mode: 0o600 });
    writeFileSync(
      join(dir, "issue-tracker-state.json"),
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: [],
        ancestry: {},
        events: [{ id: "stable", type: "issue.ready", subject: "one", summary: "ready", detail: '{"id":"one"}' }],
      }),
    );
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, "../examples/recipes/issue-tracker/run.ts")], {
        cwd: dir,
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter.ts",
          ISSUE_TRACKER_HUB_URL: `http://127.0.0.1:${address.port}`,
          ISSUE_TRACKER_SOURCE_KEY_FILE: join(dir, "source.key"),
        },
        stdio: "ignore",
      });
      child.on("close", resolve);
    });
    assert.equal(code, 0);
    assert.equal(calls, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("collector subprocess has no source key and publishes unrelated events despite a material question", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-run-"));
  const pi = join(dir, "pi");
  writeFileSync(
    pi,
    `#!${process.execPath}\nif (process.env.ISSUE_TRACKER_SOURCE_KEY_FILE || !process.argv.includes('--mode') || !process.argv.includes('rpc') || process.argv.includes('-p')) process.exit(7); require('node:fs').writeFileSync(process.env.ISSUE_TRACKER_RECEIPT_FILE, '读取完成\\n\\n\\x60\\x60\\x60agent-autoloop\\n{"ask":[{"key":"issue-material"}]}\\n\\x60\\x60\\x60');`,
    { mode: 0o700 },
  );
  chmodSync(pi, 0o700);
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer fake-source-key");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    seen.push(JSON.parse(Buffer.concat(chunks).toString()).id);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ event: 1, duplicate: false, routed: ["pilot"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    writeFileSync(
      join(dir, "issue-tracker-state.json"),
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: [],
        ancestry: { one: [] },
        events: [
          {
            id: "stable",
            type: "issue.ready",
            subject: "one",
            summary: "ready",
            detail: JSON.stringify({ id: "one" }),
          },
        ],
      }),
    );
    writeFileSync(join(dir, "source.key"), "fake-source-key", { mode: 0o600 });
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, "../examples/recipes/issue-tracker/run.ts")], {
        cwd: dir,
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter.ts",
          ISSUE_TRACKER_HUB_URL: `http://127.0.0.1:${address.port}`,
          ISSUE_TRACKER_SOURCE_KEY_FILE: join(dir, "source.key"),
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      child.on("close", (code) => resolve({ code, stderr }));
    });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(seen, ["stable"]);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "issue-tracker-state.json"), "utf8")).events, []);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
