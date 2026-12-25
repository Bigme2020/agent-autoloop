// Prevent a late release for an older commit from being attributed to the newer version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  executeLocalWorkItemOperation,
  type ReleaseProgress,
} from "../examples/recipes/issue-tracker/work-item-operation.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("two releases of one item keep their own commit and isolated environment when the older finishes last", async () => {
  const root = mkdtempSync(join(tmpdir(), "release-order-"));
  const repo = join(root, "repo"),
    remote = join(root, "remote.git"),
    worktree = join(root, "worktree");
  mkdirSync(repo);
  git(root, "init", "--bare", remote);
  git(repo, "init");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "config", "user.name", "Tester");
  git(repo, "config", "user.email", "tester@example.test");
  writeFileSync(join(repo, "a"), "base");
  git(repo, "add", "a");
  git(repo, "commit", "-m", "base");
  git(repo, "worktree", "add", "-b", "feature/jy/item", worktree);
  const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
  mkdirSync(join(stateDirectory, "commit-intents"), { recursive: true });
  const install = (text: string, intentKey: string) => {
    const head = git(worktree, "rev-parse", "HEAD");
    writeFileSync(join(worktree, "a"), text);
    git(worktree, "add", "a");
    const tree = git(worktree, "write-tree"),
      receipt = `${text}\n`;
    const digest = createHash("sha256").update(receipt).digest("hex");
    const commit = git(worktree, "commit-tree", tree, "-p", head, "-m", `Complete item\n\nReceipt-SHA256: ${digest}`);
    git(worktree, "update-ref", "refs/heads/feature/jy/item", commit, head);
    writeFileSync(
      join(stateDirectory, "commit-intents", `${intentKey.repeat(64)}.json`),
      JSON.stringify({
        itemId: "item",
        project: "hasaki",
        path: worktree,
        ref: "refs/heads/feature/jy/item",
        head,
        tree,
        commit,
        receipt,
        installed: commit,
      }),
    );
    return commit;
  };
  const oldCommit = install("old", "a");
  let newCommit = "";
  let oldWaiting!: () => void, unblockOld!: () => void;
  const waiting = new Promise<void>((resolve) => {
    oldWaiting = resolve;
  });
  const unblocked = new Promise<void>((resolve) => {
    unblockOld = resolve;
  });
  const deployments: Array<{ name: string; buildNo: string; branch: string }> = [];
  const created = new Set<string>(),
    started = new Set<string>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    let body = "";
    for await (const chunk of req) body += chunk;
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/api/histories/query") {
      assert.equal(url.searchParams.get("project"), "hasaki");
      assert.equal(url.searchParams.get("branch"), "feature/jy/item");
      const hash = url.searchParams.get("hash");
      assert(hash === oldCommit || hash === newCommit);
      const number = hash === oldCommit ? 101 : 102;
      res.end(
        JSON.stringify([
          {
            project: "hasaki",
            branch: "origin/feature/jy/item",
            hash,
            status: "success",
            buildNo: number,
            jenkinsBuildNo: number,
          },
        ]),
      );
    } else if (/^\/job\/hasaki\/10[12]\/api\/json$/.test(url.pathname)) {
      const old = url.pathname.includes("/101/");
      res.end(
        JSON.stringify({
          number: old ? 101 : 102,
          building: false,
          result: "SUCCESS",
          actions: [{ lastBuiltRevision: { SHA1: old ? oldCommit : newCommit } }],
        }),
      );
    } else if (url.pathname === "/api/agent/envies" && req.method === "POST") {
      const data = JSON.parse(body);
      assert.equal(data.deployments.length, 1);
      deployments.push(data.deployments[0]);
      const old = data.deployments[0].buildNo === "101";
      created.add(old ? "old" : "new");
      res.end(
        JSON.stringify({
          id: old ? "old" : "new",
          env: old ? "001" : "002",
          state: 1,
          deployments: [{ ...data.deployments[0], state: 1 }],
        }),
      );
    } else if (req.method === "POST" && /^\/api\/agent\/envies\/(old|new)\/deploy$/.test(url.pathname)) {
      const id = url.pathname.split("/")[4];
      if (!created.has(id)) {
        res.statusCode = 409;
        res.end("{}");
        return;
      }
      started.add(id);
      res.end(JSON.stringify({ ok: true }));
    } else if (url.pathname === "/api/agent/envies/old" || url.pathname === "/api/agent/envies/new") {
      const old = url.pathname.endsWith("/old");
      if (!started.has(old ? "old" : "new")) {
        res.statusCode = 409;
        res.end("{}");
        return;
      }
      if (old) {
        oldWaiting();
        await unblocked;
      }
      res.end(
        JSON.stringify({
          id: old ? "old" : "new",
          env: old ? "001" : "002",
          state: 3,
          deployments: [{ name: "hasaki", buildNo: old ? "101" : "102", branch: "feature/jy/item", state: 3 }],
        }),
      );
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    const config = {
      stateDirectory,
      gitCommonDirectory: join(repo, ".git"),
      project: "hasaki",
      remote,
      prismUrl: base,
      jenkinsUrl: base,
      jenkinsJob: "hasaki",
      prismToken: "secret",
      testUrlTemplate: `${base}/test/{env}`,
      pollIntervalMs: 1,
      timeoutMs: 5000,
    };
    const events: ReleaseProgress[] = [];
    const oldRun = executeLocalWorkItemOperation(
      { kind: "release", itemId: "item", commit: oldCommit },
      config,
      (event) => events.push(event),
    );
    await Promise.race([
      waiting,
      oldRun.then((result) => {
        throw new Error(`旧版本提前结束: ${JSON.stringify(result)}`);
      }),
    ]);
    newCommit = install("new", "b");
    const newer = await executeLocalWorkItemOperation(
      { kind: "release", itemId: "item", commit: newCommit },
      config,
      (event) => events.push(event),
    );
    assert.deepEqual(newer, {
      itemId: "item",
      commit: newCommit,
      status: "released",
      project: "hasaki",
      buildNo: 102,
      environment: "002",
      url: `${base}/test/002`,
    });
    unblockOld();
    const older = await oldRun;
    assert.deepEqual(older, {
      itemId: "item",
      commit: oldCommit,
      status: "released",
      project: "hasaki",
      buildNo: 101,
      environment: "001",
      url: `${base}/test/001`,
    });
    assert.deepEqual([...started], ["old", "new"]);
    assert.deepEqual(deployments, [
      { name: "hasaki", buildNo: "101", branch: "feature/jy/item" },
      { name: "hasaki", buildNo: "102", branch: "feature/jy/item" },
    ]);
    assert.deepEqual(
      events,
      ["push", "build", "deploy"]
        .map((stage) => ({ itemId: "item", commit: oldCommit, stage }))
        .concat(["push", "build", "deploy"].map((stage) => ({ itemId: "item", commit: newCommit, stage }))),
    );
    assert.equal(git(root, "--git-dir", remote, "rev-parse", "refs/heads/feature/jy/item"), newCommit);
  } finally {
    unblockOld();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    rmSync(root, { recursive: true, force: true });
  }
});
