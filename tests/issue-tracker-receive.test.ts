// Failure modes: analysis creates a worktree before the project is confirmed; an unclaimed, stale, or reassigned item creates a worktree; retries lose changes; the launcher receives an unprepared worktree.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { workspaceStateDir } from "../examples/recipes/issue-tracker/workspace.ts";
import { IneligibleItem, inspectWorkItem, receive } from "../examples/recipes/issue-tracker/receive.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";

test("confirmed loss on a relevant ancestor stops the child; unreadable detail stays recoverable", async () => {
  const root: WorkItem & { treeVersion: number } = {
    id: "root",
    rootId: "root",
    parentId: null,
    title: "Root",
    type: "ITEM",
    categoryId: "avatar",
    ownerId: "me",
    collaborators: [],
    description: "requirements",
    titleDocumentUrl: null,
    status: "COMPLETED",
    deletedAt: null,
    treeVersion: 1,
  };
  const child: WorkItem = { ...root, id: "child", rootId: "root", parentId: "root", type: "TASK", status: "TODO" };
  const tracker = {
    async detail(id: string) {
      return { data: id === "root" ? root : child };
    },
    async search() {
      return {
        metadata: { page: { offset: 0, total: 1, nextOffset: null } },
        data: { items: [root], treeItems: [root, child] },
      };
    },
  };
  const context = {
    events: [
      {
        source: "issue-tracker",
        type: "issue.ready",
        detail: JSON.stringify({ id: "child", excluded: [], unassigned: [] }),
      },
    ],
    answers: [],
  };
  const config = { repo: "/unused", categoryId: "avatar", memberId: "me" };
  await assert.rejects(receive(context, config, tracker), IneligibleItem);
  await assert.rejects(
    receive(context, config, {
      ...tracker,
      async detail() {
        throw new Error("offline");
      },
    }),
    /offline/,
  );
});

