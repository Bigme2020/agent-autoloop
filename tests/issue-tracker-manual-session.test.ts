// Failure modes: a stop during manual verification or preflight still starts the launcher; confirmed loss allows a manual resume or repeats the stop notification; manual resume races an automatic round, uses a missing or stale agreement, changes the accepted skill, inherits write mode, or loads broader ambient Pi resources.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lockWorkspace } from "../examples/recipes/issue-tracker/workspace-lock.ts";
import { alignmentSession, stopWorkspace } from "../examples/recipes/issue-tracker/cmux.ts";

test("manual B resume requires the current matching route and starts the original isolated session", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-manual-b-"));
  try {
    spawnSync("git", ["init", dir]);
    const item = "ABC-1",
      digest = createHash("sha256").update(item).digest("hex");
    const design = { reference: "design://ABC-1", revision: "one" };
    const agreement = { title: "confirmed", text: "scope", options: ["yes", "no"], design };
    const hash = createHash("sha256").update(JSON.stringify(agreement)).digest("hex");
    const token = "a".repeat(64),
      session = alignmentSession(`development:${item}:${hash}`);
    const materials = {
      item: { title: "Avatar", description: "show\navatar", titleDocumentUrl: "" },
      parents: [],
      excluded: [],
      unassigned: [],
      documents: [],
    };
    const route = {
      kind: "agreement",
      materials,
      hash,
      itemId: item,
      session,
      reference: `issue-tracker-dispatch:${"b".repeat(64)}`,
      title: agreement.title,
      options: agreement.options,
    };
    const entry = { workspace: "workspace-1", window: "window-1", surface: "surface-b", session };
    mkdirSync(join(dir, "agreements"));
    mkdirSync(join(dir, "agreement-routes"));
    writeFileSync(join(dir, "agreements", `${digest}.${hash}.json`), JSON.stringify(agreement));
    const routePath = join(dir, "agreement-routes", `${token}.json`);
    writeFileSync(routePath, JSON.stringify(route));
    const currentPath = join(dir, `${digest}.development-current.json`);
    writeFileSync(currentPath, JSON.stringify({ token, route, entry }));
    writeFileSync(join(dir, `${digest}.development.json`), JSON.stringify(entry));
    writeFileSync(
      join(dir, `${digest}.alignment.json`),
      JSON.stringify({ path: dir, entry: { ...entry, session: alignmentSession(item) } }),
    );
    writeFileSync(join(dir, `${digest}.materials.json`), JSON.stringify({ events: [], answers: [] }));
    const pi = join(dir, "pi"),
      launcher = join(dir, "launcher"),
      log = join(dir, "launch.json"),
      config = join(dir, "config.json");
    writeFileSync(
      pi,
      `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ISSUE_TRACKER_RECEIVER_OUTPUT, JSON.stringify({item:{id:'ABC-1'},path:process.cwd(),materials:JSON.parse(process.env.FAKE_MATERIALS),scopeExpansion:JSON.parse(process.env.FAKE_EXPANSION || '[]')}));`,
      { mode: 0o700 },
    );
    writeFileSync(
      launcher,
      `#!${process.execPath}\nconst fs=require('node:fs'); if(process.argv[2]==='preflight'){const trigger=${JSON.stringify(join(dir, "stop-on-preflight"))}; if(fs.existsSync(trigger)) fs.writeFileSync(${JSON.stringify(join(dir, `${digest}.stopped.json`))},fs.readFileSync(trigger)); console.log(JSON.stringify({uid:process.getuid()+1,writable:[]}));} else fs.writeFileSync(${JSON.stringify(log)},JSON.stringify({args:process.argv,env:process.env,agreement:fs.readFileSync(3,'utf8'),cwd:process.cwd()}));`,
      { mode: 0o700 },
    );
    writeFileSync(
      config,
      JSON.stringify({
        repo: dir,
        alignmentSkill: "/a",
        alignmentTools: "read",
        mcpConfig: "/m",
        alignmentMcpConfig: "/am",
        developmentLauncher: launcher,
        alignmentSessionDir: dir,
        developmentSkill: "/b",
        developmentTools: "read,write",
        developmentSessionDir: "/sessions-b",
        designReferences: { [item]: design.reference },
        designVerifier: [
          process.execPath,
          "-e",
          `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(dir, "revision"))}))`,
          "--",
        ],
      }),
    );
    const args = [
      join(import.meta.dirname, "../examples/recipes/issue-tracker/open-session.ts"),
      config,
      "/adapter",
      dir,
      item,
      session,
      dir,
      "development",
      hash,
      token,
      entry.window,
      entry.workspace,
    ];
    const opts = {
      cwd: dir,
      encoding: "utf8" as const,
      env: {
        ...process.env,
        ISSUE_TRACKER_PI: pi,
        ISSUE_TRACKER_SOURCE_KEY_FILE: "secret",
        FAKE_MATERIALS: JSON.stringify(materials),
      },
    };
    const agreementCurrentPath = join(dir, `${digest}.agreement-current.json`);
    assert.notEqual(spawnSync(process.execPath, args, opts).status, 0, "missing agreement pointer must not launch");
    assert.throws(() => readFileSync(log));
    writeFileSync(agreementCurrentPath, "d".repeat(64));
    assert.notEqual(spawnSync(process.execPath, args, opts).status, 0, "stale agreement pointer must not launch");
    assert.throws(() => readFileSync(log));
    writeFileSync(agreementCurrentPath, hash);
    const legacyRoute = { ...route, materials: undefined };
    writeFileSync(routePath, JSON.stringify(legacyRoute));
    writeFileSync(currentPath, JSON.stringify({ token, route: legacyRoute, entry }));
    const legacy = spawnSync(process.execPath, args, opts);
    assert.notEqual(legacy.status, 0, "snapshot-less approval must return to alignment");
    assert.match(legacy.stderr, /需求对齐/);
    assert.ok(legacy.stderr.includes(alignmentSession(item)));
    assert.throws(() => readFileSync(log));
    writeFileSync(routePath, JSON.stringify(route));
    writeFileSync(currentPath, JSON.stringify({ token, route, entry }));
    const formatting = spawnSync(process.execPath, args, {
      ...opts,
      env: {
        ...opts.env,
        FAKE_MATERIALS: JSON.stringify({ ...materials, item: { ...materials.item, description: "show\r\navatar" } }),
      },
    });
    assert.equal(formatting.status, 0, "line-ending formatting alone should preserve the agreement");
    unlinkSync(log);
    const changed = spawnSync(process.execPath, args, {
      ...opts,
      env: {
        ...opts.env,
        FAKE_MATERIALS: JSON.stringify({ ...materials, item: { ...materials.item, description: "delete avatar" } }),
      },
    });
    assert.notEqual(changed.status, 0, "changed materials must prevent development");
    assert.match(changed.stderr, /需求对齐/);
    assert.ok(changed.stderr.includes(alignmentSession(item)), "reopen command must use the original A session");
    assert.throws(() => readFileSync(log));
    const expanded = spawnSync(process.execPath, args, {
      ...opts,
      env: { ...opts.env, FAKE_EXPANSION: JSON.stringify(["child"]) },
    });
    assert.notEqual(expanded.status, 0, "manual continuation must respect the overlap hold");
    assert.throws(() => readFileSync(log));
    assert.equal(spawnSync(process.execPath, args, opts).status, 0);
    const launch = JSON.parse(readFileSync(log, "utf8"));
    assert.equal(launch.args[2], "development");
    assert.equal(launch.args[launch.args.indexOf("--session-id") + 1], session);
    assert.equal(launch.args[launch.args.indexOf("--session-dir") + 1], "/sessions-b");
    assert.equal(launch.cwd, realpathSync(dir));
    assert.equal(launch.env.ISSUE_TRACKER_SOURCE_KEY_FILE, undefined);
    assert.equal(launch.env.ISSUE_TRACKER_RECEIVER_CONFIG, undefined);
    assert.deepEqual(JSON.parse(launch.agreement), agreement);
    writeFileSync(join(dir, "revision"), "one");
    const binding = { mode: "frontend", skill: "/trusted/frontend", design };
    writeFileSync(join(dir, "agreements", `${digest}.${hash}.binding.json`), JSON.stringify(binding));
    assert.equal(spawnSync(process.execPath, args, opts).status, 0);
    const boundLaunch = JSON.parse(readFileSync(log, "utf8"));
    assert.equal(boundLaunch.args[boundLaunch.args.indexOf("--skill") + 1], binding.skill);
    unlinkSync(log);
    writeFileSync(join(dir, "revision"), "two");
    assert.notEqual(
      spawnSync(process.execPath, args, opts).status,
      0,
      "same reference with a changed revision must not launch",
    );
    assert.throws(() => readFileSync(log));
    writeFileSync(join(dir, "revision"), "");
    assert.notEqual(spawnSync(process.execPath, args, opts).status, 0, "unverifiable revision must not launch");
    assert.throws(() => readFileSync(log));
    writeFileSync(join(dir, "revision"), "one");
    const unlock = lockWorkspace(dir, `alignment:${item}`);
    assert.notEqual(spawnSync(process.execPath, args, opts).status, 0);
    unlock();
    const wrongSession = [...args];
    wrongSession[5] = "wrong-session";
    assert.notEqual(spawnSync(process.execPath, wrongSession, opts).status, 0);
    unlinkSync(currentPath);
    assert.notEqual(spawnSync(process.execPath, args, opts).status, 0);
    for (const changed of [
      { token: "c".repeat(64), route, entry },
      { token, route, entry: { ...entry, workspace: "wrong" } },
      { token, route: { ...route, hash: "d".repeat(64) }, entry },
    ]) {
      writeFileSync(currentPath, JSON.stringify(changed));
      assert.notEqual(spawnSync(process.execPath, args, opts).status, 0);
    }
    writeFileSync(currentPath, JSON.stringify({ token, route, entry }));
    unlinkSync(routePath);
    assert.notEqual(spawnSync(process.execPath, args, opts).status, 0);
    assert.throws(() => readFileSync(log));
    writeFileSync(routePath, JSON.stringify(route));
    for (const verifier of ["process.exit(7)", "process.exit(0)"]) {
      writeFileSync(pi, `#!${process.execPath}\n${verifier};`, { mode: 0o700 });
      const unavailable = spawnSync(process.execPath, args, opts);
      assert.notEqual(unavailable.status, 0);
      assert.match(unavailable.stderr, /打开会话/);
      for (const part of [session, "development", hash, token, entry.window, entry.workspace])
        assert.ok(unavailable.stderr.includes(part), part);
      assert.throws(() => readFileSync(log));
    }
    const cmux = join(dir, "cmux");
    const cmuxLog = join(dir, "cmux.log");
    writeFileSync(
      cmux,
      `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(cmuxLog)}, JSON.stringify(process.argv.slice(2))+'\\n');`,
      { mode: 0o700 },
    );
    const stoppedOpts = { ...opts, env: { ...opts.env, ISSUE_TRACKER_CMUX: cmux } };
    const marker = join(dir, `${digest}.stopped.json`);
    writeFileSync(
      pi,
      `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ISSUE_TRACKER_RECEIVER_OUTPUT, JSON.stringify({item:{id:'ABC-1'},path:process.cwd(),materials:JSON.parse(process.env.FAKE_MATERIALS)}));`,
      { mode: 0o700 },
    );
    for (const confirmed of [false, true]) {
      writeFileSync(
        join(dir, "stop-on-preflight"),
        JSON.stringify({
          id: item,
          title: "Avatar",
          run: 1,
          attempt: "pending",
          ...(confirmed ? { confirmed: true } : {}),
        }),
      );
      const raced = spawnSync(process.execPath, args, stoppedOpts);
      assert.notEqual(raced.status, 0);
      assert.match(raced.stderr, confirmed ? /工作项已停止/ : /停止.*待确认/);
      assert.equal(existsSync(log), false);
      assert.equal(existsSync(cmuxLog), confirmed);
      unlinkSync(marker);
      if (confirmed) {
        unlinkSync(cmuxLog);
        unlinkSync(`${marker}.notified`);
      }
    }
    unlinkSync(join(dir, "stop-on-preflight"));
    writeFileSync(
      pi,
      `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.ISSUE_TRACKER_RECEIVER_OUTPUT, JSON.stringify({ineligible:true,item:{id:'ABC-1',title:'Avatar'}}));`,
      { mode: 0o700 },
    );
    writeFileSync(marker, JSON.stringify({ id: item, title: "Avatar", run: 1, attempt: "pending" }));
    const pending = spawnSync(process.execPath, args, stoppedOpts);
    assert.notEqual(pending.status, 0);
    assert.match(pending.stderr, /停止.*待确认/);
    assert.equal(existsSync(cmuxLog), false);
    assert.equal(existsSync(`${marker}.notified`), false);
    stopWorkspace(cmux, dir, item, "Avatar");
    assert.equal(existsSync(cmuxLog), false);
    writeFileSync(marker, JSON.stringify({ id: item, title: "Avatar", run: 1, attempt: "pending", confirmed: true }));
    assert.notEqual(spawnSync(process.execPath, args, stoppedOpts).status, 0);
    assert.notEqual(spawnSync(process.execPath, args, stoppedOpts).status, 0);
    assert.throws(() => readFileSync(log));
    const calls = readFileSync(cmuxLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(calls.filter((args: string[]) => args.includes("notify")).length, 1);
    assert.ok(
      calls.some((args: string[]) => args.includes("rename-workspace") && args.some((arg) => arg.includes("已停止"))),
    );
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "agreements", `${digest}.${hash}.json`), "utf8")), agreement);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failed stop notification is retried and a long title retains its stopped suffix", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-notify-"));
  try {
    const id = "LONG-1",
      digest = createHash("sha256").update(id).digest("hex");
    writeFileSync(
      join(dir, `${digest}.alignment.json`),
      JSON.stringify({ entry: { window: "w", workspace: "ws", surface: "s" } }),
    );
    const cmux = join(dir, "cmux"),
      log = join(dir, "calls"),
      failure = join(dir, "fail");
    writeFileSync(failure, "fail");
    writeFileSync(
      cmux,
      `#!${process.execPath}\nconst fs=require('node:fs'); const a=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n'); if(a[0]==='notify' && fs.existsSync(${JSON.stringify(failure)})) process.exit(1);`,
      { mode: 0o700 },
    );
    assert.throws(() => stopWorkspace(cmux, dir, id, "长".repeat(400), true));
    assert.equal(existsSync(join(dir, `${digest}.stopped.json.notified`)), false);
    unlinkSync(failure);
    stopWorkspace(cmux, dir, id, "长".repeat(400));
    stopWorkspace(cmux, dir, id, "长".repeat(400));
    const calls: string[][] = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(calls.filter((args) => args[0] === "notify").length, 2);
    for (const args of calls.filter((args) => args[0] === "rename-workspace"))
      assert.ok(args.at(-1)?.endsWith("已停止"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("manual resume uses the same lock and trusted Pi resources", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-manual-"));
  try {
    spawnSync("git", ["init", dir]);
    const pi = join(dir, "pi"),
      log = join(dir, "pi.json"),
      config = join(dir, "config.json"),
      launcher = join(dir, "launcher"),
      launchLog = join(dir, "launch.json");
    writeFileSync(
      pi,
      `#!${process.execPath}\nconst fs=require('node:fs'); if(process.argv.includes('rpc')) {if(process.env.ISSUE_TRACKER_PROGRESS_INPUT) fs.writeFileSync(${JSON.stringify(join(dir, "published"))}, 'published'); if(process.env.FAKE_VERIFY_FAIL) process.exit(1); fs.writeFileSync(process.env.ISSUE_TRACKER_RECEIVER_OUTPUT,JSON.stringify({item:{id:'ABC-1'},path:process.cwd(),materials:{fresh:true}}));} else fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({argv:process.argv, mode:process.env.PI_MCP_CONFIG_MODE, cwd:process.cwd()}));`,
      { mode: 0o700 },
    );
    writeFileSync(
      config,
      JSON.stringify({
        repo: dir,
        alignmentSkill: "/trusted/skill",
        alignmentTools: "read,bash,mcp",
        mcpConfig: "/trusted/mcp.json",
      }),
    );
    const args = [
      join(import.meta.dirname, "../examples/recipes/issue-tracker/open-session.ts"),
      config,
      "/trusted/adapter",
      dir,
      "ABC-1",
      "session-1",
      dir,
    ];
    const opts = { cwd: dir, encoding: "utf8" as const, env: { ...process.env, ISSUE_TRACKER_PI: pi, FAKE_LOG: log } };
    const unlock = lockWorkspace(dir, "alignment:ABC-1");
    assert.notEqual(spawnSync(process.execPath, args, opts).status, 0);
    unlock();
    const materials = join(dir, `${createHash("sha256").update("ABC-1").digest("hex")}.materials.json`);
    writeFileSync(materials, JSON.stringify({ events: [], answers: [] }));
    assert.notEqual(
      spawnSync(process.execPath, args, { ...opts, env: { ...opts.env, FAKE_VERIFY_FAIL: "1" } }).status,
      0,
    );
    const missing = spawnSync(process.execPath, args, opts);
    assert.notEqual(missing.status, 0, "manual alignment must not start without the trusted launcher");
    writeFileSync(
      launcher,
      `#!${process.execPath}\nconst fs=require('node:fs'), cp=require('node:child_process'); if(process.argv[2]==='preflight') { console.log(JSON.stringify({uid:process.getuid()+1,writable:[]})); process.exit(0); } fs.writeFileSync(${JSON.stringify(launchLog)}, JSON.stringify({args:process.argv,secret:process.env.ISSUE_TRACKER_RECEIVER_CONFIG})); const r=cp.spawnSync(process.argv[3], process.argv.slice(4), {stdio:'inherit',env:{...process.env,FAKE_LOG:${JSON.stringify(log)}}}); process.exit(r.status ?? 1);`,
      { mode: 0o700 },
    );
    writeFileSync(
      config,
      JSON.stringify({
        repo: dir,
        alignmentSkill: "/trusted/skill",
        alignmentTools: "read,bash,mcp",
        mcpConfig: "/trusted/mcp.json",
        alignmentMcpConfig: "/trusted/narrow.json",
        developmentLauncher: launcher,
        alignmentSessionDir: dir,
      }),
    );
    const running = join(dir, "running.json");
    writeFileSync(running, "{}");
    writeFileSync(`${running}.native`, "123");
    symlinkSync(running, join(dir, `native-${createHash("sha256").update("session-1").digest("hex")}`));
    const competing = spawnSync(process.execPath, args, opts);
    assert.notEqual(competing.status, 0, "manual resume must not start a second copy while native Pi is waiting");
    assert.match(competing.stderr, /原终端/);
    writeFileSync(`${running}.closed`, "");
    assert.equal(
      spawnSync(process.execPath, args, { ...opts, env: { ...opts.env, ISSUE_TRACKER_PROGRESS_INPUT: "/inherited" } })
        .status,
      0,
    );
    assert.throws(() => readFileSync(join(dir, "published")));
    const launch = JSON.parse(readFileSync(launchLog, "utf8"));
    assert.equal(launch.args[2], "alignment");
    assert.equal(launch.secret, undefined);
    assert.equal(JSON.parse(readFileSync(materials, "utf8")).tracker.fresh, true);
    const recorded = JSON.parse(readFileSync(log, "utf8"));
    assert.ok(recorded.argv.includes("--no-approve"));
    assert.ok(recorded.argv.includes("--system-prompt"));
    assert.ok(recorded.argv.includes("--append-system-prompt"));
    assert.equal(recorded.argv[recorded.argv.indexOf("--tools") + 1], "read,bash,mcp");
    assert.equal(recorded.argv[recorded.argv.indexOf("--mcp-config") + 1], "/trusted/narrow.json");
    assert.equal(recorded.mode, "exclusive");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
