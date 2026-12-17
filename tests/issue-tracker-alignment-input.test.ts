// Failure mode: a terminal launch can read protected materials only by making them writable by Pi.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stageAlignmentInput } from "../examples/recipes/issue-tracker/alignment-input.ts";

const launcher = process.env.ISSUE_TRACKER_TEST_LAUNCHER;
test("the restricted launcher can open the staged input without replacing it", { skip: !launcher }, () => {
  if (!launcher) throw new Error("Missing fixture launcher");
  const source = mkdtempSync(join(tmpdir(), "alignment-source-"));
  try {
    const original = join(source, "materials.json");
    writeFileSync(original, '{"example":"test fixture"}', { mode: 0o600 });
    const staged = stageAlignmentInput(original, "_autoloop_run");
    try {
      const result = spawnSync(
        launcher,
        [
          "alignment",
          "/bin/sh",
          "-c",
          'exec 3<"$1"; if (printf bad >"$1") 2>/dev/null || /bin/rm "$1" 2>/dev/null; then exit 42; fi; /bin/cat <&3',
          "sh",
          staged.path,
        ],
        { encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, '{"example":"test fixture"}');
    } finally {
      staged.remove();
      assert.equal(existsSync(staged.path), false);
    }
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

const cmux = process.env.ISSUE_TRACKER_TEST_CMUX;
test("cmux delivers protected input through FD 3 on its terminal surface", { skip: !cmux || !launcher }, async () => {
  if (!cmux || !launcher) throw new Error("Missing fixture commands");
  const call = (...args: string[]) => {
    const result = spawnSync(cmux, ["--json", "--id-format", "uuids", ...args], { encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const label = `autoloop-alignment-input-${randomUUID()}`;
  const source = mkdtempSync(join(tmpdir(), "alignment-source-"));
  const findWorkspace = () =>
    JSON.parse(call("list-workspaces")).workspaces.find((row: { description: string }) => row.description === label)
      ?.id;
  const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  try {
    const original = join(source, "materials.json");
    writeFileSync(original, "fixture-result=protected-fixture-value\n", { mode: 0o600 });
    const staged = stageAlignmentInput(original, "_autoloop_run");
    try {
      const fixture =
        'test "$(/usr/bin/id -u)" = 561 && test "$PWD" = /private/tmp && exec 3<"$1" && test -t 0 && test -t 1 && /bin/cat <&3 && /bin/sleep 10';
      call(
        "new-workspace",
        "--name",
        label,
        "--description",
        label,
        "--cwd",
        "/private/tmp",
        "--focus",
        "false",
        "--command",
        "printf fixture-ready",
      );
      let workspace: string | undefined;
      for (let attempt = 0; attempt < 20 && !workspace; attempt++) {
        workspace = findWorkspace();
        if (!workspace) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(workspace);
      const { panes } = JSON.parse(call("list-panes", "--workspace", workspace));
      const surface = panes[0].selected_surface_id;
      let ready = false;
      for (let attempt = 0; attempt < 30 && !ready; attempt++) {
        const { text } = JSON.parse(call("read-screen", "--workspace", workspace, "--surface", surface));
        ready = /^fixture-ready/m.test(text);
        if (!ready) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(ready);
      call(
        "respawn-pane",
        "--workspace",
        workspace,
        "--surface",
        surface,
        "--command",
        [launcher, "alignment", "/bin/sh", "-c", fixture, "sh", staged.path].map(quote).join(" "),
      );
      let observed = false;
      let screen = "";
      for (let attempt = 0; attempt < 30 && !observed; attempt++) {
        const { text } = JSON.parse(
          call("read-screen", "--workspace", workspace, "--surface", surface, "--scrollback"),
        );
        screen = text;
        observed = /^fixture-result=protected-fixture-value\s*$/m.test(text);
        if (!observed) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(observed, `Missing protected input from the terminal fixture\n${screen}`);
    } finally {
      staged.remove();
    }
  } finally {
    rmSync(source, { recursive: true, force: true });
    const workspace = findWorkspace();
    if (workspace) call("close-workspace", "--force", "--workspace", workspace);
  }
});
