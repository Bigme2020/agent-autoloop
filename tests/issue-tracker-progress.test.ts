// Failure modes: milestone retries publish duplicate progress, target the wrong work item, or acknowledge an error.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trackerFromEvents } from "../examples/recipes/issue-tracker/adapter.ts";
import { publishProgress } from "../examples/recipes/issue-tracker/progress.ts";

test("tracker progress uses the supplied item and stable idempotency key", async () => {
  const calls: unknown[] = [];
  const tracker = trackerFromEvents({
    emit(_name, request) {
      calls.push({ tool: request.tool, args: request.args });
      request.result = Promise.resolve({
        ok: true,
        result: { details: { mcpResult: { structuredContent: { data: {} } } } },
      });
    },
  });
  await tracker.publishActivity("child-1", "agreement-key", "需求已确认");
  assert.deepEqual(calls, [
    {
      tool: "issue_tracker_publish_activity",
      args: {
        metadata: { idempotencyKey: "agreement-key" },
        data: { target: { id: "child-1" }, activity: { type: "PROGRESS_UPDATE", content: "需求已确认" } },
      },
    },
  ]);
});

test("tracker rejects malformed and business-error progress responses", async () => {
  for (const response of [
    { metadata: { error: { message: "denied" } }, data: null },
    { data: null },
    {},
    { metadata: { error: "denied" }, data: {} },
  ]) {
    const tracker = trackerFromEvents({
      emit(_name, request) {
        request.result = Promise.resolve({
          ok: true,
          result: { details: { mcpResult: { structuredContent: response } } },
        });
      },
    });
    await assert.rejects(tracker.publishActivity("child-1", "key", "进展"));
  }
});

test("lost acknowledgements retry the original progress while acknowledged milestones stay complete", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-progress-"));
  const calls: { id: string; key: string; content: string }[] = [];
  try {
    const publish = (request: { id: string; key: string; content: string }) => {
      calls.push(request);
      if (calls.length === 1) throw new Error("response lost");
    };
    assert.throws(() => publishProgress(dir, "child-1", "agreement", "确认内容", publish));
    publishProgress(dir, "child-1", "agreement", "确认内容", publish);
    publishProgress(dir, "child-1", "agreement", "确认内容", publish);
    publishProgress(dir, "child-1", "commit", "提交 abc", publish);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[0], calls[1]);
    assert.equal(calls[2].id, "child-1");
    assert.notEqual(calls[1].key, calls[2].key);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
