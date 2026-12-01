// Failure modes: an unclaimed, stale, or reassigned tracker item creates a worktree; retries lose changes.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { receive } from "../examples/recipes/issue-tracker/receive.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";

test("only a claimed and freshly eligible item creates a persistent worktree", async () => {
  const home = mkdtempSync(join(tmpdir(), "issue-receive-"));
  const originalPath = process.env.PATH;
  try {
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), '#!/bin/sh\nprintf "%s" "$*" > restored\n', { mode: 0o700 });
    process.env.PATH = `${bin}:${originalPath}`;
    const repo = join(home, "hasaki");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    execFileSync("git", ["init", "-b", "master", repo]);
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(repo, "file"), "base");
    writeFileSync(join(repo, "package-lock.json"), "{}");
    git("add", "file", "package-lock.json");
    git("commit", "-m", "base");
    execFileSync("git", ["clone", "--bare", repo, join(home, "remote.git")]);
    git("remote", "add", "origin", join(home, "remote.git"));
    const item: WorkItem = {
      id: "ABC-1",
      rootId: "ABC-1",
      parentId: null,
      title: "Avatar",
      type: "ITEM",
      categoryId: "avatar",
      ownerId: "me",
      collaborators: [],
      description: "requirements",
      titleDocumentUrl: null,
      status: "TODO",
      deletedAt: null,
    };
    const tracker = {
      async detail() {
        return { data: item };
      },
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [item], treeItems: [item] },
        };
      },
    };
    const event = {
      source: "issue-tracker",
      type: "issue.ready",
      detail: JSON.stringify({ id: item.id, title: item.title, excluded: [], unassigned: [] }),
    };
    const config = { repo, categoryId: "avatar", memberId: "me", classifierModel: "fake" };
    await assert.rejects(receive({ events: [], answers: [] }, config, tracker));
    item.ownerId = "other";
    await assert.rejects(receive({ events: [event], answers: [] }, config, tracker));
    assert.equal(existsSync(join(home, "hasaki-worktree-ABC-1-avatar")), false);
    item.ownerId = "me";
    const pi = join(home, "fake-pi.mjs");
    writeFileSync(
      pi,
      `#!${process.execPath}\nimport {readFileSync} from 'node:fs';\nimport extension from ${JSON.stringify(new URL("../examples/recipes/issue-tracker/receive-extension.ts", import.meta.url).href)};\nconst item=JSON.parse(readFileSync(process.env.FAKE_ITEM,'utf8')); let start; extension({events:{emit(_name,r){const offset=r.args.metadata?.page.offset; const body=r.tool==='issue_tracker_search'?{metadata:{page:{offset,total:1,nextOffset:null}},data:{items:[item],treeItems:[item]}}:{data:item}; r.result=Promise.resolve({ok:true,result:{details:{mcpResult:{structuredContent:body}}}})}},on(_name,fn){start=fn}}); await start({}, {shutdown(){}});`,
      { mode: 0o700 },
    );
    const contextPath = join(home, "context.json"),
      configPath = join(home, "config.json"),
      itemPath = join(home, "item.json");
    writeFileSync(contextPath, JSON.stringify({ events: [event], answers: [] }));
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(itemPath, JSON.stringify(item));
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
        },
      },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /已核对工作项并准备工作区/);
    const result = await receive({ events: [event], answers: [] }, config, tracker);
    assert.equal(result.path, join(home, "hasaki-worktree-ABC-1-avatar"));
    assert.equal(readFileSync(join(result.path, "restored"), "utf8"), "ci");
    writeFileSync(join(result.path, "file"), "edit");
    assert.equal((await receive({ events: [event], answers: [] }, config, tracker)).path, result.path);
  } finally {
    process.env.PATH = originalPath;
    rmSync(home, { recursive: true, force: true });
  }
});
