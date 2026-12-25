// Prevent deploying a build that cannot be tied to the requested work item and exact commit,
// or returning a build number in place of the verified environment number.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeLocalWorkItemOperation } from "../examples/recipes/issue-tracker/work-item-operation.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("pushes, verifies the exact successful build and deploys only that version", async () => {
  const root = mkdtempSync(join(tmpdir(), "item-release-"));
  const repo = join(root, "repo"),
    remote = join(root, "remote.git"),
    worktree = join(root, "worktree");
  mkdirSync(repo);
  git(root, "init", "--bare", remote);
  git(repo, "init");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "config", "user.name", "Tester");
  git(repo, "config", "user.email", "test@example.test");
  writeFileSync(join(repo, "a"), "one");
  git(repo, "add", "a");
  git(repo, "commit", "-m", "base");
  git(repo, "worktree", "add", "-b", "feature/jy/item-test", worktree);
  const head = git(worktree, "rev-parse", "HEAD");
  writeFileSync(join(worktree, "a"), "two");
  git(worktree, "add", "a");
  const tree = git(worktree, "write-tree"),
    receipt = "done\n";
  const hash = createHash("sha256").update(receipt).digest("hex");
  const commit = git(worktree, "commit-tree", tree, "-p", head, "-m", `Complete item\n\nReceipt-SHA256: ${hash}`);
  git(worktree, "update-ref", "refs/heads/feature/jy/item-test", commit, head);
  const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
  mkdirSync(join(stateDirectory, "commit-intents"), { recursive: true });
  writeFileSync(
    join(stateDirectory, "commit-intents", `${"a".repeat(64)}.json`),
    JSON.stringify({
      itemId: "item",
      project: "hasaki",
      path: worktree,
      ref: "refs/heads/feature/jy/item-test",
      head,
      tree,
      commit,
      receipt,
      installed: commit,
    }),
  );
  const calls: string[] = [];
  let wrongHash = false;
  let buildResult = "SUCCESS";
  let building: boolean | undefined = false;
  let wrongCheckout = false;
  let runningOnce = false;
  let awaitingCheckout = false;
  let deployState = 3;
  let pendingHistory = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    calls.push(`${req.method} ${url.pathname}`);
    let body = "";
    for await (const chunk of req) body += chunk;
    res.setHeader("content-type", "application/json");
    if (url.pathname.startsWith("/job/"))
      assert.equal(req.headers.authorization, `Basic ${Buffer.from("tester:token").toString("base64")}`);
    if (url.pathname === "/api/histories/query") {
      assert.equal(url.searchParams.get("hash"), commit);
      if (pendingHistory) {
        pendingHistory = false;
        res.end("[]");
        return;
      }
      res.end(
        JSON.stringify([
          {
            project: "hasaki",
            branch: "origin/feature/jy/item-test",
            hash: wrongHash ? head : commit,
            status: "success",
            buildNo: 42,
            jenkinsBuildNo: 43,
          },
        ]),
      );
    } else if (url.pathname === "/job/hasaki/api/json") {
      res.end(
        JSON.stringify({
          builds: awaitingCheckout
            ? [{ number: 42, building: false, result: "FAILURE", actions: [{ lastBuiltRevision: { SHA1: commit } }] }]
            : [
                { number: 43, building: false, result: "SUCCESS", actions: [{ lastBuiltRevision: { SHA1: commit } }] },
                { number: 42, building: false, result: "FAILURE", actions: [{ lastBuiltRevision: { SHA1: commit } }] },
              ],
        }),
      );
    } else if (url.pathname === "/job/hasaki/43/api/json") {
      if (runningOnce) {
        runningOnce = false;
        awaitingCheckout = true;
        res.end(JSON.stringify({ number: 43, building: true, result: null, actions: [] }));
      } else {
        awaitingCheckout = false;
        res.end(
          JSON.stringify({
            number: 43,
            building,
            result: buildResult,
            actions: [{ lastBuiltRevision: { SHA1: wrongCheckout ? head : commit } }],
          }),
        );
      }
    } else if (url.pathname === "/api/agent/envies" && req.method === "POST") {
      assert.equal(req.headers["x-auth-token"], "secret");
      assert.deepEqual(JSON.parse(body), {
        deployments: [{ name: "hasaki", buildNo: "42", branch: "feature/jy/item-test" }],
      });
      res.end(
        JSON.stringify({
          id: "env-id",
          env: "001",
          state: 1,
          deployments: [{ name: "hasaki", buildNo: "42", branch: "feature/jy/item-test", state: 1 }],
        }),
      );
    } else if (url.pathname === "/api/agent/envies/env-id/deploy") res.end(JSON.stringify({ ok: true }));
    else if (url.pathname === "/api/agent/envies/env-id")
      res.end(
        JSON.stringify({
          id: "env-id",
          env: "001",
          state: deployState,
          deployments: [{ name: "hasaki", buildNo: "42", branch: "feature/jy/item-test", state: deployState }],
        }),
      );
    else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    const trusted = {
      stateDirectory,
      gitCommonDirectory: join(repo, ".git"),
      project: "hasaki",
      remote,
      prismUrl: base,
      jenkinsUrl: base,
      jenkinsJob: "hasaki",
      jenkinsAuth: { username: "tester", token: "token" },
      prismToken: "secret",
      testUrlTemplate: `${base}/test/{env}`,
      pollIntervalMs: 1,
      timeoutMs: 100,
    };
    const progress: string[] = [];
    const push = await executeLocalWorkItemOperation({ kind: "push", itemId: "item", commit }, trusted);
    assert.equal(push.status, "pushed");
    assert.equal(calls.length, 0);
    const result = await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted, (event) =>
      progress.push(event.stage),
    );
    assert.equal(result.status, "released");
    if (result.status === "released") {
      assert.equal(result.buildNo, 42);
      assert.equal("environment" in result && result.environment, "001");
      assert.equal(result.project, "hasaki");
      assert.equal(result.url, `${base}/test/001`);
    }
    assert.deepEqual(progress, ["push", "build", "deploy"]);
    assert.deepEqual(calls, [
      "GET /api/histories/query",
      "GET /job/hasaki/43/api/json",
      "POST /api/agent/envies",
      "POST /api/agent/envies/env-id/deploy",
      "GET /api/agent/envies/env-id",
    ]);
    wrongHash = true;
    calls.length = 0;
    const failure = await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted, () => {});
    assert.equal(failure.status, "failed");
    assert(!calls.some((call) => call.startsWith("POST ")));
    wrongHash = false;
    buildResult = "FAILURE";
    calls.length = 0;
    const buildFailure = await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted);
    assert.equal(buildFailure.status, "failed");
    if (buildFailure.status === "failed" && "stage" in buildFailure) assert.equal(buildFailure.stage, "build");
    assert(!calls.some((call) => call.startsWith("POST ")));
    buildResult = "SUCCESS";
    deployState = 4;
    const deployFailure = await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted);
    assert.equal(deployFailure.status, "failed");
    if (deployFailure.status === "failed" && "stage" in deployFailure) assert.equal(deployFailure.stage, "deploy");
    calls.length = 0;
    const pushFailure = await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit: head }, trusted);
    assert.equal(pushFailure.status, "failed");
    assert.equal(calls.length, 0);
    const invalid = await executeLocalWorkItemOperation(
      JSON.parse(JSON.stringify({ kind: "unknown", itemId: "item", commit })),
      trusted,
    );
    assert.equal(invalid.status, "failed");
    assert.equal(calls.length, 0);
    building = true;
    calls.length = 0;
    const unfinished = await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted);
    assert.equal(unfinished.status, "failed");
    assert(!calls.some((call) => call.startsWith("POST ")));
    building = undefined;
    calls.length = 0;
    assert.equal(
      (await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted)).status,
      "failed",
    );
    assert(!calls.some((call) => call.startsWith("POST ")));
    building = false;
    wrongCheckout = true;
    calls.length = 0;
    assert.equal(
      (await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted)).status,
      "failed",
    );
    assert(!calls.some((call) => call.startsWith("POST ")));
    wrongCheckout = false;
    deployState = 3;
    runningOnce = true;
    assert.equal(
      (await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted)).status,
      "released",
    );
    pendingHistory = true;
    const retry = await executeLocalWorkItemOperation({ kind: "release", itemId: "item", commit }, trusted);
    assert.equal(retry.status, "released");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    rmSync(root, { recursive: true, force: true });
  }
});
