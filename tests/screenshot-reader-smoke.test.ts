// Failure modes: the documented smoke check misses changed bytes or treats a hung reader as an expected rejection.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { screenshotReaderFixture } from "./screenshot-reader-fixture.ts";

const smoke = fileURLToPath(new URL("../examples/recipes/issue-tracker/test-screenshot-reader.sh", import.meta.url));

test("native reader passes its documented smoke check", () => {
  const fixture = screenshotReaderFixture();
  try {
    execFileSync("sh", [smoke, fixture.reader], { timeout: 30000 });
  } finally {
    fixture.cleanup();
  }
});

test("smoke check rejects changed bytes and a reader that hangs on rejected input", () => {
  const fixture = screenshotReaderFixture();
  const dir = mkdtempSync(join(tmpdir(), "reader-smoke-"));
  try {
    for (const [name, body, diagnostic] of [
      ["newline", `"${fixture.reader}" "$@" && printf '\\n'`, "reader returned different bytes for sub/image"],
      [
        "hang",
        `case "$2" in ../*) exec sleep 30;; esac\nexec "${fixture.reader}" "$@"`,
        "unexpected reader status for ../out/secret: 124",
      ],
    ]) {
      const reader = join(dir, name);
      writeFileSync(reader, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      const result = spawnSync("sh", [smoke, reader], { timeout: 15000 });
      assert.equal(result.status, 1, name);
      assert.equal(result.error, undefined, `${name} smoke check must terminate itself`);
      assert.match(`${result.stdout}${result.stderr}`, new RegExp(diagnostic), name);
    }
  } finally {
    fixture.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
