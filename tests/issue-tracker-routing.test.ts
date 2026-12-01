// Failure mode: a routing problem hides an unrelated question that needs the owner.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readMessage } from "../worker/contract.ts";

test("a routing problem preserves the material question and adds its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-route-"));
  const pi = join(dir, "pi");
  const material = {
    key: "issue-material",
    title: "请恢复工作项资料读取",
    text: "请恢复访问。",
    options: ["已恢复", "稍后处理"],
    recommend: 0,
    about: "恢复访问后继续。",
  };
  const receipt = `待你处理：恢复读取\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [material] })}\n\`\`\`\n`;
  writeFileSync(
    pi,
    `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ISSUE_TRACKER_RECEIPT_FILE, ${JSON.stringify(receipt)});`,
    { mode: 0o700 },
  );
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ event: 1, duplicate: false, routed: [] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    writeFileSync(join(dir, "source.key"), "fake", { mode: 0o600 });
    writeFileSync(
      join(dir, "issue-tracker-state.json"),
      JSON.stringify({
        accepted: [],
        ancestry: {},
        events: [{ id: "one", type: "issue.ready", subject: "one", summary: "ready", detail: '{"id":"one"}' }],
      }),
    );
    const run = (context?: string) =>
      new Promise<{ code: number | null; stdout: string }>((resolve) => {
        const child = spawn(process.execPath, [join(import.meta.dirname, "../examples/recipes/issue-tracker/run.ts")], {
          cwd: dir,
          env: {
            ...process.env,
            ISSUE_TRACKER_PI: pi,
            ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
            ISSUE_TRACKER_HUB_URL: `http://127.0.0.1:${address.port}`,
            ISSUE_TRACKER_SOURCE_KEY_FILE: join(dir, "source.key"),
            ...(context ? { AGENT_AUTOLOOP_CONTEXT: context } : {}),
          },
          stdio: ["ignore", "pipe", "ignore"],
        });
        let stdout = "";
        child.stdout.on("data", (data) => {
          stdout += data;
        });
        child.on("close", (code) => resolve({ code, stdout }));
      });
    const result = await run();
    assert.equal(result.code, 0);
    const asks = readMessage(result.stdout).receipt?.ask as { key: string }[];
    assert.deepEqual(
      asks.map((ask) => ask.key),
      ["issue-material", "issue-route"],
    );
    const statePath = join(dir, "issue-tracker-state.json");
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    state.events.push({ id: "two", type: "issue.ready", subject: "two", summary: "ready", detail: '{"id":"two"}' });
    writeFileSync(statePath, JSON.stringify(state));
    const context = join(dir, "context.json");
    writeFileSync(context, JSON.stringify({ answers: [], open: [{ title: "请检查工作项派单规则" }] }));
    const during = await run(context);
    assert.deepEqual(
      (readMessage(during.stdout).receipt?.ask as { key: string }[]).map((ask) => ask.key),
      ["issue-material"],
    );
    writeFileSync(
      context,
      JSON.stringify({ answers: [{ card: 1, title: "请检查工作项派单规则", choice: 0 }], open: [] }),
    );
    const next = await run(context);
    assert.equal(next.code, 0);
    const nextAsks = readMessage(next.stdout).receipt?.ask as { key: string }[];
    assert.deepEqual(
      nextAsks.map((ask) => ask.key),
      ["issue-material", "issue-route"],
    );
    const retry = await run(context);
    assert.deepEqual(
      (readMessage(retry.stdout).receipt?.ask as { key: string }[]).map((ask) => ask.key),
      ["issue-material", "issue-route"],
    );
    writeFileSync(
      context,
      JSON.stringify({ answers: [{ card: 2, title: "请检查工作项派单规则", choice: 1 }], open: [] }),
    );
    const deferred = await run(context);
    assert.deepEqual(
      (readMessage(deferred.stdout).receipt?.ask as { key: string }[]).map((ask) => ask.key),
      ["issue-material", "issue-route"],
    );
    writeFileSync(
      context,
      JSON.stringify({ answers: [{ card: 3, title: "请检查工作项派单规则", choice: 0 }], open: [] }),
    );
    const last = await run(context);
    assert.deepEqual(
      (readMessage(last.stdout).receipt?.ask as { key: string }[]).map((ask) => ask.key),
      ["issue-material"],
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
