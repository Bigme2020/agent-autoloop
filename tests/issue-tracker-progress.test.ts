// Failure modes: milestone retries publish duplicate progress, target the wrong work item, acknowledge an error, or publish unconfirmed/no-op realignments.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trackerFromEvents } from "../examples/recipes/issue-tracker/adapter.ts";
import {
  publishProgress,
  publishRealignmentProgress,
  retryPendingRealignmentProgress,
} from "../examples/recipes/issue-tracker/progress.ts";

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

test("realignment progress reports only confirmed substantive scope and pending-item changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-progress-"));
  const calls: { id: string; key: string; content: string }[] = [];
  try {
    const publish = (request: { id: string; key: string; content: string }) => calls.push(request);
    const before = "范围：头像\n验收项：显示头像\n待验项：真机检查";
    publishRealignmentProgress(
      dir,
      "child-1",
      "card-0",
      before,
      "范围：头像\n验收项：显示头像\n待验项：真机检查",
      undefined,
      undefined,
      publish,
    );
    publishRealignmentProgress(
      dir,
      "child-1",
      "card-0",
      before,
      "范围： 头像  \n验收项：显示头像\n待验项：真机检查\n补充说明：排版",
      undefined,
      undefined,
      publish,
    );
    assert.equal(calls.length, 0);

    const changed = "范围：头像和购买入口\n验收项：显示头像和购买入口\n待验项：真机检查、回归测试";
    publishRealignmentProgress(dir, "child-1", "card-1", before, changed, undefined, undefined, publish);
    assert.equal(calls.length, 1);
    assert.match(calls[0].content, /^需求已更新/m);
    assert.match(calls[0].content, /范围变化：头像 → 头像和购买入口/);
    assert.match(calls[0].content, /验收项变化：显示头像 → 显示头像和购买入口/);
    assert.match(calls[0].content, /待验项变化：真机检查 → 真机检查、回归测试/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("realignment retry reuses its confirmed request and a later revision has a separate key", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-progress-"));
  const calls: { id: string; key: string; content: string }[] = [];
  const ledger = new Map<string, string>();
  try {
    const publish = (request: { id: string; key: string; content: string }) => {
      calls.push(request);
      ledger.set(request.key, request.content);
      if (calls.length === 1) throw new Error("response lost");
    };
    const old = "范围：头像\n验收项：显示头像\n待验项：真机";
    const revision1 = "范围：头像和入口\n验收项：显示头像和入口\n待验项：真机";
    assert.throws(() =>
      publishRealignmentProgress(dir, "child-1", "card-1", old, revision1, undefined, undefined, publish),
    );
    publishRealignmentProgress(dir, "child-1", "card-1", old, revision1, undefined, undefined, publish);
    publishRealignmentProgress(dir, "child-1", "card-1", old, revision1, undefined, undefined, publish);
    const revision2 = old;
    publishRealignmentProgress(dir, "child-1", "card-2", revision1, revision2, undefined, undefined, publish);
    const revision3 = revision1;
    publishRealignmentProgress(dir, "child-1", "card-3", revision2, revision3, undefined, undefined, publish);
    assert.equal(calls.length, 4);
    assert.deepEqual(calls[0], calls[1]);
    assert.equal(ledger.size, 3);
    assert.notEqual(calls[1].key, calls[2].key);
    assert.notEqual(calls[0].key, calls[3].key);
    assert.match(calls[2].content, /范围变化：头像和入口 → 头像/);
    assert.match(calls[3].content, /范围变化：头像 → 头像和入口/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reference-only changes are named without publishing references or credentials", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-progress-"));
  const calls: { id: string; key: string; content: string }[] = [];
  try {
    const text = "范围：头像\n验收项：显示头像\n待验项：真机";
    publishRealignmentProgress(
      dir,
      "child-1",
      "card-reference",
      text,
      text,
      { reference: "https://old:secret@example.invalid/design", revision: "v1" },
      { reference: "https://new:credential@example.invalid/design", revision: "v1" },
      (request) => calls.push(request),
    );
    assert.equal(calls.length, 1);
    assert.match(calls[0].content, /设计资料引用发生变化/);
    assert.doesNotMatch(calls[0].content, /https:|secret|credential|example\.invalid/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("confirmed design binding changes publish even when scope text is identical", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-progress-"));
  const calls: { id: string; key: string; content: string }[] = [];
  try {
    const text = "范围：头像\n验收项：显示头像\n待验项：真机";
    const publish = (request: { id: string; key: string; content: string }) => calls.push(request);
    publishRealignmentProgress(
      dir,
      "child-1",
      "card-design-2",
      text,
      text,
      { reference: "design", revision: "v1" },
      { reference: "design", revision: "v2" },
      publish,
    );
    publishRealignmentProgress(
      dir,
      "child-1",
      "card-design-2",
      text,
      text,
      { reference: "design", revision: "v1" },
      { reference: "design", revision: "v2" },
      publish,
    );
    assert.equal(calls.length, 1);
    assert.match(calls[0].content, /设计版本变化：v1 → v2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("changed verified design retries only the persisted accepted realignment request", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-progress-"));
  const writes = new Map<string, string>();
  const calls: { id: string; key: string; content: string }[] = [];
  try {
    const text = "范围：头像\n验收项：显示头像\n待验项：真机";
    const acceptedReference = "https://design.invalid/accepted";
    const acceptedRequest = (request: { id: string; key: string; content: string }) => {
      calls.push(request);
      writes.set(request.key, request.content);
      if (calls.length === 1) throw new Error("response lost");
    };
    assert.throws(() =>
      publishRealignmentProgress(
        dir,
        "child-1",
        "card-accepted-A",
        text,
        text,
        { reference: acceptedReference, revision: "v1" },
        { reference: "https://design.invalid/advanced", revision: "v2" },
        acceptedRequest,
      ),
    );
    const original = calls[0];
    writeFileSync(
      join(dir, "progress", `${"f".repeat(64)}.json`),
      JSON.stringify({
        request: { id: "child-1", key: `issue-progress-${"f".repeat(64)}`, content: "需求已更新\nlegacy B" },
        acknowledged: false,
      }),
    );
    retryPendingRealignmentProgress(dir, "child-1", "card-accepted-A", acceptedRequest);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], original);
    assert.equal(writes.size, 1);
    assert.equal(writes.get(original.key), original.content);
    assert.doesNotMatch(original.content, /https:/);
    assert.match(original.content, /设计资料引用发生变化/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("realignment retry ignores another accepted card for the same item", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-progress-"));
  const calls: { id: string; key: string; content: string }[] = [];
  try {
    const occurrence = "card:accepted-A";
    const key = `issue-progress-${createHash("sha256")
      .update(JSON.stringify(["child-1", `realignment:${createHash("sha256").update(occurrence).digest("hex")}`]))
      .digest("hex")}`;
    mkdirSync(join(dir, "progress"), { recursive: true });
    writeFileSync(
      join(dir, "progress", `${"a".repeat(64)}.json`),
      JSON.stringify({
        request: { id: "child-1", key, content: "需求已更新\naccepted A" },
        acknowledged: false,
        checkpointKind: "realignment",
      }),
    );
    const otherOccurrence = "card:unrelated";
    const otherKey = `issue-progress-${createHash("sha256")
      .update(JSON.stringify(["child-1", `realignment:${createHash("sha256").update(otherOccurrence).digest("hex")}`]))
      .digest("hex")}`;
    writeFileSync(
      join(dir, "progress", `${"b".repeat(64)}.json`),
      JSON.stringify({
        request: { id: "child-1", key: otherKey, content: "需求已更新\nunrelated" },
        acknowledged: false,
        checkpointKind: "realignment",
      }),
    );
    retryPendingRealignmentProgress(dir, "child-1", occurrence, (request) => calls.push(request));
    assert.deepEqual(calls, [{ id: "child-1", key, content: "需求已更新\naccepted A" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
