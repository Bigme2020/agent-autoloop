// Failure mode: unreadable documents are silently skipped rather than ending the round with a recovery question.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCollection } from "../examples/recipes/issue-tracker/collect.ts";
import { readMessage, resultFrom } from "../worker/contract.ts";

test("an unreadable required document ends collection with a recovery question", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-collect-"));
  try {
    const config = join(dir, "config.json");
    writeFileSync(config, JSON.stringify({ categoryId: "avatar", memberId: "me", classifierModel: "demo" }));
    const row = {
      id: "root",
      rootId: "root",
      parentId: null,
      title: "Root",
      type: "ITEM",
      categoryId: "avatar",
      ownerId: "me",
      collaborators: [],
      description: "",
      titleDocumentUrl: "https://example.com/doc",
      status: "TODO",
      deletedAt: null,
    };
    const receipt = await runCollection(
      {
        emit(_name, request) {
          request.result = Promise.resolve({
            ok: true,
            result: {
              details: {
                mcpResult: {
                  structuredContent: {
                    metadata: { page: { offset: 0, total: 1, nextOffset: 1 } },
                    data: { items: [row], treeItems: [row] },
                  },
                },
              },
            },
          });
        },
      },
      config,
      join(dir, "state.json"),
      {
        read: async () => {
          throw new Error("offline");
        },
        classify: async () => ({}),
      },
    );
    assert.equal(receipt.ask?.length, 1);
    assert.equal(
      resultFrom(readMessage(`等待\n\`\`\`agent-autoloop\n${JSON.stringify(receipt)}\n\`\`\``), {}).problem,
      undefined,
    );
    assert.deepEqual(receipt.events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fake adapter feeds the poller through the documented runtime event", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-collect-"));
  try {
    const config = join(dir, "config.json");
    writeFileSync(config, JSON.stringify({ categoryId: "avatar", memberId: "me", classifierModel: "demo" }));
    const receipt = await runCollection(
      {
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
      config,
      join(dir, "state.json"),
    );
    assert.deepEqual(receipt.events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
