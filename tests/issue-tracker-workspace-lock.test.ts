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
  let child: ReturnType<typeof spawn> | undefined;
  let childClosed: Promise<void> | undefined;
  try {
    const source = `import {lockWorkspace} from ${JSON.stringify(new URL("../examples/recipes/issue-tracker/workspace-lock.ts", import.meta.url).href)}; globalThis.unlock = lockWorkspace(process.argv[1], 'item'); console.log('locked'); setInterval(()=>{},1000);`;
    child = spawn(process.execPath, ["--input-type=module", "-e", source, dir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    childClosed = new Promise<void>((resolve) => child!.once("close", () => resolve()));
    const stdout = child.stdout;
    assert.ok(stdout);
    await new Promise<void>((resolve, reject) => {
      stdout.once("data", () => resolve());
      child!.once("error", reject);
      child!.once("exit", () => reject(new Error("child exited")));
    });
    assert.throws(() => lockWorkspace(dir, "item"));
    child.kill("SIGKILL");
    await childClosed;
    const unlock = lockWorkspace(dir, "item");
    unlock();
  } finally {
    if (child && childClosed) {
      child.kill("SIGKILL");
      await childClosed;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
