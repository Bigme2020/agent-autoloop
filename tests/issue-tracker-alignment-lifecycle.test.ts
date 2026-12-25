// Failure modes: a follow-up settles a dispatched round, an abort loses input, or Pi reuses stale materials.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { Duplex } from "node:stream";
import { test } from "node:test";

const extension = new URL("../examples/recipes/issue-tracker/alignment-lifecycle.ts", import.meta.url).href;
const material = new URL("../examples/recipes/issue-tracker/material-input-extension.ts", import.meta.url).href;

test("alignment lifecycle reports start, interruption, resume and pause", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import install from ${JSON.stringify(extension)};
    const handlers = new Map();
    let pause;
    let exits = 0;
    install({on:(name, fn)=>handlers.set(name, fn), registerCommand:(name, command)=>{ if(name === 'pause') pause=command.handler; }});
    const ctx = { shutdown(){ exits++; }, abort(){}, sessionManager:{getEntries:()=>[]} };
    handlers.get('agent_start')({}, ctx);
    handlers.get('agent_settled')({aborted:true}, ctx);
    handlers.get('agent_start')({}, ctx);
    pause('', ctx);
    if (exits !== 1) process.exitCode = 2;
  `,
    ],
    { stdio: ["ignore", "pipe", "pipe", "ignore", "pipe"], encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.ok(child.output[4]);
  assert.deepEqual(
    child.output[4]
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).kind),
    ["started", "interrupted", "resumed", "paused"],
  );
});

async function nativePi(commands: object[], scenario: string) {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from 'node:assert/strict';
    import { EventEmitter } from 'node:events';
    import install from ${JSON.stringify(extension)};
    import materials from ${JSON.stringify(material)};
    const handlers = new Map();
    let pause, message, busy = false, aborts = 0;
    const ctx = {
      shutdown() { assert.fail('Pi closed'); },
      abort() { aborts++; },
      isIdle: () => !busy,
      sessionManager: { getEntries: () => [{type:'message', message}] },
      ui: { getEditorText: () => '草稿', setEditorText() { assert.fail('draft changed'); }, notify: text => notice(text) },
    };
    const fire = (name, event = {}) => handlers.get(name)(event, ctx);
    const input = (text, source = 'interactive') => fire('input', {text, source})?.action;
    const start = () => { busy = true; fire('agent_start'); };
    function settle(text, aborted = false, stopReason = 'stop') {
      message = {role:'assistant', stopReason, content:[{type:'text',text}]};
      busy = false;
      fire('agent_settled', {aborted});
    }
    const prompts = [], supplements = [];
    const pi = {
      events: new EventEmitter(),
      on: (name, fn) => handlers.set(name, fn),
      registerCommand: (name, command) => {if(name === 'pause') pause = () => command.handler('',ctx);},
      sendUserMessage(text) {
        assert.notEqual(input(text, 'extension'), 'handled');
        prompts.push(text);
        start();
      },
      sendMessage(message, options) {
        supplements.push(message);
        if (!busy && options.triggerTurn) start();
      },
    };
    materials(pi);
    install(pi);
    fire('session_start', {reason:'startup'});
    assert.notEqual(input('首轮任务'), 'handled');
    start();
    ${scenario}
  `,
    ],
    {
      env: { ...process.env, AGENT_AUTOLOOP_NATIVE: "1" },
      stdio: ["ignore", "ignore", "pipe", "ignore", "pipe"],
      timeout: 5000,
    },
  );
  const channel = child.stdio[4];
  assert.ok(channel instanceof Duplex);
  let error = "";
  assert.ok(child.stderr);
  child.stderr.on("data", (chunk) => (error += chunk));
  const frames: object[] = [];
  createInterface({ input: channel }).on("line", (line) => frames.push(JSON.parse(line)));
  channel.write(commands.map((command) => JSON.stringify(command) + "\n").join(""));
  const [status] = await once(child, "close");
  assert.equal(status, 0, error);
  return frames;
}

