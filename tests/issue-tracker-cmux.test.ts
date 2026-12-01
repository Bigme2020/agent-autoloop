// Failure modes: retry steals focus, creates duplicate entries, or a reopened workspace loses its Pi session.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { alignmentEntry } from "../examples/recipes/issue-tracker/cmux.ts";

test("background entry is reused and a closed workspace resumes the same session", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-cmux-"));
  try {
    const cmd = join(dir, "cmux"),
      state = join(dir, "fake.json");
    writeFileSync(
      cmd,
      `#!${process.execPath}\nimport fs from 'node:fs'; const p=process.env.FAKE_CMUX_STATE; const s=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)): {workspaces:[],calls:[],count:0}; const a=process.argv.slice(2); s.calls.push(a); let out={}; if(a.includes('workspace-group')) out={group:{id:'group-1'}}; else if(a.includes('list-workspaces')) out={workspaces:s.workspaces}; else if(a.includes('new-workspace')) {const id='workspace-'+(++s.count); s.workspaces.push({id}); out={workspace_id:id};} else if(a.includes('list-pane-surfaces')) out={surfaces:[{id:'surface-1',title:'A · 需求对齐'}]}; else if(a.includes('ping')) out={}; fs.writeFileSync(p,JSON.stringify(s)); console.log(JSON.stringify(out));`,
      { mode: 0o700 },
    );
    const before = process.env.FAKE_CMUX_STATE;
    process.env.FAKE_CMUX_STATE = state;
    try {
      const first = alignmentEntry({
        command: cmd,
        stateDir: dir,
        itemId: "ABC-1",
        title: "Title\u001b[31m",
        cwd: dir,
      });
      const again = alignmentEntry({ command: cmd, stateDir: dir, itemId: "ABC-1", title: "New title", cwd: dir });
      assert.deepEqual(again, first);
      const fake = JSON.parse(readFileSync(state, "utf8"));
      assert.equal(fake.calls.filter((a: string[]) => a.includes("new-workspace")).length, 1);
      assert.ok(fake.calls.find((a: string[]) => a.includes("new-workspace")).includes("false"));
      assert.ok(!fake.calls.flat().some((x: string) => x.includes("\u001b")));
      fake.workspaces = [];
      writeFileSync(state, JSON.stringify(fake));
      const reopened = alignmentEntry({ command: cmd, stateDir: dir, itemId: "ABC-1", title: "New title", cwd: dir });
      assert.notEqual(reopened.workspace, first.workspace);
      assert.equal(reopened.session, first.session);
    } finally {
      if (before === undefined) delete process.env.FAKE_CMUX_STATE;
      else process.env.FAKE_CMUX_STATE = before;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
