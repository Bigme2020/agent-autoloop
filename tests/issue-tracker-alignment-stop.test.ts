// Failure modes: a restricted terminal acknowledges stop while its tool is alive, large environments stall recovery, a wrong replay claims a screenshot handoff, slow startup causes a false timeout, or a stopped item leaves its development terminal waiting.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  ownerCardCurrent,
  ownerAgreementText,
  publishOwnerCard,
  publishSavedOwnerCard,
} from "../examples/recipes/issue-tracker/owner-confirmation.ts";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";

async function cleanupTerminal(child: ReturnType<typeof spawn>, closed: Promise<unknown>, launch: string) {
  child.kill("SIGKILL");
  for (const suffix of ["fixture-pid", "group"]) {
    const path = `${launch}.${suffix}`;
    if (!existsSync(path)) continue;
    const pid = Number(readFileSync(path, "utf8"));
    if (Number.isSafeInteger(pid) && pid > 1) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
    }
  }
  await Promise.race([closed, delay(2000, undefined, { ref: false })]);
  child.stdout?.destroy();
  child.stderr?.destroy();
}

test("terminal displays only the receiver's intact full agreement", () => {
  const state = mkdtempSync(join(tmpdir(), "owner-full-"));
  try {
    const item = "ITEM-A";
    const digest = createHash("sha256").update(item).digest("hex");
    const routeId = "b".repeat(64);
    const reference = `issue-tracker-dispatch:${"c".repeat(64)}`;
    const about = `${reference}\nissue-route:${routeId}`;
    const agreement = { text: "完整约定".repeat(1100), design: { reference: "design", revision: "v1" } };
    const hash = createHash("sha256").update(JSON.stringify(agreement)).digest("hex");
    const text = `${agreement.text}\n设计资料：design\n设计版本：v1`;
    mkdirSync(join(state, "agreement-routes"));
    mkdirSync(join(state, "agreements"));
    writeFileSync(
      join(state, "agreement-routes", `${routeId}.json`),
      JSON.stringify({ itemId: item, reference, kind: "agreement", hash, baseAgreement: null }),
    );
    const base = join(state, "agreements", `${digest}.${hash}`);
    writeFileSync(`${base}.json`, JSON.stringify(agreement));
    writeFileSync(`${base}.txt`, `${text}\n`);
    const card = `请在接单机上读完整份约定，再回答本卡。\n完整约定文件：${base}.txt\n查看命令：less -- '${base}.txt'`;
    assert.equal(ownerAgreementText(state, item, about, card), text);
    assert.equal(ownerAgreementText(state, item, about, `${card} altered`), undefined);
    writeFileSync(`${base}.txt`, "changed");
    assert.equal(ownerAgreementText(state, item, about, card), undefined);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("terminal handoff becomes invalid when the item stops or its agreement changes", () => {
  const state = mkdtempSync(join(tmpdir(), "owner-route-"));
  const item = "ITEM-A";
  const digest = createHash("sha256").update(item).digest("hex");
  const routeId = "b".repeat(64);
  const agreement = "a".repeat(64);
  const reference = `issue-tracker-dispatch:${"c".repeat(64)}`;
  const about = `${reference}\nissue-route:${routeId}`;
  try {
    mkdirSync(join(state, "agreement-routes"));
    writeFileSync(
      join(state, "agreement-routes", `${routeId}.json`),
      JSON.stringify({ itemId: item, reference, kind: "agreement", hash: agreement, baseAgreement: null }),
    );
    assert.equal(ownerCardCurrent(state, item, about), true);
    writeFileSync(join(state, `${digest}.agreement-current.json`), "d".repeat(64));
    assert.equal(ownerCardCurrent(state, item, about), false);
    writeFileSync(
      join(state, "agreement-routes", `${routeId}.json`),
      JSON.stringify({ itemId: item, reference, kind: "agreement", hash: agreement, baseAgreement: "d".repeat(64) }),
    );
    assert.equal(ownerCardCurrent(state, item, about), true);
    rmSync(join(state, `${digest}.agreement-current.json`));
    writeFileSync(join(state, `${digest}.stopped.json`), "{}");
    assert.equal(ownerCardCurrent(state, item, about), false);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("cached confirmation republishes its original handoff without replacing a competitor", () => {
  const state = mkdtempSync(join(tmpdir(), "owner-replay-"));
  const itemId = "ITEM-A";
  const round = "a".repeat(64);
  const routeId = "b".repeat(64);
  const reference = `issue-tracker-dispatch:${"c".repeat(64)}`;
  const about = `${reference}\nissue-route:${routeId}`;
  const surface = { window: "window", workspace: "workspace", id: "surface" };
  const origin = { round, session: "session", surface };
  const launch = join(state, `${round}.alignment-launch.json`);
  const ask = { title: "Confirm", text: "Full agreement", options: ["确认逻辑开发", "继续讨论"], about };
  try {
    mkdirSync(join(state, "agreement-routes"));
    writeFileSync(
      launch,
      JSON.stringify({
        identity: { itemId, stage: "alignment", round, session: origin.session },
        surface,
        ownerHandoff: true,
      }),
    );
    writeFileSync(
      join(state, "agreement-routes", `${routeId}.json`),
      JSON.stringify({
        kind: "agreement",
        itemId,
        reference,
        title: ask.title,
        options: ask.options,
        alignmentOrigin: origin,
      }),
    );
    assert.equal(publishSavedOwnerCard(state, itemId, 42, ask), true);
    assert.equal(publishSavedOwnerCard(state, itemId, 42, ask), true);
    assert.equal(publishSavedOwnerCard(state, itemId, 43, ask), false);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("a wrong replay cannot claim an empty screenshot handoff", () => {
  const state = mkdtempSync(join(tmpdir(), "screenshot-replay-"));
  const itemId = "ITEM-B";
  const round = "a".repeat(64);
  const routeId = "b".repeat(64);
  const reference = `issue-tracker-dispatch:${"c".repeat(64)}`;
  const surface = { window: "window", workspace: "workspace", id: "surface" };
  const launch = join(state, `${round}.development-launch.json`);
  const ask = { title: "Screenshot", options: ["通过", "修改"], about: `${reference}\nissue-route:${routeId}` };
  try {
    mkdirSync(join(state, "agreement-routes"));
    writeFileSync(
      launch,
      JSON.stringify({
        identity: { itemId, stage: "development", round, session: "session" },
        surface,
        ownerHandoff: true,
      }),
    );
    writeFileSync(
      join(state, "agreement-routes", `${routeId}.json`),
      JSON.stringify({
        kind: "screenshot",
        itemId,
        reference,
        title: ask.title,
        options: ask.options,
        developmentOrigin: { round, session: "session", surface, run: 42 },
      }),
    );
    const routePath = join(state, "agreement-routes", `${routeId}.json`);
    const saved = JSON.parse(readFileSync(routePath, "utf8"));
    delete saved.developmentOrigin.run;
    writeFileSync(routePath, JSON.stringify(saved));
    assert.equal(publishSavedOwnerCard(state, itemId, 42, ask), false);
    saved.developmentOrigin.run = 42;
    writeFileSync(routePath, JSON.stringify(saved));
    assert.equal(publishSavedOwnerCard(state, itemId, 43, ask), false);
    assert.equal(existsSync(`${launch}.owner-card`), false);
    assert.equal(publishSavedOwnerCard(state, itemId, 42, ask), true);
    assert.deepEqual(JSON.parse(readFileSync(`${launch}.owner-card`, "utf8")), { run: 42, about: ask.about });
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("final card handoff checks the complete original terminal identity", () => {
  const directory = mkdtempSync(join(tmpdir(), "owner-card-"));
  const path = join(directory, "launch.json");
  const identity = { itemId: "ITEM-A", stage: "alignment", round: "a".repeat(64), session: "session-a" };
  const surface = { window: "window", workspace: "workspace", id: "surface" };
  try {
    writeFileSync(path, JSON.stringify({ identity, surface, ownerHandoff: true }));
    assert.equal(publishOwnerCard(path, { ...identity, session: "other" }, surface, 42, "about"), false);
    assert.equal(publishOwnerCard(path, identity, { ...surface, id: "other" }, 42, "about"), false);
    assert.equal(existsSync(`${path}.owner-card`), false);
    assert.equal(publishOwnerCard(path, identity, surface, 42, "about"), true);
    assert.deepEqual(JSON.parse(readFileSync(`${path}.owner-card`, "utf8")), { run: 42, about: "about" });
    assert.equal(publishOwnerCard(path, identity, surface, 42, "about"), true);
    assert.equal(publishOwnerCard(path, identity, surface, 43, "other"), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "Darwin recovery keeps ownership results small with a large tool environment",
  { skip: process.platform !== "darwin", timeout: 15_000 },
  async () => {
    const fixtureDir = mkdtempSync(join(tmpdir(), "alignment-scan-"));
    const limit = join(fixtureDir, "limit.mjs");
    writeFileSync(
      limit,
      `import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
const exec = childProcess.execFileSync;
childProcess.execFileSync = (file, args, options) => exec(file, args, file === '/usr/bin/perl' ? { ...options, maxBuffer: 4096 } : options);
syncBuiltinESMExports();`,
    );
    const token = randomUUID();
    const tool = spawn(process.execPath, ["-e", "console.log('ready'); setInterval(()=>{},1000)"], {
      env: { AGENT_AUTOLOOP_ALIGNMENT_RUN: token, FIXTURE_PADDING: "x".repeat(32000) },
    });
    let supervisor: ReturnType<typeof spawn> | undefined;
    try {
      await once(tool.stdout, "data");
      const exited = once(tool, "exit");
      supervisor = spawn(
        process.execPath,
        [
          "--import",
          limit,
          new URL("../examples/recipes/issue-tracker/alignment-supervisor.ts", import.meta.url).pathname,
          token,
          "--recover",
          "0",
        ],
        { stdio: ["ignore", "ignore", "inherit", "ignore", "pipe"] },
      );
      let receipt = "";
      supervisor.stdio[4]?.on("data", (chunk) => {
        receipt += String(chunk);
      });
      const status = await once(supervisor, "close", { signal: AbortSignal.timeout(10_000) });
      assert.deepEqual(status, [1, null]);
      assert.deepEqual(await exited, [null, "SIGKILL"]);
      assert.equal(receipt.trim(), '{"status":1}');
    } finally {
      supervisor?.kill("SIGKILL");
      tool.kill("SIGKILL");
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  },
);

for (const [optedIn, screenshot] of [
  [false, false],
  [false, true],
  [true, false],
] as const)
  test(
    `development exits without a handoff (owner opt-in: ${optedIn}, screenshot: ${screenshot})`,
    { timeout: 20_000 },
    async () => {
      const fixture = mkdtempSync(join(tmpdir(), "development-no-owner-"));
      const terminal = new URL("../examples/recipes/issue-tracker/alignment-terminal.ts", import.meta.url);
      const launch = join(fixture, "launch.json");
      const material = join(fixture, "material.json");
      const launcher = join(fixture, "launcher");
      const transcript = JSON.stringify({
        kind: "completed",
        text: screenshot
          ? `截图\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-screenshot", title: "截图", text: "请查看", options: ["通过", "修改"] }] })}\n\`\`\``
          : "ordinary development outcome",
      });
      writeFileSync(material, "{}");
      writeFileSync(
        launcher,
        `#!/bin/sh\necho $$ > '${launch}.fixture-pid'\n${screenshot && !optedIn ? "sleep 3\n" : ""}shift\nexec "$@"\n`,
        {
          mode: 0o700,
        },
      );
      writeFileSync(
        launch,
        JSON.stringify({
          cwd: fixture,
          material,
          identity: { itemId: "ITEM-B", stage: "development", round: "round-b", session: "session-b" },
          ownerHandoff: true,
          launcher,
          args: [
            "development",
            process.execPath,
            "-e",
            `require('node:fs').writeSync(4, ${JSON.stringify(transcript + "\n")})`,
          ],
        }),
      );
      const env = { ...process.env };
      if (optedIn) env.ISSUE_TRACKER_OWNER_CONFIRM_CONFIG = "/fixture/owner.json";
      else delete env.ISSUE_TRACKER_OWNER_CONFIRM_CONFIG;
      const child = spawn(process.execPath, [terminal.pathname, launch], { env });
      const closed = once(child, "close");
      try {
        await Promise.race([
          closed,
          delay(15_000, undefined, { ref: false }).then(() => {
            throw new Error("development terminal did not exit");
          }),
        ]);
        assert.equal(child.exitCode, 0);
        assert.deepEqual(JSON.parse(readFileSync(`${launch}.result`, "utf8")), {
          status: 0,
          transcript,
          hungUp: false,
        });
        assert.equal(existsSync(`${launch}.owner-ready`), false);
      } finally {
        await cleanupTerminal(child, closed, launch);
        rmSync(fixture, { recursive: true, force: true });
      }
    },
  );

test(
  "the original development terminal publishes its result before consuming its bound screenshot handoff",
  { timeout: 40_000 },
  async () => {
    const fixture = mkdtempSync(join(tmpdir(), "development-owner-handoff-"));
    const terminal = new URL("../examples/recipes/issue-tracker/alignment-terminal.ts", import.meta.url);
    const launch = join(fixture, "launch.json");
    const material = join(fixture, "material.json");
    const launcher = join(fixture, "launcher");
    const identity = { itemId: "ITEM-B", stage: "development", round: "round-b", session: "session-b" };
    const surface = { window: "window", workspace: "workspace", id: "surface" };
    const transcript = JSON.stringify({
      kind: "completed",
      text: `截图待验收\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-screenshot", title: "截图", text: "请查看", options: ["通过", "修改"] }] })}\n\`\`\``,
    });
    writeFileSync(material, "{}");
    writeFileSync(launcher, `#!/bin/sh\necho $$ > '${launch}.fixture-pid'\nshift\nexec "$@"\n`, { mode: 0o700 });
    writeFileSync(
      launch,
      JSON.stringify({
        cwd: fixture,
        material,
        identity,
        surface,
        ownerHandoff: true,
        launcher,
        args: [
          "development",
          process.execPath,
          "-e",
          `require('node:fs').writeSync(4, ${JSON.stringify(transcript + "\n")})`,
        ],
      }),
    );
    const child = spawn(process.execPath, [terminal.pathname, launch], {
      env: { ...process.env, ISSUE_TRACKER_OWNER_CONFIRM_CONFIG: "/fixture/owner.json" },
    });
    const closed = once(child, "close");
    try {
      for (let i = 0; i < 600 && !existsSync(`${launch}.result`) && child.exitCode === null; i++) await delay(25);
      assert.deepEqual(JSON.parse(readFileSync(`${launch}.result`, "utf8")), { status: 0, transcript, hungUp: false });
      for (let i = 0; i < 600 && !existsSync(`${launch}.owner-ready`) && child.exitCode === null; i++) await delay(25);
      assert.ok(existsSync(`${launch}.owner-ready`));
      assert.equal(publishOwnerCard(launch, { ...identity, session: "wrong" }, surface, 42, "screenshot-about"), false);
      assert.equal(publishOwnerCard(launch, identity, { ...surface, id: "wrong" }, 42, "screenshot-about"), false);
      assert.equal(publishOwnerCard(launch, identity, surface, 42, "screenshot-about"), true);
      assert.deepEqual(
        await Promise.race([
          closed,
          delay(5000, undefined, { ref: false }).then(() => {
            throw new Error("handoff did not exit");
          }),
        ]),
        [0, null],
      );
      assert.equal(existsSync(`${launch}.owner-ready`), false);
    } finally {
      await cleanupTerminal(child, closed, launch);
      rmSync(fixture, { recursive: true, force: true });
    }
  },
);

for (const preexisting of [false, true])
  test(
    `development terminal stops waiting when the item stop fence ${preexisting ? "already exists" : "appears"}`,
    { timeout: 20_000 },
    async () => {
      const fixture = mkdtempSync(join(tmpdir(), "development-stop-fence-"));
      const terminal = new URL("../examples/recipes/issue-tracker/alignment-terminal.ts", import.meta.url);
      const launch = join(fixture, "launch.json");
      const material = join(fixture, "material.json");
      const launcher = join(fixture, "launcher");
      const itemId = "ITEM-B";
      const transcript = JSON.stringify({
        kind: "completed",
        text: `截图\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-screenshot", title: "截图", text: "请查看", options: ["通过", "修改"] }] })}\n\`\`\``,
      });
      writeFileSync(material, "{}");
      writeFileSync(launcher, '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o700 });
      writeFileSync(
        launch,
        JSON.stringify({
          cwd: fixture,
          material,
          identity: { itemId, stage: "development", round: "round-b", session: "session-b" },
          ownerHandoff: true,
          launcher,
          args: [
            "development",
            process.execPath,
            "-e",
            `require('node:fs').writeSync(4, ${JSON.stringify(transcript + "\n")})`,
          ],
        }),
      );
      const fence = join(fixture, `${createHash("sha256").update(itemId).digest("hex")}.stopped.json`);
      if (preexisting) writeFileSync(fence, "{}");
      const child = spawn(process.execPath, [terminal.pathname, launch], {
        env: { ...process.env, ISSUE_TRACKER_OWNER_CONFIRM_CONFIG: "/fixture/owner.json" },
      });
      const closed = once(child, "close");
      try {
        if (!preexisting) {
          for (let i = 0; i < 600 && !existsSync(`${launch}.owner-ready`) && child.exitCode === null; i++)
            await delay(25);
          assert.ok(existsSync(`${launch}.owner-ready`));
          writeFileSync(fence, "{}");
        }
        await Promise.race([
          closed,
          delay(preexisting ? 15_000 : 1500, undefined, { ref: false }).then(() => {
            throw new Error("terminal still waiting after item stop");
          }),
        ]);
        assert.equal(child.exitCode, 0);
        assert.equal(existsSync(`${launch}.owner-ready`), false);
      } finally {
        child.kill();
        await closed;
        rmSync(fixture, { recursive: true, force: true });
      }
    },
  );

test(
  "the original alignment terminal publishes completion before receiving the final card",
  { timeout: 40_000 },
  async () => {
    const fixture = mkdtempSync(join(tmpdir(), "alignment-owner-handoff-"));
    const terminal = new URL("../examples/recipes/issue-tracker/alignment-terminal.ts", import.meta.url);
    const launch = join(fixture, "launch.json");
    const material = join(fixture, "material.json");
    const transcript = JSON.stringify({ kind: "completed", text: "需求已整理" });
    writeFileSync(material, "{}");
    const launcher = join(fixture, "launcher");
    writeFileSync(launcher, `#!/bin/sh\necho $$ > '${launch}.fixture-pid'\nshift\nexec "$@"\n`, { mode: 0o700 });
    writeFileSync(
      launch,
      JSON.stringify({
        cwd: fixture,
        material,
        identity: { itemId: "ITEM-A", stage: "alignment", round: "round-a", session: "session-a" },
        ownerHandoff: true,
        launcher,
        args: [
          "alignment",
          process.execPath,
          "-e",
          `require('node:fs').writeSync(4, ${JSON.stringify(transcript + "\n")})`,
        ],
      }),
    );
    const child = spawn(process.execPath, [terminal.pathname, launch], {
      env: { ...process.env, ISSUE_TRACKER_OWNER_CONFIRM_CONFIG: "/fixture/owner.json" },
    });
    const closed = once(child, "close");
    let output = "";
    child.stdout.on("data", (chunk) => (output += String(chunk)));
    try {
      for (let i = 0; i < 600 && !existsSync(`${launch}.result`) && child.exitCode === null; i++) await delay(25);
      assert.deepEqual(JSON.parse(readFileSync(`${launch}.result`, "utf8")), { status: 0, transcript, hungUp: false });
      assert.equal(child.exitCode, null);
      const ready = `${launch}.owner-ready`;
      for (let i = 0; i < 600 && !existsSync(ready) && child.exitCode === null; i++) await delay(25);
      assert.ok(existsSync(ready), "the same terminal accepts a handoff after the worker result");
      writeFileSync(`${launch}.owner-card`, JSON.stringify({ run: 42, about: "item binding" }));
      assert.deepEqual(
        await Promise.race([
          closed,
          delay(5000, undefined, { ref: false }).then(() => {
            throw new Error("handoff did not exit");
          }),
        ]),
        [0, null],
      );
      assert.match(output, /等待确认/);
      assert.equal(existsSync(ready), false);
    } finally {
      await cleanupTerminal(child, closed, launch);
      rmSync(fixture, { recursive: true, force: true });
    }
  },
);

const launcher = process.env.ISSUE_TRACKER_TEST_LAUNCHER;
for (const killed of ["supervisor", "runner"] as const)
  test(`installed launcher recovers after the ${killed} is killed`, { skip: !launcher, timeout: 8000 }, async () => {
    if (!launcher) return;
    const dir = mkdtempSync("/private/tmp/alignment-stop-");
    const launch = join(dir, "launch");
    const input = join(dir, "input");
    const external = join(dir, "external");
    const tool = 'process.on("SIGTERM",()=>{}); console.log(process.pid); setInterval(()=>{},1000)';
    const fixture = `if(process.getuid()!==561) process.exit(4); console.log("supervisor:"+process.ppid); const {spawn}=require('node:child_process'); spawn(process.execPath,['-e',${JSON.stringify(tool)}],{stdio:'inherit',detached:true}).unref(); const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)','AGENT_AUTOLOOP_ALIGNMENT_RUN='+process.env.AGENT_AUTOLOOP_ALIGNMENT_RUN],{stdio:'ignore',detached:true,env:{}}); unrelated.unref(); console.log('unrelated:'+unrelated.pid); console.log(process.pid); setInterval(()=>{},1000)`;
    writeFileSync(input, "fixture");
    writeFileSync(
      launch,
      JSON.stringify({
        launcher,
        external,
        material: input,
        cwd: "/private/tmp",
        args: ["alignment", process.execPath, "-e", fixture],
      }),
    );
    const runner = spawn(process.execPath, [
      new URL("../examples/recipes/issue-tracker/alignment-terminal.ts", import.meta.url).pathname,
      launch,
    ]);
    let output = "";
    runner.stdout.on("data", (chunk) => {
      output += chunk;
    });
    const pids = () =>
      output
        .split("\n")
        .filter((line) => /^\d+$/.test(line))
        .map(Number);
    try {
      for (let i = 0; i < 100 && pids().length < 2; i++) await delay(25);
      assert.equal(pids().length, 2);
      const unrelated = Number(/unrelated:(\d+)/.exec(output)?.[1]);
      assert.ok(unrelated > 1);
      const supervisor = Number(/supervisor:(\d+)/.exec(output)?.[1]);
      assert.ok(supervisor > 1);
      if (killed === "runner") assert.ok(runner.kill("SIGKILL"));
      else assert.equal(spawnSync(launcher, ["alignment", "/bin/kill", "-KILL", String(supervisor)]).status, 0);
      for (let i = 0; i < 100 && !existsSync(`${external}.done`); i++) await delay(25);
      assert.ok(existsSync(`${external}.done`));
      assert.equal(readlinkSync(`${external}.done`), `${launch}.result`);
      assert.equal(JSON.parse(readFileSync(`${launch}.result`, "utf8")).status, null);
      const decoy = spawnSync("/bin/ps", ["-p", String(unrelated), "-o", "stat="], { encoding: "utf8" });
      assert.equal(decoy.status, 0);
      assert.match(decoy.stdout.trim(), /^[^Z]/);
      for (const pid of pids()) {
        const result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
        assert.ifError(result.error);
        assert.equal(result.stderr, "");
        assert.ok(result.status === 1 || (result.status === 0 && result.stdout.trim().startsWith("Z")));
      }
    } finally {
      const unrelated = Number(/unrelated:(\d+)/.exec(output)?.[1]);
      const cleanup = unrelated > 1 ? [...pids(), unrelated] : pids();
      for (const pid of cleanup.reverse()) spawnSync(launcher, ["alignment", "/bin/kill", "-KILL", String(pid)]);
      runner.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });

test("supervisor death before authorization leaves no launched Pi", { skip: !launcher, timeout: 8000 }, async () => {
  if (!launcher) return;
  const script = new URL("../examples/recipes/issue-tracker/alignment-supervisor.ts", import.meta.url).pathname;
  const child = spawn(
    launcher,
    ["alignment", process.execPath, script, "00000000-0000-4000-8000-000000000001", "/bin/echo", "launched"],
    { stdio: ["ignore", "pipe", "inherit", "pipe", "pipe"] },
  );
  let stdout = "";
  child.stdout?.on("data", (chunk) => {
    stdout += chunk;
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const control = child.stdio[4];
  let frame = "";
  control?.on("data", (chunk) => {
    frame += chunk;
  });
  try {
    for (let i = 0; i < 100 && !frame.includes("\n"); i++) await delay(25);
    const ready = JSON.parse(frame.split("\n")[0]);
    try {
      assert.ok(ready.group > 1);
      assert.equal(
        spawnSync("/bin/ps", ["-p", String(ready.group), "-o", "pgid="], { encoding: "utf8" }).stdout.trim(),
        String(ready.group),
      );
    } finally {
      if (ready.ready > 1) spawnSync(launcher, ["alignment", "/bin/kill", "-KILL", String(ready.ready)]);
    }
    await closed;
    assert.equal(stdout, "");
    for (let i = 0; i < 100; i++) {
      const probe = spawnSync("/bin/ps", ["-p", String(ready.group), "-o", "stat="], { encoding: "utf8" });
      assert.ifError(probe.error);
      if (probe.status === 1 || probe.stdout.trim().startsWith("Z")) return;
      await delay(25);
    }
    assert.fail("Idle wrapper survived its supervisor");
  } finally {
    if (control && "destroy" in control) control.destroy();
    child.kill();
  }
});

for (const suffix of ["verified", "result.tmp", "partial"] as const)
  test(`runner loss recovers a result at ${suffix}`, () => {
    const dir = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "alignment-verified-"));
    const launch = join(dir, "launch");
    const external = join(dir, "external");
    const verified = JSON.stringify({ status: 0, transcript: "receipt", hungUp: false });
    writeFileSync(launch, JSON.stringify({ external }));
    // A torn group write cannot authorize Pi or block recovery.
    if (suffix === "partial") writeFileSync(`${launch}.group.tmp`, "");
    writeFileSync(
      `${launch}.${suffix === "partial" ? "result.tmp" : suffix}`,
      suffix === "partial" ? verified.slice(0, -1) : verified,
    );
    symlinkSync("started:fixture", `${external}.claim`);
    try {
      const watcher = spawnSync(
        process.execPath,
        [
          new URL("../examples/recipes/issue-tracker/alignment-terminal.ts", import.meta.url).pathname,
          launch,
          "started:fixture",
        ],
        { input: "", encoding: "utf8", timeout: 5000 },
      );
      assert.equal(watcher.status, 0, watcher.stderr);
      assert.equal(
        readFileSync(`${external}.done`, "utf8"),
        suffix === "partial" ? JSON.stringify({ status: null, transcript: "", hungUp: false }) : verified,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
