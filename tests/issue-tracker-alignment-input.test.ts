// Failure modes: Pi cannot read protected input, the restricted account can replace it, or a completed round closes its workspace.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { stageAlignmentInput } from "../examples/recipes/issue-tracker/alignment-input.ts";
import { runInTerminal } from "../examples/recipes/issue-tracker/run-in-terminal.ts";

const launcher = process.env.ISSUE_TRACKER_TEST_LAUNCHER;
test("Pi can read the inherited owner-only materials without reopening their path", { skip: !launcher }, () => {
  if (!launcher) throw new Error("Missing fixture launcher");
  const source = mkdtempSync(join(tmpdir(), "alignment-descriptor-"));
  const material = join(source, "materials.json");
  const fixture = '{"description":"fixture data"}';
  const extension = new URL("../examples/recipes/issue-tracker/material-input-extension.ts", import.meta.url).href;
  writeFileSync(material, fixture, { mode: 0o600 });
  const fd = openSync(material, "r");
  try {
    const result = spawnSync(
      launcher,
      [
        "alignment",
        process.execPath,
        "--input-type=module",
        "-e",
        `
        import assert from 'node:assert/strict';
        import {readFileSync} from 'node:fs';
        assert.throws(() => readFileSync('/dev/fd/3'), {code: 'EACCES'});
        const extension = await import(${JSON.stringify(extension)});
        let handler;
        extension.default({ on(_name, fn) { handler = fn; } });
        const event = { toolName: 'read', input: { path: '/dev/fd/3' }, isError: true };
        const expected = { content: [{ type: 'text', text: ${JSON.stringify(fixture)} }], isError: false };
        assert.deepEqual(handler?.(event), expected);
        assert.deepEqual(handler(event), expected);
        assert.equal(handler({ ...event, input: { path: '/dev/fd/1' } }), undefined);
        assert.equal(handler({ ...event, input: { path: '/dev/fd/4' } }), undefined);
        assert.equal(handler({ ...event, toolName: 'edit' }), undefined);
      `,
      ],
      { stdio: ["ignore", "pipe", "pipe", fd, "pipe"], encoding: "utf8", timeout: 5000 },
    );
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  } finally {
    closeSync(fd);
    rmSync(source, { recursive: true, force: true });
  }
});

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
test(
  "a finished round leaves its workspace in the cmux group",
  { skip: !cmux || !launcher, timeout: 30_000 },
  async () => {
    if (!cmux || !launcher) throw new Error("Missing fixture commands");
    const call = (...args: string[]) => {
      const result = spawnSync(cmux, ["--json", "--id-format", "uuids", ...args], { encoding: "utf8", timeout: 5000 });
      assert.equal(result.status, 0, result.error?.message ?? result.stderr);
      return result.stdout;
    };
    const fixture = mkdtempSync(join(tmpdir(), "alignment-sidebar-"));
    const itemId = `autoloop-sidebar-${randomUUID()}`;
    const window = JSON.parse(call("list-windows"))[0].id;
    const { group } = JSON.parse(call("workspace-group", "create", "--window", window, "--name", itemId));
    let workspace: string | undefined;
    try {
      call(
        "new-workspace",
        "--window",
        window,
        "--group",
        group.id,
        "--description",
        itemId,
        "--cwd",
        fixture,
        "--focus",
        "false",
        "--command",
        "printf fixture-ready",
      );
      const listGroup = () =>
        JSON.parse(call("workspace-group", "list", "--window", window)).groups.find(
          (row: { id: string }) => row.id === group.id,
        );
      const { workspaces } = JSON.parse(call("list-workspaces", "--window", window));
      workspace = workspaces.find((row: { description: string }) => row.description === itemId)?.id;
      assert.ok(workspace);
      assert.ok(listGroup().member_workspace_ids.includes(workspace));
      const { panes } = JSON.parse(call("list-panes", "--window", window, "--workspace", workspace));
      const transcript = JSON.stringify({ kind: "completed", text: "请确认工作项分工" });
      assert.equal(
        await runInTerminal({
          command: cmux,
          path: join(fixture, "launch.json"),
          cwd: "/private/tmp",
          launcher,
          args: [
            "alignment",
            process.execPath,
            "-e",
            `require('node:fs').writeSync(4, ${JSON.stringify(transcript + "\n")})`,
          ],
          material: "{}",
          identity: { itemId, stage: "alignment", round: "fixture", session: "fixture" },
          entry: { window, workspace, surface: panes[0].selected_surface_id },
        }),
        "请确认工作项分工",
      );
      await delay(1500);
      assert.ok(listGroup().member_workspace_ids.includes(workspace), "The workspace vanished after the round ended");
    } finally {
      if (workspace)
        spawnSync(cmux, ["close-workspace", "--force", "--window", window, "--workspace", workspace], {
          timeout: 5000,
        });
      spawnSync(cmux, ["workspace-group", "ungroup", group.id, "--remove-generated-anchor", "--window", window], {
        timeout: 5000,
      });
      rmSync(fixture, { recursive: true, force: true });
    }
  },
);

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
