// Failure modes: a guarded or failed MCP result is treated as a complete successful page,
// or the adapter sends the wrong workspace and pagination arguments.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { trackerFromEvents } from "../examples/recipes/issue-tracker/adapter.ts";

test("requests workspace pages and details through the adapter event", async () => {
  const calls: unknown[] = [];
  const tracker = trackerFromEvents({
    emit(_name, request) {
      calls.push({ tool: request.tool, args: request.args, server: request.server });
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
  });
  await tracker.search(0);
  assert.deepEqual(calls[0], {
    tool: "issue_tracker_search",
    server: "tt-mcp",
    args: { data: { filter: { scope: "WORKSPACE" } }, metadata: { page: { offset: 0, limit: 1 } } },
  });
});

test("reads a complete page saved by the adapter output guard", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-mcp-output-"));
  const path = join(dir, "mcp-result-1234abcd.txt");
  const page = { metadata: { page: { offset: 0, total: 0, nextOffset: 0 } }, data: { items: [], treeItems: [] } };
  const raw = JSON.stringify({ structuredContent: page });
  writeFileSync(path, raw, { mode: 0o600 });
  try {
    const tracker = trackerFromEvents({
      emit(_name, request) {
        request.result = Promise.resolve({
          ok: true,
          result: {
            details: { mcpResult: { omitted: true, fullResultPath: path, rawResultBytes: Buffer.byteLength(raw) } },
          },
        });
      },
    });
    assert.deepEqual(await tracker.search(0), page);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accepts a null terminal page offset", async () => {
  const tracker = trackerFromEvents({
    emit(_name, request) {
      request.result = Promise.resolve({
        ok: true,
        result: {
          details: {
            mcpResult: {
              structuredContent: {
                metadata: { page: { offset: 0, total: 0, nextOffset: null } },
                data: { items: [], treeItems: [] },
              },
            },
          },
        },
      });
    },
  });
  assert.equal((await tracker.search(0)).metadata.page.nextOffset, null);
});

test("refuses omitted output", async () => {
  const tracker = trackerFromEvents({
    emit(_name, request) {
      request.result = Promise.resolve({ ok: true, result: { details: { mcpResult: { omitted: true } } } });
    },
  });
  await assert.rejects(tracker.search(0));
});
