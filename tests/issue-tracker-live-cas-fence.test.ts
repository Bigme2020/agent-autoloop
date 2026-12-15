// Failure mode: a receiver dies while its Git reference transaction is prepared; the released stop fence lets a successor reclaim, install, or stop before the child can still commit.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  withStopFence,
  withStopFenceAsync,
  writeStopFence,
  StopFencePausedError,
} from "../examples/recipes/issue-tracker/stop-fence.ts";
import { installIndex } from "../examples/recipes/issue-tracker/index-lock.ts";
import { createHash } from "node:crypto";

const waitFor = async (predicate: () => boolean) => {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error("Timed out waiting for transaction fixture");
};

for (const outcome of ["commit", "abort"] as const)
  test(`a surviving prepared ref transaction fences successors until ${outcome}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "issue-live-cas-"));
    const repo = join(dir, "repo");
    const ready = join(dir, "prepared");
    const release = join(dir, "release");
    const done = join(dir, "done");
    const helper = join(dir, "helper.mjs");
    const index = join(dir, "index");
    let receiver: ReturnType<typeof spawn> | undefined;
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    try {
      spawnSync("git", ["init", "-q", repo]);
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.com");
      writeFileSync(join(repo, "file"), "before");
      git("add", "file");
      git("commit", "-qm", "before");
      const before = git("rev-parse", "HEAD");
      writeFileSync(join(repo, "file"), "after");
      git("add", "file");
      const tree = git("write-tree");
      const next = git("commit-tree", tree, "-p", before, "-m", "after");
      const ref = git("symbolic-ref", "HEAD");
      writeFileSync(index, "original");
      writeFileSync(
        helper,
        `import {spawn} from 'node:child_process'; import {writeFileSync,readFileSync,existsSync} from 'node:fs';
const [repo,ref,before,next,ready,release,done]=process.argv.slice(2);
const git=spawn('git',['update-ref','--stdin'],{cwd:repo,stdio:['pipe','pipe','ignore']});
let output=''; git.stdout.on('data', data=>{output+=data; if(output.includes('prepare: ok')&&!existsSync(ready)) {writeFileSync(ready,'ready'); const timer=setInterval(()=>{if(existsSync(release)){clearInterval(timer);git.stdin.end((readFileSync(release,'utf8')==='abort'?'abort':'commit')+'\\n');}},10);}});
git.on('exit', code=>writeFileSync(done,String(code))); git.stdin.write('start\\nupdate '+ref+' '+next+' '+before+'\\nprepare\\n');`,
      );
      const fence = resolve("examples/recipes/issue-tracker/stop-fence.ts");
      receiver = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import {spawnSync} from 'node:child_process'; import {withStopFence,registerStopFenceRef} from ${JSON.stringify(`file://${fence}`)}; withStopFence(${JSON.stringify(dir)},'A-13',(marker)=>{registerStopFenceRef(marker,${JSON.stringify({ worktree: repo, commonDirectory: join(repo, ".git"), ref })}); return spawnSync(process.execPath,${JSON.stringify([helper, repo, ref, before, next, ready, release, done])},{stdio:'ignore'});});`,
        ],
        { stdio: "ignore" },
      );
      await waitFor(() => existsSync(ready));
      assert.equal(git("rev-parse", ref), before);
      receiver.kill("SIGKILL");
      await new Promise<void>((doneExit) => receiver!.once("exit", () => doneExit()));
      const succeeded: string[] = [];
      await assert.rejects(
        withStopFenceAsync(dir, "A-13", async () => {
          succeeded.push("async");
        }),
        StopFencePausedError,
      );
      assert.throws(() => withStopFence(dir, "A-13", () => succeeded.push("sync")), StopFencePausedError);
      try {
        withStopFence(dir, "A-13", () => succeeded.push("reclaim"));
      } catch {}
      try {
        withStopFence(dir, "A-13", () => {
          installIndex({
            index,
            digest: createHash("sha256").update("original").digest("hex"),
            prepared: Buffer.from("installed"),
          });
          succeeded.push("install");
        });
      } catch {}
      try {
        writeStopFence(dir, { id: "A-13", title: "test", verified: true });
        succeeded.push("stop");
      } catch {}
      writeFileSync(release, outcome);
      await waitFor(() => existsSync(done));
      assert.equal(readFileSync(done, "utf8"), "0");
      assert.equal(git("rev-parse", ref), outcome === "commit" ? next : before);
      assert.equal(succeeded.length, 0, "no successor may cross the fence while the transaction can commit");
      const reflog = readFileSync(join(repo, ".git", "logs", ref), "utf8");
      await withStopFenceAsync(dir, "A-13", async () => {
        succeeded.push("after");
      });
      assert.equal(git("rev-parse", ref), outcome === "commit" ? next : before);
      assert.equal(readFileSync(index, "utf8"), "original");
      assert.equal(readFileSync(join(repo, ".git", "logs", ref), "utf8"), reflog);
      assert.deepEqual(succeeded, ["after"]);
    } finally {
      receiver?.kill("SIGKILL");
      writeFileSync(release, "commit");
      if (existsSync(ready)) await waitFor(() => existsSync(done)).catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  });
