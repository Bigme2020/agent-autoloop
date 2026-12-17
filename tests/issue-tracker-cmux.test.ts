// Failure modes: cmux creates a workspace but acknowledges it in plain text, retry steals focus or duplicates entries, or reopening loses its Pi session.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { alignmentEntry, developmentEntry } from "../examples/recipes/issue-tracker/cmux.ts";

test("development tab displays its bound reopen command in the background", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-cmux-b-"));
  try {
    const command = join(dir, "cmux"),
      log = join(dir, "calls.json");
    writeFileSync(
      command,
      `#!${process.execPath}\nconst fs=require('node:fs'); const a=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n'); console.log(JSON.stringify(a.includes('new-surface')?{surface_id:'b-surface'}:{}));`,
      { mode: 0o700 },
    );
    const entry = { workspace: "workspace-1", window: "window-1", surface: "a-surface", session: "a-session" };
    developmentEntry(command, dir, "ABC-1", entry, dir, "b-session", "reopen-b-session");
    const calls = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const created = calls.find((args: string[]) => args.includes("new-surface"));
    assert.equal(created[created.indexOf("--workspace") + 1], "workspace-1");
    assert.equal(created[created.indexOf("--focus") + 1], "false");
    assert.match(created[created.indexOf("--command") + 1], /reopen-b-session/);
    const statePath = join(dir, `${createHash("sha256").update("ABC-1").digest("hex")}.development.json`);
    writeFileSync(statePath, JSON.stringify({ ...entry, surface: "old-blank", session: "b-session" }));
    const replacement = developmentEntry(command, dir, "ABC-1", entry, dir, "b-session", "reopen-b-session");
    assert.equal(replacement.surface, "b-surface");
    assert.equal(replacement.session, "b-session");
    assert.equal(
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((args: string[]) => args.includes("new-surface")).length,
      2,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("background entry is reused and a closed workspace resumes the same session", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-cmux-"));
  try {
    const cmd = join(dir, "cmux"),
      state = join(dir, "fake.json");
    writeFileSync(
      cmd,
      `#!${process.execPath}\nimport fs from 'node:fs'; const p=process.env.FAKE_CMUX_STATE; const s=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)): {workspaces:[],calls:[],count:0}; const a=process.argv.slice(2); s.calls.push(a); let out={}; if(a.includes('workspace-group')) out={group:{id:'group-1'}}; else if(a.includes('list-windows')) out=[{id:'window-1',key:true}]; else if(a.includes('list-workspaces')) {out={workspaces:s.publishDelay>0?s.workspaces.slice(0,-1):s.workspaces}; s.publishDelay--;} else if(a.includes('new-workspace')) {const id='workspace-'+(++s.count); s.workspaces.push({id,description:a[a.indexOf('--description')+1]}); s.publishDelay=7; out='OK workspace:'+s.count;} else if(a.includes('list-panes')) out={panes:[{id:'pane-1'},{id:'pane-2'}]}; else if(a.includes('list-pane-surfaces')) out={surfaces:s.closed?[{id:'unrelated',title:'other'}]:a[a.indexOf('--pane')+1]==='pane-1'?[{id:'other',title:'other'}]:[{id:'surface-1',title:'A · 需求对齐'}]}; else if(a.includes('new-surface')) out={surface_id:'replacement'}; else if(a.includes('read-screen')) out={text:a[a.indexOf('--surface')+1]==='other'?'resume-session':'unrelated'}; else if(a.includes('ping')) out={}; fs.writeFileSync(p,JSON.stringify(s)); console.log(typeof out==='string'?out:JSON.stringify(out));`,
      { mode: 0o700 },
    );
    const before = process.env.FAKE_CMUX_STATE;
    process.env.FAKE_CMUX_STATE = state;
    try {
      const open = () =>
        alignmentEntry({
          command: cmd,
          stateDir: dir,
          itemId: "ABC-1",
          title: "Title\u001b[31m",
          cwd: dir,
          openCommand: "resume-session",
        });
      assert.throws(open, /awaiting cmux workspace/);
      assert.throws(open, /awaiting cmux workspace/);
      const first = open();
      unlinkSync(join(dir, `${createHash("sha256").update("ABC-1").digest("hex")}.cmux.json`));
      const again = alignmentEntry({
        command: cmd,
        stateDir: dir,
        itemId: "ABC-1",
        title: "New title",
        cwd: dir,
        openCommand: "resume-session",
      });
      assert.deepEqual(again, first);
      const fake = JSON.parse(readFileSync(state, "utf8"));
      assert.equal(fake.calls.filter((a: string[]) => a.includes("new-workspace")).length, 1);
      assert.ok(fake.calls.some((a: string[]) => a.includes("list-pane-surfaces") && a.includes("pane-2")));
      assert.ok(fake.calls.find((a: string[]) => a.includes("new-workspace")).includes("false"));
      assert.ok(!fake.calls.flat().some((x: string) => x.includes("\u001b")));
      fake.closed = true;
      writeFileSync(state, JSON.stringify(fake));
      const replacement = alignmentEntry({
        command: cmd,
        stateDir: dir,
        itemId: "ABC-1",
        title: "New title",
        cwd: dir,
        openCommand: "resume-session",
      });
      assert.equal(replacement.surface, "replacement");
      assert.equal(replacement.session, first.session);
      const development = developmentEntry(cmd, dir, "ABC-1", first, dir, "b-session", "old-b-route");
      fake.closed = false;
      fake.workspaces = [];
      writeFileSync(state, JSON.stringify(fake));
      assert.throws(
        () =>
          alignmentEntry({
            command: cmd,
            stateDir: dir,
            itemId: "ABC-1",
            title: "New title",
            cwd: dir,
            openCommand: "resume-session",
          }),
        /awaiting cmux workspace/,
      );
      assert.throws(open, /awaiting cmux workspace/);
      const reopened = alignmentEntry({
        command: cmd,
        stateDir: dir,
        itemId: "ABC-1",
        title: "New title",
        cwd: dir,
        openCommand: "resume-session",
      });
      assert.notEqual(reopened.workspace, first.workspace);
      assert.equal(reopened.session, first.session);
      const resumed = developmentEntry(cmd, dir, "ABC-1", reopened, dir, development.session, "new-b-route");
      assert.equal(resumed.workspace, reopened.workspace);
      assert.equal(resumed.session, development.session);
      const finalState = JSON.parse(readFileSync(state, "utf8"));
      const newSurface = finalState.calls.filter((a: string[]) => a.includes("new-surface")).at(-1);
      assert.equal(newSurface[newSurface.indexOf("--workspace") + 1], reopened.workspace);
      assert.match(newSurface[newSurface.indexOf("--command") + 1], /new-b-route/);
    } finally {
      if (before === undefined) delete process.env.FAKE_CMUX_STATE;
      else process.env.FAKE_CMUX_STATE = before;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspace create can retry when the cmux executable disappears before spawn", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-cmux-precall-"));
  const command = join(dir, "cmux");
  try {
    writeFileSync(
      command,
      `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('workspace-group')) {
  fs.unlinkSync(process.argv[1]);
  console.log(JSON.stringify({group:{id:'group-1'}}));
} else if (args.includes('list-windows')) console.log(JSON.stringify([{id:'window-1',key:true}]));
else console.log(JSON.stringify({workspaces:[]}));
`,
      { mode: 0o700 },
    );
    assert.throws(
      () =>
        alignmentEntry({ command, stateDir: dir, itemId: "ABC-1", title: "Title", cwd: dir, openCommand: "resume" }),
      /cmux unavailable/,
    );
    assert.throws(
      () => readFileSync(join(dir, `${createHash("sha256").update("ABC-1").digest("hex")}.cmux.json.pending`)),
      { code: "ENOENT" },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
