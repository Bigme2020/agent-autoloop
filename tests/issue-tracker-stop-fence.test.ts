// Failure mode: stop-marker writing and final ref installation use different locks, allowing both to pass the fence check.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const helper = fileURLToPath(new URL("../examples/recipes/issue-tracker/stop-fence.ts", import.meta.url));
const childScript = `
  import { readSync, writeFileSync } from 'node:fs';
  import { pathToFileURL } from 'node:url';
  const { withStopFence } = await import(pathToFileURL(process.argv[1]));
  const [mode, directory, item] = process.argv.slice(2);
  if (mode === 'writer') {
    withStopFence(directory, item, (marker) => {
      writeFileSync(marker, JSON.stringify({ id: item }));
      process.stdout.write('held\\n');
      readSync(0, Buffer.alloc(16));
    }, true);
    process.stdout.write('writer-done\\n');
  } else {
    process.stdout.write('contender-ready\\n');
    try {
      await withStopFence(directory, item, () => process.stdout.write('installed\\n'));
    } catch (error) {
      if (mode === 'busy' && error && typeof error === 'object' && 'code' in error && error.code === 'ERR_SQLITE_ERROR') {
        process.stdout.write('busy\\n');
      } else if (error instanceof Error && error.message === 'Work item no longer eligible') {
        process.stdout.write('fenced\\n');
      } else throw error;
    }
  }
`;

function child(mode: string, directory: string) {
  return spawn(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      "--input-type=module",
      "-e",
      childScript,
      helper,
      mode,
      directory,
      "A-13",
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
}
function waitForOutput(childProcess: ReturnType<typeof child>, expected: string) {
  return new Promise<void>((resolve, reject) => {
    let output = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      error ? reject(error) : resolve();
    };
    childProcess.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (output.includes(expected)) finish();
    });
    childProcess.once("error", finish);
    childProcess.once("exit", (code, signal) => {
      if (!output.includes(expected)) finish(new Error(`child exited ${code} (${signal}): ${output}`));
    });
  });
}
function waitForExit(childProcess: ReturnType<typeof child>) {
  if (childProcess.exitCode !== null) return Promise.resolve(childProcess.exitCode);
  return new Promise<number>((resolve, reject) => {
    childProcess.once("error", reject);
    childProcess.once("exit", (code) => (code === 0 ? resolve(code) : reject(new Error(`child exited ${code}`))));
  });
}
async function reap(childProcess: ReturnType<typeof child>) {
  if (childProcess.exitCode === null && childProcess.signalCode === null) childProcess.kill();
  if (childProcess.exitCode === null && childProcess.signalCode === null)
    await new Promise<void>((resolve) => childProcess.once("exit", () => resolve()));
}

test(
  "stop marker writer serializes against the final-ref fence contender across processes",
  { timeout: 5000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "issue-stop-fence-"));
    const children: ReturnType<typeof child>[] = [];
    try {
      const writer = child("writer", directory);
      children.push(writer);
      await waitForOutput(writer, "held\n");
      const busy = child("busy", directory);
      children.push(busy);
      await Promise.all([waitForOutput(busy, "busy\n"), waitForOutput(busy, "contender-ready\n")]);
      writer.stdin.end("release\n");
      await waitForOutput(writer, "writer-done\n");
      const contender = child("contender", directory);
      children.push(contender);
      await Promise.all([waitForOutput(contender, "fenced\n"), waitForOutput(contender, "contender-ready\n")]);
      await Promise.all([waitForExit(writer), waitForExit(busy), waitForExit(contender)]);
    } finally {
      await Promise.all(children.map(reap));
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
