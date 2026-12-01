// Failure mode: a Pi startup either starts a model turn or loses the collector receipt.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import extension from "../examples/recipes/issue-tracker/extension.ts";

test("an open material question still allows the tracker to scan for unrelated work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-pi-"));
  const old = process.env.AGENT_AUTOLOOP_CONTEXT;
  const oldReceipt = process.env.ISSUE_TRACKER_RECEIPT_FILE;
  const oldCwd = process.cwd();
  const original = console.log;
  let start: ((event: unknown, context: { shutdown(): void }) => Promise<void>) | undefined;
  let calls = 0;
  try {
    process.env.ISSUE_TRACKER_RECEIPT_FILE = join(dir, "receipt");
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
    assert.equal(calls, 1);
  } finally {
    console.log = original;
    process.chdir(oldCwd);
    if (oldReceipt === undefined) delete process.env.ISSUE_TRACKER_RECEIPT_FILE;
    else process.env.ISSUE_TRACKER_RECEIPT_FILE = oldReceipt;
    if (old === undefined) delete process.env.AGENT_AUTOLOOP_CONTEXT;
    else process.env.AGENT_AUTOLOOP_CONTEXT = old;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pi session startup emits a receipt and shuts down", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-pi-"));
  const old = process.cwd();
  const oldReceipt = process.env.ISSUE_TRACKER_RECEIPT_FILE;
  let shutdown = false;
  let start: ((event: unknown, context: { shutdown(): void }) => Promise<void>) | undefined;
  try {
    process.env.ISSUE_TRACKER_RECEIPT_FILE = join(dir, "receipt");
    process.chdir(dir);
    writeFileSync(
      "issue-tracker.json",
      JSON.stringify({ categoryId: "avatar", memberId: "me", classifierModel: "demo" }),
    );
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
    assert.match(readFileSync(join(dir, "receipt"), "utf8"), /```agent-autoloop/);
  } finally {
    if (oldReceipt === undefined) delete process.env.ISSUE_TRACKER_RECEIPT_FILE;
    else process.env.ISSUE_TRACKER_RECEIPT_FILE = oldReceipt;
    process.chdir(old);
    rmSync(dir, { recursive: true, force: true });
  }
});