test("native Pi keeps the draft, separates discussion from receipts and replaces even successful fd3 reads", async () => {
  const round = { kind: "round", round: "two", prompt: "核实验收", material: '{"answer":"第\u2028二轮"}' };
  const frames = await nativePi(
    [
      { kind: "discuss", text: "为什么？" },
      round,
      { kind: "notice", text: "已派单" },
      round,
      { kind: "notice", text: "完成" },
      { ...round, round: "three" },
      { kind: "notice", text: "无新答复" },
    ],
    `
    start();
    assert.notEqual(input('运行中补充'), 'handled');
    settle('请确认');
    settle('重复');
    assert.equal(input('为什么？'), 'handled');
    function notice(text) {
      if (text === '已派单') {
        assert.deepEqual(prompts, ['为什么？']);
        assert.equal(fire('tool_call', {toolName:'edit'}).block, true);
        settle('追问答复');
        return;
      }
      if (text === '无新答复') {
        fire('agent_settled', {aborted:false});
        fire('session_shutdown', {reason:'quit'});
        return;
      }
      assert.equal(text, '完成');
      assert.deepEqual(prompts,['为什么？', '核实验收']);
      for(const isError of [false,true]) {
        const result = fire('tool_result', {toolName:'read',input:{path:'/dev/fd/3'},isError});
        assert.deepEqual(JSON.parse(result.content[0].text), {answer:'第\u2028二轮'});
      }
      assert.ok(!fire('tool_call', {toolName:'edit'})?.block);
      settle('已完成');
      assert.equal(input('交付后追问'), 'handled');
    }
  `,
  );
  assert.deepEqual(frames, [
    { kind: "native" },
    { kind: "started" },
    { kind: "completed", text: "请确认" },
    { kind: "input", text: "为什么？" },
    { kind: "started", round: "two" },
    { kind: "completed", round: "two", text: "已完成" },
    { kind: "input", round: "two", text: "交付后追问" },
    { kind: "started", round: "three" },
    { kind: "failed", round: "three" },
  ]);
});

test("native Pi waits for abort settlement before reporting pause and preserves immediate input exactly once", async () => {
  const round = (round: string) => ({ kind: "round", round, prompt: "继续", material: "{}" });
  const frames = await nativePi(
    [
      round("two"),
      { kind: "pause" },
      { kind: "notice", text: "暂停" },
      round("three"),
      { kind: "notice", text: "失败" },
    ],
    `
    ctx.signal = AbortSignal.abort();
    assert.equal(input('刚刚打断'), 'handled');
    settle('部分结果', true);
    ctx.signal = undefined;
    function notice(text) {
      if (text === '暂停') {
        pause();
        assert.equal(aborts, 1);
        assert.equal(input('接着做'), 'handled');
        settle('部分结果', true);
        settle('迟到的答复');
        return;
      }
      settle('上次答复', false, 'error');
      fire('session_shutdown', {reason:'quit'});
    }
  `,
  );
  assert.deepEqual(frames, [
    { kind: "native" },
    { kind: "started" },
    { kind: "interrupted" },
    { kind: "input", text: "刚刚打断" },
    { kind: "started", round: "two" },
    { kind: "paused", round: "two" },
    { kind: "input", round: "two", text: "接着做" },
    { kind: "started", round: "three" },
    { kind: "failed", round: "three" },
  ]);
});

test("workbench text is accepted as data and idle discussion cannot use tools or switch sessions", async () => {
  const frames = await nativePi(
    [
      { kind: "supplement", id: "1", text: "/pause" },
      { kind: "notice", text: "结算" },
      { kind: "supplement", id: "2", text: "!touch x" },
      { kind: "notice", text: "追问" },
    ],
    `
    function notice(text) {
      if (text === '结算') return settle('待确认');
      assert.equal(busy,true);
      assert.deepEqual(prompts,[]);
      assert.ok(supplements[0].content.includes('/pause'));
      assert.ok(supplements[1].content.includes('!touch x'));
      assert.equal(fire('tool_call', {toolName:'bash'}).block, true);
      settle('讨论中');
      ctx.ui.notify = () => {};
      for (const name of ['session_before_switch','session_before_fork','session_before_tree'])
        assert.equal(fire(name).cancel, true);
      fire('session_shutdown', {reason:'quit'});
    }
  `,
  );
  assert.deepEqual(frames, [
    { kind: "native" },
    { kind: "started" },
    { kind: "received", id: "1" },
    { kind: "completed", text: "待确认" },
    { kind: "received", id: "2" },
  ]);
});

test("pause during a discussion stops the pending round before its prompt and tools run", async () => {
  const frames = await nativePi(
    [
      { kind: "discuss", text: "为什么？" },
      { kind: "round", round: "two", prompt: "继续", material: "{}" },
      { kind: "pause" },
      { kind: "notice", text: "处置" },
    ],
    `
    settle('请确认');
    function notice() {
      assert.equal(aborts,1);
      assert.equal(fire('tool_call',{toolName:'edit'}).block, true);
      settle('无关', true);
      assert.deepEqual(prompts,['为什么？']);
      fire('session_shutdown', {reason:'quit'});
    }
  `,
  );
  assert.deepEqual(frames, [
    { kind: "native" },
    { kind: "started" },
    { kind: "completed", text: "请确认" },
    { kind: "paused", round: "two" },
  ]);
});
