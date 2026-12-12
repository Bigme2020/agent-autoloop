// Failure modes: replay or competing writers erase a verified binding; legacy markers upgrade without validated identity; conflicting item/run markers authorize a stop.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { stopFencePath, writeStopFence } from "../examples/recipes/issue-tracker/stop-fence.ts";

const itemId = "A-13";
const helper = fileURLToPath(new URL("../examples/recipes/issue-tracker/stop-fence.ts", import.meta.url));
const writerScript = `
  const { writeStopFence } = await import(process.argv[1]);
  for (let attempt = 0; ; attempt++) {
    try {
      writeStopFence(process.argv[2], { id: process.argv[3], title: 'Task', run: 13, verified: true });
      break;
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ERR_SQLITE_ERROR') || attempt === 100) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
`;

test("replayed writers preserve the first verified run binding", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-stop-fence-"));
  try {
    writeStopFence(stateDirectory, { id: itemId, title: "Task", run: 13, verified: true });
    assert.throws(
      () => writeStopFence(stateDirectory, { id: itemId, title: "Other", run: 14 }),
      /Conflicting stop fence/,
    );
    writeStopFence(stateDirectory, { id: itemId, title: "Task" });
    assert.deepEqual(JSON.parse(readFileSync(stopFencePath(stateDirectory, itemId), "utf8")), {
      id: itemId,
      title: "Task",
      run: 13,
    });
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("legacy title marker upgrades only for the validated item and title", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-stop-legacy-"));
  try {
    const path = stopFencePath(stateDirectory, itemId);
    writeFileSync(path, JSON.stringify({ title: "Task" }));
    assert.throws(
      () => writeStopFence(stateDirectory, { id: itemId, title: "Task", run: 13 }),
      /Conflicting stop fence/,
    );
    writeStopFence(stateDirectory, { id: itemId, title: "Task", run: 13, verified: true });
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { id: itemId, title: "Task", run: 13 });
    assert.throws(
      () => writeStopFence(stateDirectory, { id: itemId, title: "Different", run: 14 }),
      /Conflicting stop fence/,
    );
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("verified item/run binding survives display-title changes but rejects conflicting identity", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-stop-title-"));
  try {
    writeStopFence(stateDirectory, { id: itemId, title: "Old title", run: 13, verified: true });
    writeStopFence(stateDirectory, { id: itemId, title: "Renamed title", run: 13, verified: true });
    assert.throws(
      () => writeStopFence(stateDirectory, { id: itemId, title: "Renamed title", run: 14, verified: true }),
      /Conflicting stop fence/,
    );
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("invalid or differently bound markers are not authorization", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-stop-invalid-"));
  try {
    const path = stopFencePath(stateDirectory, itemId);
    writeFileSync(path, JSON.stringify({ id: "A-other", title: "Task", run: 13 }));
    assert.throws(
      () => writeStopFence(stateDirectory, { id: itemId, title: "Task", run: 13 }),
      /Conflicting stop fence/,
    );
    writeFileSync(path, JSON.stringify({ id: itemId, title: "Task", run: 12 }));
    assert.throws(
      () => writeStopFence(stateDirectory, { id: itemId, title: "Task", run: 13 }),
      /Conflicting stop fence/,
    );
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("separate concurrent writers both replay the verified binding", { timeout: 5000 }, async () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-stop-process-race-"));
  const writers = [0, 1].map(() =>
    spawn(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--input-type=module",
        "-e",
        writerScript,
        helper,
        stateDirectory,
        itemId,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    ),
  );
  try {
    const results = await Promise.all(
      writers.map(
        (writer) =>
          new Promise<void>((resolve, reject) => {
            let stderr = "";
            writer.stderr.setEncoding("utf8").on("data", (part: string) => (stderr += part));
            writer.once("error", reject);
            writer.once("exit", (code) =>
              code === 0 ? resolve() : reject(new Error(stderr || `writer exited ${code}`)),
            );
          }),
      ),
    );
    assert.equal(results.length, 2);
    assert.deepEqual(JSON.parse(readFileSync(stopFencePath(stateDirectory, itemId), "utf8")), {
      id: itemId,
      title: "Task",
      run: 13,
    });
  } finally {
    for (const writer of writers) if (writer.exitCode === null) writer.kill();
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});

test("same-process replays preserve the verified binding", async () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "issue-stop-race-"));
  try {
    const results = await Promise.allSettled([
      Promise.resolve().then(() =>
        writeStopFence(stateDirectory, { id: itemId, title: "Task", run: 13, verified: true }),
      ),
      Promise.resolve().then(() =>
        writeStopFence(stateDirectory, { id: itemId, title: "Task", run: 13, verified: true }),
      ),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
    assert.deepEqual(JSON.parse(readFileSync(stopFencePath(stateDirectory, itemId), "utf8")), {
      id: itemId,
      title: "Task",
      run: 13,
    });
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});
