// Failure mode: a disconnected or replaced cmux window is mistaken for a closed alignment tab.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { alignmentSurfaceDisappeared } from "../examples/recipes/issue-tracker/alignment-surface.ts";

test("hangup pauses only when the original window is reachable and the exact surface is absent", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "alignment-close-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const surface = { window: "window-1", workspace: "workspace-1", id: "original" };
  for (const [mode, expected] of [
    ["missing", true],
    ["present", false],
    ["changed", false],
    ["unreachable", false],
    ["malformed", false],
  ] as const) {
    const command = join(dir, mode);
    writeFileSync(
      command,
      `#!${process.execPath}\nconst mode=${JSON.stringify(mode)}; const args=process.argv.slice(2); if(mode==='unreachable') process.exit(1); console.log(JSON.stringify(args.includes('list-windows')?[{id:mode==='changed'?'other':'window-1'}]:args.includes('list-workspaces')?{workspaces:[mode==='malformed'?{}:{id:'workspace-1'}]}:{panes:[{surface_ids:[mode==='present'?'original':'replacement']}]}));`,
      { mode: 0o700 },
    );
    assert.equal(alignmentSurfaceDisappeared(command, surface), expected, mode);
  }
});
