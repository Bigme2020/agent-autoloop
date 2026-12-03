// Failure modes: an unsafe launcher starts work despite a failed identity or protected-path preflight.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { preflight } from "../examples/recipes/issue-tracker/launcher-preflight.ts";

test("preflight rejects missing launchers, same identity and writable protected paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "launcher-preflight-"));
  try {
    const launcher = join(dir, "launcher");
    assert.throws(() => preflight(launcher, "alignment", dir, [dir]));
    writeFileSync(
      launcher,
      `#!${process.execPath}\nconst {spawnSync}=require('node:child_process'); const r=spawnSync(process.argv[4],process.argv.slice(5),{stdio:'inherit'}); process.exit(r.status ?? 1);\n`,
      { mode: 0o700 },
    );
    assert.throws(() => preflight(launcher, "alignment", dir, [dir]), /isolation preflight/);
    writeFileSync(
      launcher,
      `#!${process.execPath}\nconsole.log(JSON.stringify({uid:${(process.getuid?.() ?? 0) + 1},writable:[]}));\n`,
      { mode: 0o700 },
    );
    assert.doesNotThrow(() => preflight(launcher, "check", dir, [dir]));
    chmodSync(launcher, 0o777);
    assert.throws(() => preflight(launcher, "alignment", dir, [dir]), /Untrusted launcher/);
    chmodSync(launcher, 0o700);
    for (const phase of ["alignment", "development", "check"] as const) {
      for (const path of ["git-metadata", "receiver-state", "snapshot"]) {
        writeFileSync(
          launcher,
          `#!${process.execPath}\nconsole.log(JSON.stringify({uid:${(process.getuid?.() ?? 0) + 1},writable:[${JSON.stringify(path)}]}));\n`,
          { mode: 0o700 },
        );
        assert.throws(() => preflight(launcher, phase, dir, [path]), /isolation preflight/);
      }
    }
    for (const result of [
      { uid: process.getuid?.(), writable: [] },
      { uid: (process.getuid?.() ?? 0) + 1, writable: [dir] },
      { uid: "invalid", writable: [] },
    ]) {
      writeFileSync(launcher, `#!${process.execPath}\nconsole.log(${JSON.stringify(JSON.stringify(result))});\n`, {
        mode: 0o700,
      });
      assert.throws(() => preflight(launcher, "alignment", dir, [dir]));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
