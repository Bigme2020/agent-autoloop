// Failure mode: a Pi startup either starts a model turn or loses the collector receipt.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import extension from "../examples/recipes/issue-tracker/extension.ts";

test("an open recovery question prevents another read until answered", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-pi-"));
  const old = process.env.AGENT_AUTOLOOP_CONTEXT;
  const oldCwd = process.cwd();
  const original = console.log;
  let start: ((event: unknown, context: { shutdown(): void }) => Promise<void>) | undefined;
  let calls = 0;
  try {
    process.chdir(dir);
    writeFileSync(
      "issue-tracker.json",
      JSON.stringify({ categoryId: "avatar", memberId: "me", classifierModel: "demo" }),
    );
    const path = join(dir, "context.json");
    writeFileSync(path, JSON.stringify({ open: [{ title: "请恢复工作项资料读取" }], answers: [] }));
    process.env.AGENT_AUTOLOOP_CONTEXT = path;
    console.log = () => {};
    extension({
      events: {
        emit() {
          calls++;
        },
      },
      on(_name, callback) {
        start = callback;
      },
    });
    assert.ok(start);
    await start({}, { shutdown() {} });
    assert.equal(calls, 0);
  } finally {
    console.log = original;
    process.chdir(oldCwd);
    if (old === undefined) delete process.env.AGENT_AUTOLOOP_CONTEXT;
    else process.env.AGENT_AUTOLOOP_CONTEXT = old;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pi session startup emits a receipt and shuts down", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-pi-"));
  const old = process.cwd();
  const original = console.log;
  let output = "";
  let shutdown = false;
  let start: ((event: unknown, context: { shutdown(): void }) => Promise<void>) | undefined;
  try {
    process.chdir(dir);
    writeFileSync(
      "issue-tracker.json",
      JSON.stringify({ categoryId: "avatar", memberId: "me", classifierModel: "demo" }),
    );
    console.log = (text: string) => {
      output += text;
    };
    extension({
      events: {
        emit(_name, request) {
          request.result = Promise.resolve({
            ok: true,
            result: {
              details: {
                mcpResult: {
                  structuredContent: {
                    metadata: { page: { offset: 0, total: 0, nextOffset: 0 } },
                    data: { items: [], treeItems: [] },
                  },
                },
              },
            },
          });
        },
      },
      on(_name, callback) {
        start = callback;
      },
    });
    assert.ok(start);
    await start(
      {},
      {
        shutdown() {
          shutdown = true;
        },
      },
    );
    assert.equal(shutdown, true);
    assert.match(output, /```agent-autoloop/);
  } finally {
    console.log = original;
    process.chdir(old);
    rmSync(dir, { recursive: true, force: true });
  }
});
