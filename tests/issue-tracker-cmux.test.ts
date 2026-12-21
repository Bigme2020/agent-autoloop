// Failure mode: reusing B drops the protected reopen command from the entry recorded for manual continuation.
// Failure modes: cmux creates a workspace but acknowledges it in plain text, retry steals focus or duplicates entries, reopening loses its Pi session, a naturally exited B leaves a stale surface, an uncertain B creation is duplicated, or browser tabs and legacy markers block safe recovery.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { alignmentEntry, developmentEntry } from "../examples/recipes/issue-tracker/cmux.ts";

test("an uncertain development creation is recovered without creating a second tab", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-cmux-pending-"));
  try {
    const command = join(dir, "cmux"),
      state = join(dir, "fake.json");
    writeFileSync(state, JSON.stringify({ surfaces: ["a"], calls: [], failSpawn: true }));
    writeFileSync(
      command,
      `#!${process.execPath}
const fs=require('node:fs'); const p=${JSON.stringify(state)}; const s=JSON.parse(fs.readFileSync(p)); const a=process.argv.slice(2); s.calls.push(a); let out={};
if(a.includes('list-windows')) out=[{id:'w'}];
else if(a.includes('list-workspaces')) out={workspaces:[{id:'ws'}]};
else if(a.includes('list-panes')) out={panes:[{id:'p'}]};
else if(a.includes('list-pane-surfaces')) out={surfaces:s.surfaces.map(id=>({id,type:id==='browser'?'browser':'terminal'}))};
else if(a.includes('new-surface')) {s.surfaces.push('b'); s.text=a[a.indexOf('--command')+1]; if(s.failSpawn){s.failSpawn=false;fs.writeFileSync(p,JSON.stringify(s));process.exit(1)} out={surface_id:'b'}}
else if(a.includes('read-screen')) {if(a.includes('browser') || (s.unreadable && a.includes(s.unreadable))) {fs.writeFileSync(p,JSON.stringify(s));process.exit(1)} out={text:a.includes('b')?(s.text.match(/agent-autoloop:[0-9a-f-]+/)||[])[0]:''}}
else if(a.includes('rename-tab') && s.failRename){s.failRename=false;fs.writeFileSync(p,JSON.stringify(s));process.exit(1)}
fs.writeFileSync(p,JSON.stringify(s)); console.log(JSON.stringify(out));`,
      { mode: 0o700 },
    );
    const entry = { window: "w", workspace: "ws", surface: "a", session: "a-session" };
    const open = () => developmentEntry(command, dir, "ABC-1", entry, dir, "b-session", "reopen-b");
    assert.throws(open);
    const added = JSON.parse(readFileSync(state, "utf8"));
    added.surfaces.push("browser", "unreadable");
    added.unreadable = "unreadable";
    writeFileSync(state, JSON.stringify(added));
    assert.throws(open, /creation pending/);
    added.surfaces.pop();
    delete added.unreadable;
    writeFileSync(state, JSON.stringify(added));
    const recovered = open();
    assert.equal(recovered.surface, "b");
    assert.deepEqual(open(), recovered);
    assert.equal(
      JSON.parse(readFileSync(state, "utf8")).calls.filter((a: string[]) => a.includes("new-surface")).length,
      1,
    );
    writeFileSync(state, JSON.stringify({ surfaces: ["a"], calls: [], failRename: true }));
    const renameRetry = () => developmentEntry(command, dir, "ABC-2", entry, dir, "b-session", "reopen-b");
    assert.throws(renameRetry);
    assert.equal(renameRetry().surface, "b");
    const savedPath = join(dir, `${createHash("sha256").update("ABC-2").digest("hex")}.development.json`);
    writeFileSync(`${savedPath}.pending`, readFileSync(savedPath));
    assert.equal(renameRetry().surface, "b");
    assert.throws(() => readFileSync(`${savedPath}.pending`), { code: "ENOENT" });
    assert.equal(
      JSON.parse(readFileSync(state, "utf8")).calls.filter((a: string[]) => a.includes("new-surface")).length,
      1,
    );
    writeFileSync(state, JSON.stringify({ surfaces: ["a"], calls: [], failSpawn: true }));
    const unknown = () => developmentEntry(command, dir, "ABC-3", entry, dir, "b-session", "reopen-b");
    assert.throws(unknown);
    const fake = JSON.parse(readFileSync(state, "utf8"));
    fake.text = "";
    writeFileSync(state, JSON.stringify(fake));
    assert.throws(unknown, /creation pending/);
    assert.equal(
      JSON.parse(readFileSync(state, "utf8")).calls.filter((a: string[]) => a.includes("new-surface")).length,
      1,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy pending creation remains blocked when the saved original workspace is absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-cmux-legacy-"));
  try {
    const command = join(dir, "cmux"),
      state = join(dir, "fake.json");
    writeFileSync(state, JSON.stringify({ workspaces: ["old", "new"], calls: [] }));
    writeFileSync(
      command,
      `#!${process.execPath}
const fs=require('node:fs'); const p=${JSON.stringify(state)}; const s=JSON.parse(fs.readFileSync(p)); const a=process.argv.slice(2); s.calls.push(a); fs.writeFileSync(p,JSON.stringify(s)); if(s.fail && a.includes(s.fail)) process.exit(1); let out={}; if(a.includes('list-windows')) out=[{id:'w'}]; else if(a.includes('list-workspaces')) out={workspaces:s.workspaces.map(id=>({id}))}; else if(a.includes('list-panes')) out={panes:[{id:'p'}]}; else if(a.includes('list-pane-surfaces')) out={surfaces:[{id:'existing-b',type:'terminal'}]}; else if(a.includes('new-surface')) out={surface_id:'b-new'}; console.log(JSON.stringify(out));`,
      { mode: 0o700 },
    );
    const entry = { window: "w", workspace: "new", surface: "a", session: "a-session" };
    const path = join(dir, `${createHash("sha256").update("ABC-1").digest("hex")}.development.json`);
    writeFileSync(
      path,
      JSON.stringify({ ...entry, workspace: "old", surface: "b-old", session: "b-session", openCommand: "resume" }),
    );
    writeFileSync(`${path}.pending`, "creating");
    const open = () => developmentEntry(command, dir, "ABC-1", entry, dir, "b-session", "resume");
    assert.throws(open, /creation pending/);
    let fake = JSON.parse(readFileSync(state, "utf8"));
    fake.fail = "list-workspaces";
    writeFileSync(state, JSON.stringify(fake));
    assert.throws(open, /cmux unavailable/);
    fake = JSON.parse(readFileSync(state, "utf8"));
    delete fake.fail;
    fake.workspaces = ["new"];
    writeFileSync(state, JSON.stringify(fake));
    assert.throws(open, /creation pending/);
    assert.equal(readFileSync(`${path}.pending`, "utf8"), "creating");
    assert.equal(
      JSON.parse(readFileSync(state, "utf8")).calls.filter((a: string[]) => a.includes("new-surface")).length,
      0,
    );
    rmSync(path);
    assert.throws(open, /creation pending/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a closed development surface is replaced only after its original workspace is verified", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-cmux-resume-"));
  try {
    const command = join(dir, "cmux"),
      state = join(dir, "state.json");
    writeFileSync(state, JSON.stringify({ surfaces: ["b-old"], calls: [] }));
    writeFileSync(
      command,
      `#!${process.execPath}\nconst fs=require('node:fs'); const p=${JSON.stringify(state)}; const s=JSON.parse(fs.readFileSync(p)); const a=process.argv.slice(2); s.calls.push(a); fs.writeFileSync(p,JSON.stringify(s)); if(s.fail && a.includes(s.fail)) process.exit(1); let out={}; if(a.includes('list-panes')) out={panes:[{id:'pane-1'}]}; if(a.includes('list-pane-surfaces')) out={surfaces:s.surfaces.map(id=>({id}))}; if(a.includes('new-surface')) out={surface_id:'b-new'}; console.log(JSON.stringify(out));`,
      { mode: 0o700 },
    );
    const entry = { window: "window-1", workspace: "workspace-1", surface: "a", session: "a-session" };
    const path = join(dir, `${createHash("sha256").update("ABC-1").digest("hex")}.development.json`);
    writeFileSync(path, JSON.stringify({ ...entry, surface: "b-old", session: "b-session", openCommand: "resume" }));
    const resume = () => developmentEntry(command, dir, "ABC-1", entry, dir, "b-session", "resume");
    assert.equal(resume().surface, "b-old");
    let fake = JSON.parse(readFileSync(state, "utf8"));
    fake.surfaces = [];
    fake.fail = "list-panes";
    writeFileSync(state, JSON.stringify(fake));
    assert.throws(resume, /cmux unavailable/);
    fake = JSON.parse(readFileSync(state, "utf8"));
    assert.equal(fake.calls.filter((a: string[]) => a.includes("new-surface")).length, 0);
    delete fake.fail;
    writeFileSync(state, JSON.stringify(fake));
    const replaced = resume();
    assert.equal(replaced.surface, "b-new");
    assert.equal(replaced.session, "b-session");
    fake = JSON.parse(readFileSync(state, "utf8"));
    const created = fake.calls.filter((a: string[]) => a.includes("new-surface"));
    assert.equal(created.length, 1);
    assert.equal(created[0][created[0].indexOf("--cwd") + 1], dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("development tab displays its bound reopen command in the background", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-cmux-b-"));
  try {
    const command = join(dir, "cmux"),
      log = join(dir, "calls.json");
    writeFileSync(
      command,
      `#!${process.execPath}\nconst fs=require('node:fs'); const a=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n'); console.log(JSON.stringify(a.includes('new-surface')?{surface_id:'b-surface'}:a.includes('list-panes')?{panes:[{id:'pane'}]}:a.includes('list-pane-surfaces')?{surfaces:[]}:{}));`,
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
      `#!${process.execPath}\nimport fs from 'node:fs'; const p=process.env.FAKE_CMUX_STATE; const s=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)): {workspaces:[],calls:[],count:0}; const a=process.argv.slice(2); s.calls.push(a); let out={}; if(a.includes('workspace-group')) out={group:{id:'group-1'}}; else if(a.includes('list-windows')) out=[{id:'window-1',key:true}]; else if(a.includes('list-workspaces')) {out={workspaces:s.publishDelay>0?s.workspaces.slice(0,-1):s.workspaces}; s.publishDelay--;} else if(a.includes('new-workspace')) {const id='workspace-'+(++s.count); s.workspaces.push({id,description:a[a.indexOf('--description')+1]}); s.publishDelay=7; out='OK workspace:'+s.count;} else if(a.includes('list-panes')) {if(!s.workspaces.some(w=>w.id===a[a.indexOf('--workspace')+1])) {fs.writeFileSync(p,JSON.stringify(s));process.exit(1)} out={panes:[{id:'pane-1'},{id:'pane-2'}]};} else if(a.includes('list-pane-surfaces')) out={surfaces:s.closed?(a[a.indexOf('--pane')+1]==='pane-1'?[{id:'unrelated',title:'other'}]:[]):a[a.indexOf('--pane')+1]==='pane-1'?[{id:'other',title:'other'}]:[{id:'surface-1',title:'A · 需求对齐'}]}; else if(a.includes('new-surface')) out={surface_id:'replacement'}; else if(a.includes('read-screen')) out={text:a[a.indexOf('--surface')+1]==='other'?'resume-session':'unrelated'}; else if(a.includes('ping')) out={}; fs.writeFileSync(p,JSON.stringify(s)); console.log(typeof out==='string'?out:JSON.stringify(out));`,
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
