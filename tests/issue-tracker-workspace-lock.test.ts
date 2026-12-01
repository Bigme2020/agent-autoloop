// Failure mode: a killed receiver leaves an item locked forever.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lockWorkspace } from "../examples/recipes/issue-tracker/workspace-lock.ts";

test("item lock releases after a receiver is killed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-lock-"));
  try {
    const source = `import {lockWorkspace} from ${JSON.stringify(new URL("../examples/recipes/issue-tracker/workspace-lock.ts", import.meta.url).href)}; lockWorkspace(process.argv[1], 'item'); console.log('locked'); setInterval(()=>{},1000);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, dir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise<void>((resolve, reject) => {
      child.stdout.once("data", () => resolve());
      child.once("error", reject);
      child.once("exit", () => reject(new Error("child exited")));
    });
    assert.throws(() => lockWorkspace(dir, "item"));
    child.kill("SIGKILL");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const unlock = lockWorkspace(dir, "item");
    unlock();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