test("intake rejects stale parent scope before creating a workspace", async () => {
  const home = mkdtempSync(join(tmpdir(), "issue-stale-scope-"));
  try {
    const repo = join(home, "repo");
    execFileSync("git", ["init", repo]);
    const root = {
      id: "root",
      rootId: "root",
      parentId: null,
      title: "Root",
      type: "ITEM" as const,
      categoryId: "avatar",
      ownerId: "me",
      collaborators: [],
      description: "requirements",
      status: "TODO" as const,
      deletedAt: null,
      treeVersion: 1,
    };
    let child = { ...root, id: "child", parentId: "root", type: "TASK" as const, ownerId: "other" };
    const tracker = {
      async detail(id: string) {
        return { data: id === "root" ? root : child };
      },
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: [root, child] },
        };
      },
    };
    const context = {
      events: [
        {
          source: "issue-tracker",
          type: "issue.ready",
          detail: JSON.stringify({ id: "root", excluded: [], unassigned: ["child"] }),
        },
      ],
      answers: [],
    };
    const config = { repo, categoryId: "avatar", memberId: "me" };
    await assert.rejects(receive(context, config, tracker), /scope changed/);
    child = { ...child, ownerId: "me" };
    await assert.rejects(receive(context, config, tracker), /scope changed/);
    assert.equal(existsSync(join(home, "repo-worktree-root-root")), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("analysis reads the current work item without fetching or creating a development worktree", async () => {
  const home = mkdtempSync(join(tmpdir(), "issue-analysis-"));
  try {
    const repo = join(home, "repo");
    execFileSync("git", ["init", repo]);
    const item: WorkItem & { treeVersion: number } = {
      id: "A-1",
      rootId: "A-1",
      parentId: null,
      title: "Avatar frontend",
      type: "ITEM",
      categoryId: "avatar",
      ownerId: "me",
      collaborators: [],
      description: "Implement the frontend entry",
      status: "TODO",
      deletedAt: null,
      treeVersion: 1,
    };
    const tracker = {
      async detail() {
        return { data: item };
      },
      async search() {
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [item], treeItems: [] },
        };
      },
    };
    const context = {
      events: [
        {
          source: "issue-tracker",
          type: "issue.ready",
          detail: JSON.stringify({ id: item.id, excluded: [], unassigned: [] }),
        },
      ],
      answers: [],
    };
    const inspected = await inspectWorkItem(context, { repo, categoryId: "avatar", memberId: "me" }, tracker);
    assert.equal(inspected.item.id, item.id);
    assert.equal(inspected.materials.item.description, item.description);
    assert.equal(existsSync(workspaceStateDir(repo)), false);
    assert.equal(existsSync(join(home, "repo-worktree-A-1-avatar-frontend")), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("only a claimed and freshly eligible item creates a persistent worktree", async () => {
  const home = mkdtempSync(join(tmpdir(), "issue-receive-"));
  const originalPath = process.env.PATH;
  try {
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), '#!/bin/sh\nprintf "%s" "$*" > restored\n', { mode: 0o700 });
    writeFileSync(join(bin, "osascript"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_DESKTOP_LOG"\n', { mode: 0o700 });
    process.env.FAKE_DESKTOP_LOG = join(home, "desktop.log");
    process.env.PATH = `${bin}:${originalPath}`;
    const repo = join(home, "hasaki");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    execFileSync("git", ["init", "-b", "master", repo]);
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(repo, "file"), "base");
    writeFileSync(join(repo, "package-lock.json"), "{}");
    git("add", "file", "package-lock.json");
    git("commit", "-m", "base");
    execFileSync("git", ["clone", "--bare", repo, join(home, "remote.git")]);
    git("remote", "add", "origin", join(home, "remote.git"));
    const item: WorkItem & { treeVersion: number } = {
      id: "ABC-1",
      rootId: "ABC-1",
      parentId: null,
      title: "Avatar",
      type: "ITEM",
      categoryId: "avatar",
      ownerId: "me",
      collaborators: [],
      description: "requirements",
      titleDocumentUrl: null,
      status: "TODO",
      deletedAt: null,
      treeVersion: 1,
    };
    let race = false;
    let searchRan = false;
    const tracker = {
      async detail() {
        return { data: { ...item, treeVersion: race && searchRan ? 2 : item.treeVersion } };
      },
      async search() {
        searchRan = true;
        const root = { ...item, treeVersion: race ? 2 : item.treeVersion };
        const child = {
          ...item,
          id: "ABC-2",
          parentId: item.id,
          rootId: item.id,
          type: "TASK" as const,
          treeVersion: 2,
        };
        return {
          metadata: { page: { offset: 0, total: 1, nextOffset: null } },
          data: { items: [root], treeItems: race ? [root, child] : [root] },
        };
      },
    };
    const event = {
      id: "stable",
      source: "issue-tracker",
      type: "issue.ready",
      detail: JSON.stringify({ id: item.id, title: item.title, excluded: [], unassigned: [] }),
    };
    const workspaceSetup = join(home, "setup-workspace");
    const setupLog = join(home, "setup.log");
    writeFileSync(
      workspaceSetup,
      `#!/bin/sh\nset -eu\ntest -f .git\ntest -f restored\n/bin/pwd -P >> ${JSON.stringify(setupLog)}\n`,
      { mode: 0o700 },
    );
    const config = {
      repo,
      workspaceSetup,
      categoryId: "avatar",
      memberId: "me",
      classifierModel: "fake",
      alignmentSkill: "/fake/grill/SKILL.md",
      alignmentTools: "read,bash,mcp",
      alignmentMcpConfig: "/fake/narrow.json",
      alignmentSessionDir: home,
      interactiveAlignment: false,
      developmentLauncher: join(home, "fake-launcher"),
      mcpConfig: "/fake/mcp.json",
    };
    await assert.rejects(receive({ events: [], answers: [] }, config, tracker));
    item.ownerId = "other";
    await assert.rejects(receive({ events: [event], answers: [] }, config, tracker));
    assert.equal(existsSync(join(home, "hasaki-worktree-ABC-1-avatar")), false);
    item.ownerId = "me";
    race = true;
    searchRan = false;
    await assert.rejects(receive({ events: [event], answers: [] }, config, tracker), /tree changed/i);
    assert.equal(existsSync(join(home, "hasaki-worktree-ABC-1-avatar")), false);
    race = false;
    writeFileSync(
      join(home, "fake-launcher"),
      `#!${process.execPath}\nconst fs=require('node:fs'), cp=require('node:child_process'); if(process.argv[2]==='preflight') {console.log(JSON.stringify({uid:process.getuid()+1,writable:[]})); process.exit(0);} const p=${JSON.stringify(join(home, "control.json"))}; const extra=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):{}; const r=cp.spawnSync(process.argv[3],process.argv.slice(4),{stdio:['inherit','inherit','inherit',process.argv.includes('--no-tools')?'ignore':3],env:{...process.env,...extra,FAKE_PI_LOG:${JSON.stringify(join(home, "pi.log"))}}}); process.exit(r.status ?? 1);`,
      { mode: 0o700 },
    );
    const pi = join(home, "fake-pi.mjs");
    writeFileSync(
      pi,
      `#!${process.execPath}\nimport {readFileSync,appendFileSync} from 'node:fs';\nimport extension from ${JSON.stringify(new URL("../examples/recipes/issue-tracker/receive-extension.ts", import.meta.url).href)};\nif(!process.argv.includes('rpc')) { appendFileSync(process.env.FAKE_PI_LOG,JSON.stringify(process.argv)+'\\n'); console.log(process.env.FAKE_REPAIR_EMPTY && process.argv.includes('--no-tools') ? '' : process.env.FAKE_PI_OUTPUT ?? '范围已整理\\n\\n\\x60\\x60\\x60agent-autoloop\\n{"ask":[{"key":"issue-material","title":"请确认","text":"核对范围","options":["继续","稍后"]}]}\\n\\x60\\x60\\x60'); } else { const item=JSON.parse(readFileSync(process.env.FAKE_ITEM,'utf8')); let start; extension({events:{emit(_name,r){const offset=r.args.metadata?.page.offset; const body=r.tool==='issue_tracker_search'?{metadata:{page:{offset,total:1,nextOffset:null}},data:{items:[item],treeItems:[item]}}:{data:item}; r.result=Promise.resolve({ok:true,result:{details:{mcpResult:{structuredContent:body}}}})}},on(_name,fn){start=fn}}); await start({}, {shutdown(){}}); }`,
      { mode: 0o700 },
    );
    const cmux = join(home, "cmux");
    const cmuxState = join(home, "cmux.json");
    const piLog = join(home, "pi.log");
    writeFileSync(
      cmux,
      `#!${process.execPath}\nimport fs from 'node:fs'; const p=process.env.FAKE_CMUX_STATE; const s=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):{workspaces:[],calls:[]}; const a=process.argv.slice(2); s.calls.push(a); let out={}; if(a.includes('workspace-group')) out={group:{id:'group-1'}}; else if(a.includes('list-windows')) out=[{id:'window-1',key:true}]; else if(a.includes('list-workspaces')) out={workspaces:s.workspaces}; else if(a.includes('new-workspace')) {s.workspaces=[{id:'workspace-1',description:a[a.indexOf('--description')+1]}]; out={workspace_id:'workspace-1'};} else if(a.includes('list-panes')) out={panes:[{id:'pane-1'}]}; else if(a.includes('list-pane-surfaces')) out={surfaces:[{id:'surface-1'}]}; fs.writeFileSync(p,JSON.stringify(s)); if(a.includes('notify') && process.env.FAKE_FAIL_NOTIFY) process.exit(2); console.log(a.includes('ping')?'PONG':JSON.stringify(out));`,
      { mode: 0o700 },
    );
    const contextPath = join(home, "context.json"),
      configPath = join(home, "config.json"),
      itemPath = join(home, "item.json");
    writeFileSync(contextPath, JSON.stringify({ events: [event], answers: [] }));
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(itemPath, JSON.stringify(item));
    assert.equal(existsSync(setupLog), false);
    process.env.FAKE_FAIL_NOTIFY = "1";
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
        },
      },
    );
    delete process.env.FAKE_FAIL_NOTIFY;
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /范围已整理/, run.stderr);
    const workspace = join(home, "hasaki-worktree-ABC-1-avatar");
    assert.equal(readFileSync(setupLog, "utf8").trim(), realpathSync(workspace));
    assert.equal((await receive({ events: [event], answers: [] }, config, tracker)).path, workspace);
    assert.equal(readFileSync(setupLog, "utf8").trim(), realpathSync(workspace));
    assert.match(run.stdout, /open-session\.ts/);
    assert.match(readFileSync(join(home, "desktop.log"), "utf8"), /open-session\.ts/);
    const reference = /issue-tracker-dispatch:[a-f0-9]{64}/.exec(run.stdout)?.[0];
    assert.ok(reference);
    const marker = join(workspaceStateDir(repo), `${createHash("sha256").update(item.id).digest("hex")}.stopped.json`);
    writeFileSync(marker, JSON.stringify({ id: item.id, title: item.title, run: 1, attempt: "pending" }));
    const callsBeforeStop = readFileSync(cmuxState, "utf8");
    const desktopBeforeStop = readFileSync(join(home, "desktop.log"), "utf8");
    const pendingStop = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
        },
      },
    );
    assert.match(pendingStop.stdout, /停止.*待确认/);
    assert.doesNotMatch(pendingStop.stdout, /工作项已停止/);
    assert.equal(readFileSync(cmuxState, "utf8"), callsBeforeStop);
    assert.equal(readFileSync(join(home, "desktop.log"), "utf8"), desktopBeforeStop);
    assert.equal(existsSync(`${marker}.notified`), false);
    writeFileSync(
      marker,
      JSON.stringify({ id: item.id, title: item.title, run: 1, attempt: "pending", confirmed: true }),
    );
    const confirmedStop = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
        },
      },
    );
    assert.match(confirmedStop.stdout, /工作项已停止/);
    const stopCalls: string[][] = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
    assert.ok(
      stopCalls.some((args) => args.includes("rename-workspace") && args.some((arg) => arg.includes("已停止"))),
    );
    assert.ok(existsSync(`${marker}.notified`));
    rmSync(`${marker}.notified`);
    rmSync(marker);
    writeFileSync(cmuxState, callsBeforeStop);
    writeFileSync(itemPath, JSON.stringify({ ...item, ownerId: "other" }));
    const replay = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
        },
      },
    );
    assert.equal(replay.stdout, run.stdout);
    assert.equal(readFileSync(piLog, "utf8").trim().split("\n").length, 1);
    assert.equal(
      JSON.parse(readFileSync(cmuxState, "utf8")).calls.filter((args: string[]) => args.includes("notify")).length,
      4,
    );
    const replayAgain = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
        },
      },
    );
    assert.equal(replayAgain.stdout, run.stdout);
    assert.equal(
      JSON.parse(readFileSync(cmuxState, "utf8")).calls.filter((args: string[]) => args.includes("notify")).length,
      4,
    );
    writeFileSync(contextPath, JSON.stringify({ events: [], answers: [{ about: reference, choice: 0 }] }));
    rmSync(itemPath);
    const blocked = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
        },
      },
    );
    assert.match(blocked.stdout, /open-session\.ts/);
    assert.equal(readFileSync(piLog, "utf8").trim().split("\n").length, 1);
    writeFileSync(itemPath, JSON.stringify(item));
    const resumed = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
        },
      },
    );
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.match(resumed.stdout, /范围已整理/);
    const piCalls = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(piCalls.length, 2);
    assert.equal(
      piCalls[0][piCalls[0].indexOf("--session-id") + 1],
      piCalls[1][piCalls[1].indexOf("--session-id") + 1],
    );
    const stateDir = workspaceStateDir(repo);
    const saved = JSON.parse(
      readFileSync(join(stateDir, `${createHash("sha256").update("ABC-1").digest("hex")}.alignment.json`), "utf8"),
    );
    const manual = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../examples/recipes/issue-tracker/open-session.ts"),
        configPath,
        "/fake/adapter",
        stateDir,
        "ABC-1",
        saved.entry.session,
        join(stateDir, "sessions"),
      ],
      {
        cwd: saved.path,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: "",
          FAKE_ITEM: itemPath,
          FAKE_PI_LOG: piLog,
        },
      },
    );
    assert.equal(manual.status, 0, manual.stderr);
    const cmuxCalls = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
    assert.equal(cmuxCalls.filter((args: string[]) => args.includes("new-workspace")).length, 1);
    assert.ok(cmuxCalls.some((args: string[]) => args.includes("notify") && args.includes("surface-1")));
    writeFileSync(contextPath, JSON.stringify({ events: [{ ...event, id: "another-event" }], answers: [] }));
    writeFileSync(join(home, "control.json"), JSON.stringify({ FAKE_PI_OUTPUT: "没事可做：已经确认" }));
    const nothing = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
          FAKE_PI_OUTPUT: "没事可做：已经确认",
        },
      },
    );
    assert.match(nothing.stdout, /^没事可做：已经确认/);
    assert.doesNotMatch(nothing.stdout, /"ask"/);
    writeFileSync(contextPath, JSON.stringify({ events: [{ ...event, id: "receipt-broken" }], answers: [] }));
    writeFileSync(
      join(home, "control.json"),
      JSON.stringify({ FAKE_PI_OUTPUT: "范围已整理\n```agent-autoloop\n{\n```", FAKE_REPAIR_EMPTY: "1" }),
    );
    const malformed = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
          FAKE_PI_OUTPUT: "范围已整理\n```agent-autoloop\n{\n```",
          FAKE_REPAIR_EMPTY: "1",
        },
      },
    );
    assert.match(malformed.stdout, /^范围已整理/);
    assert.match(malformed.stdout, /回执无法读取/);
    writeFileSync(contextPath, JSON.stringify({ events: [{ ...event, id: "failed-notice" }], answers: [] }));
    writeFileSync(
      join(home, "control.json"),
      JSON.stringify({
        FAKE_PI_OUTPUT: '没跑成：暂时失败\n```agent-autoloop\n{"notice":[{"title":"请查看","text":"暂时失败"}]}\n```',
      }),
    );
    const failed = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
          FAKE_PI_OUTPUT: '没跑成：暂时失败\n```agent-autoloop\n{"notice":[{"title":"请查看","text":"暂时失败"}]}\n```',
        },
      },
    );
    assert.match(failed.stdout, /^没跑成：暂时失败/);
    assert.match(failed.stdout, /"notice"/);
    writeFileSync(contextPath, JSON.stringify({ events: [{ ...event, id: "long-question" }], answers: [] }));
    writeFileSync(
      join(home, "control.json"),
      JSON.stringify({
        FAKE_PI_OUTPUT: `请确认\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-material", title: "确认", text: "```" + "字".repeat(3987), options: ["是", "否"] }] }).replace(/`/g, "\\u0060")}\n\`\`\``,
      }),
    );
    const longQuestion = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          ISSUE_TRACKER_PI: pi,
          ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
          ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
          AGENT_AUTOLOOP_CONTEXT: contextPath,
          FAKE_ITEM: itemPath,
          ISSUE_TRACKER_CMUX: cmux,
          FAKE_CMUX_STATE: cmuxState,
          FAKE_PI_LOG: piLog,
          FAKE_PI_OUTPUT: `请确认\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-material", title: "确认", text: "```" + "字".repeat(3987), options: ["是", "否"] }] }).replace(/`/g, "\\u0060")}\n\`\`\``,
        },
      },
    );
    const block = /```agent-autoloop\n([^\n]+)\n```/.exec(longQuestion.stdout);
    assert.ok(block);
    assert.ok([...JSON.parse(block[1]).ask[0].text].length <= 4000);
    assert.match(JSON.parse(block[1]).ask[0].text, /```/);
    const result = await receive({ events: [event], answers: [] }, config, tracker);
    assert.equal(result.path, join(home, "hasaki-worktree-ABC-1-avatar"));
    assert.equal(readFileSync(join(result.path, "restored"), "utf8"), "ci --ignore-scripts");
    writeFileSync(join(result.path, "file"), "edit");
    assert.equal((await receive({ events: [event], answers: [] }, config, tracker)).path, result.path);
    item.titleDocumentUrl = "https://example.invalid/spec";
    const deps = { read: async () => "Avatar requirements", classify: async () => ({}) };
    const withDocument = await receive({ events: [event], answers: [] }, config, tracker, deps);
    assert.deepEqual(withDocument.materials.documents, [{ url: item.titleDocumentUrl, text: "Avatar requirements" }]);
    await assert.rejects(
      receive({ events: [event], answers: [] }, config, tracker, {
        ...deps,
        read: async () => {
          throw new Error("offline");
        },
      }),
      /offline/,
    );
    assert.equal(readFileSync(join(result.path, "file"), "utf8"), "edit");
  } finally {
    delete process.env.FAKE_DESKTOP_LOG;
    process.env.PATH = originalPath;
    rmSync(home, { recursive: true, force: true });
  }
});
