// Failure mode: a received mention creates an empty terminal or returns a receipt without running Pi in that workspace.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, afterEach, test } from "node:test";
import { setup } from "./helpers.ts";
import { hubClient } from "../protocol/client.ts";

const home = setup("feishu-pi");
const tasks = join(home, "tasks");
mkdirSync(tasks);
const cmux = join(home, "cmux");
const pi = join(home, "pi");
const calls = join(home, "cmux-calls");
const piCall = join(home, "pi-call");
const childPid = join(home, "fake-terminal-pid");
afterEach(() => {
  if (!existsSync(childPid)) return;
  for (const line of readFileSync(childPid, "utf8").trim().split("\n")) {
    const pid = Number(line);
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid fake terminal PID");
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
    }
  }
});
writeFileSync(
  cmux,
  `#!${process.execPath}
const fs=require('node:fs'),cp=require('node:child_process');
const args=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args)+'\\n');
const recorded=fs.readFileSync(${JSON.stringify(calls)},'utf8').trim().split('\\n').map(JSON.parse).filter(args=>args.includes('new-workspace'));
function value(args, flag) { return args[args.indexOf(flag)+1]; }
function terminal(command, cwd, workspace, surface) {
  const fd=fs.openSync(${JSON.stringify(join(home, "terminal.log"))},'a');
  const child=cp.spawn('/bin/sh',['-c','exec '+command],{cwd,detached:true,stdio:['ignore',fd,fd],env:{...process.env,CMUX_WORKSPACE_ID:workspace,CMUX_SURFACE_ID:surface}});
  fs.closeSync(fd);
  if(child.pid) fs.appendFileSync(${JSON.stringify(childPid)},String(child.pid)+'\\n');
  child.unref();
}
let out={};
if(args.includes('list-windows')) out=[{id:'window-1',key:true}];
else if(args.includes('list-workspaces')) out={workspaces:recorded.map((call,index)=>({id:'workspace-'+(index+1),description:value(call,'--description')}))};
else if(args.includes('workspace-group')) out={group:{id:'automatic'}};
else if(args.includes('new-workspace')) {
  out={workspace_id:'workspace-'+recorded.length};
  terminal(value(args,'--command'),value(args,'--cwd'),out.workspace_id,'surface-'+recorded.length);
} else if(args.includes('respawn-pane')) {
  const workspace=value(args,'--workspace');
  const call=recorded[Number(workspace.split('-').at(-1))-1];
  terminal(value(args,'--command'),value(call,'--cwd'),workspace,value(args,'--surface'));
} else if(args.includes('list-panes')) out={panes:[{id:'pane-1'}]};
else if(args.includes('list-pane-surfaces')) out={surfaces:[{id:value(args,'--workspace').replace('workspace','surface')}]};
console.log(JSON.stringify(out));
`,
  { mode: 0o700 },
);
writeFileSync(
  pi,
  `#!${process.execPath}
const fs=require('node:fs');
const context=fs.readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT,'utf8');
const events=JSON.parse(context).events;
const event=events.find(event=>event.id.startsWith('om_episode_'))||events[0];
const log=${JSON.stringify(piCall)};
const get=(flag)=>process.argv[process.argv.indexOf(flag)+1];
const resume=process.argv.includes('--session')?get('--session'):undefined;
const session=resume?JSON.parse(fs.readFileSync(resume,'utf8').split('\\n',1)[0]).id:get('--session-id');
if(!resume) fs.writeFileSync(require('node:path').join(get('--session-dir'), 'test_'+session+'.jsonl'),JSON.stringify({type:'session',id:session,cwd:process.cwd()})+'\\n');
const previous=fs.existsSync(log)?fs.readFileSync(log,'utf8'):'';
fs.appendFileSync(log,JSON.stringify({pid:process.pid,args:process.argv.slice(2),cwd:process.cwd(),workspace:process.env.CMUX_WORKSPACE_ID,context,session,snapshot:event.id.startsWith('om_episode_')?JSON.parse(fs.readFileSync(require('node:path').join(${JSON.stringify(join(home, "episode", "messages"))},event.id+'.json'),'utf8')):null})+'\\n');
if(event.id==='om_cancel'||(event.id==='om_interrupted'&&!previous.includes('om_interrupted'))) {
  process.on('SIGTERM',()=>{});
  setInterval(()=>{},1000);
} else {
  if (event.id==='om_resume_base') while (!fs.existsSync(${JSON.stringify(join(home, "finish-parent"))})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
  if (event.id==='om_recover') while (!fs.existsSync(${JSON.stringify(join(home, "finish-recover"))})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
  const text=event.id==='om_repair'?(process.argv.at(-1).startsWith('你上一条消息的回执读不懂')?'修好了回执':'已做完\\n\\n\\x60\\x60\\x60agent-autoloop\\n{bad\\n\\x60\\x60\\x60'):event.id==='om_episode_root'?'收到提及\\n\\n\\x60\\x60\\x60agent-autoloop\\n'+JSON.stringify({notice:[{title:'提及通知',text:'已收到'}],ask:[{title:'请确认',text:'继续处理？',options:['继续','停止']}]})+'\\n\\x60\\x60\\x60':event.id==='om_recover'?'回执已找回':event.id==='om_retry'&&!previous.includes('om_retry')?'没跑成：临时故障':'处理完成';
  console.log(JSON.stringify({type:'message_end',message:{role:'assistant',content:[{type:'text',text}]}}));
  console.log(JSON.stringify({type:'agent_end'}));
}
`,
  { mode: 0o700 },
);
for (const script of [cmux, pi]) assert.equal(spawnSync(process.execPath, ["--check", script]).status, 0);
Object.assign(process.env, { FEISHU_PI_CMUX: cmux, FEISHU_PI_COMMAND: pi });
process.env.AGENT_AUTOLOOP_RULES = join(home, "rules.json");
writeFileSync(
  process.env.AGENT_AUTOLOOP_RULES,
  JSON.stringify({
    sources: { "feishu-mentions": { name: "飞书提及" } },
    channels: { feishu: { name: "飞书", answerers: ["ou_owner"] } },
    agents: { pi: { name: "Pi", worker: "local", use: "feishu-pi", access: "read" } },
    rules: [
      {
        name: "提及",
        when: { source: "feishu-mentions", types: ["mention.received"] },
        to: "pi",
        cwd: tasks,
        prompt: "处理本轮资料。",
        parallel: 2,
      },
    ],
  }),
);
const runtime = await import("../host/runtime.ts");
const { serve } = await import("../host/http.ts");
const { createWorker } = await import("../worker/worker.ts");
const { default: feishuPi } = await import("../plugins/feishu-pi/agent.ts");
const { alignmentEntry } = await import("../examples/recipes/issue-tracker/cmux.ts");
const sourceKey = runtime.addKey("source", "feishu-mentions");
const workerKey = runtime.addKey("worker", "local");
const ownerKey = runtime.addKey("owner", "owner");
const channelKey = runtime.addKey("channel", "feishu");
const realNow = Date.now;
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;
after(() => {
  Date.now = realNow;
});
const server = serve(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const address = server.address();
assert.ok(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}`;
const source = hubClient(url, sourceKey);
const owner = hubClient(url, ownerKey);
const makeWorker = () => createWorker({ hub: hubClient(url, workerKey), name: "local", wait: 0 });
const worker = makeWorker();
const invocations = () =>
  existsSync(piCall)
    ? readFileSync(piCall, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
const dispatch = (id: string) => source.event({ id, subject: id, type: "mention.received", summary: "资料文字" });
async function until(run: typeof worker, check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 350; i++) {
    await run.tick();
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail("飞书轮次未在规定时间内到达预期状态");
}

test("an unreadable receipt does not hide the process record from worker recovery", () => {
  const dir = join(home, "recovery-records");
  mkdirSync(dir);
  const tracked = { pid: 12345, marker: `autoloop-pi:${"a".repeat(32)}` };
  writeFileSync(join(dir, "terminal-1.process.json"), JSON.stringify(tracked));
  writeFileSync(join(dir, "terminal-1.receipt.json"), "invalid JSON");
  const recovered = feishuPi.recover(dir, 1);
  assert.deepEqual(recovered.process, tracked);
  assert.equal(recovered.result, undefined);
});

async function episodeTest() {
  const dir = join(home, "episode");
  mkdirSync(dir);
  const fixture = join(dir, "fixture.json");
  const sent = join(dir, "sent.jsonl");
  const key = join(dir, "key");
  writeFileSync(key, sourceKey);
  writeFileSync(
    join(dir, "mentions.json"),
    JSON.stringify({
      owner: "ou_owner",
      chats: ["oc_test"],
      senders: [],
      startAt: "2020-01-01T00:00:00Z",
      hubUrl: url,
      keyFile: key,
    }),
  );
  const lark = join(dir, "lark-cli");
  writeFileSync(
    lark,
    `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
if(args[0]==='auth') console.log(JSON.stringify({identity:'user',userOpenId:'ou_owner'}));
else if(args[0]==='api') { const p=JSON.parse(args[args.indexOf('--params')+1]); const id=p.message_ids[0]; console.log(JSON.stringify({code:0,data:{items:[{message_id:id,parent_id:id==='om_episode_reply'?'om_episode_root':''}]}})); }
else if(args.includes('+messages-search')) console.log(JSON.stringify({identity:'user',data:{messages:JSON.parse(fs.readFileSync(${JSON.stringify(fixture)},'utf8')),has_more:false}}));
else if(args[0]==='event') { let sent=false; setInterval(()=>{if(sent||!fs.existsSync(${JSON.stringify(sent)}))return; const rows=fs.readFileSync(${JSON.stringify(sent)},'utf8').trim().split('\\n').map(JSON.parse); const ask=rows.find(x=>x.card.header.title.content==='请确认'); if(!ask)return; sent=true; setTimeout(()=>console.log(JSON.stringify({action_value:JSON.stringify(ask.card.body.elements.find(x=>x.behaviors).behaviors[0].value),operator_id:'ou_owner',message_id:'om_card_'+ask.id})),300);},25); }
else { let body=''; process.stdin.on('data',x=>body+=x); process.stdin.on('end',()=>{if(args.includes('+messages-send')) {const id=Number(args[args.indexOf('--idempotency-key')+1].split('-').at(-1)); fs.appendFileSync(${JSON.stringify(sent)},JSON.stringify({id,card:JSON.parse(body)})+'\\n'); console.log(JSON.stringify({data:{message_id:'om_card_'+id}}));} else console.log('{}');}); }
`,
    { mode: 0o700 },
  );
  const msg = (id: string, content: string) => ({
    message_id: id,
    chat_id: "oc_test",
    sender: { id: "ou_sender", sender_type: "user" },
    content,
    msg_type: "text",
    create_time: "2024-01-01T00:00:00Z",
    mentions: [{ id: "ou_owner" }],
  });
  const collect = async (messages: unknown[]) => {
    writeFileSync(fixture, JSON.stringify(messages));
    const child = spawn(
      process.execPath,
      [join(import.meta.dirname, "../examples/recipes/feishu-mentions/collect.ts"), join(dir, "mentions.json")],
      { env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: "", PATH: `${dir}${delimiter}${process.env.PATH}` } },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0, output);
  };
  const channel = hubClient(url, channelKey);
  const feishu = (await import("../plugins/feishu/channel.ts")).default;
  const stop = new AbortController();
  const delivery = feishu({
    hub: { ...channel, nextCard: () => channel.nextCard(1) },
    options: { user: "ou_owner", lark },
    log: () => {},
    signal: stop.signal,
  });
  const episode = () =>
    invocations().filter((call) =>
      JSON.parse(call.context).events.some((event: { id: string }) => event.id.startsWith("om_episode_")),
    );
  try {
    await collect([msg("om_episode_root", "原始内容")]);
    await until(worker, () => episode().length === 1 && worker.entries().length === 0);
    for (let i = 0; i < 200; i++) {
      const state = await owner.state();
      if (
        [...state.cards, ...state.recentCards].some(
          (card: { title: string; state: string }) => card.title === "请确认" && card.state === "decided",
        )
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const state = await owner.state();
    assert.ok(
      [...state.cards, ...state.recentCards].some(
        (card: { title: string; state: string }) => card.title === "请确认" && card.state === "decided",
      ),
      JSON.stringify(state.cards),
    );
    const cards = readFileSync(sent, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(cards.some((row) => row.card.header.title.content === "提及通知"));
    assert.ok(cards.some((row) => row.card.header.title.content === "请确认"));
    await collect([msg("om_episode_root", "原始内容"), msg("om_episode_reply", "回复内容")]);
    await until(
      worker,
      () =>
        episode().some((call) =>
          JSON.parse(call.context).events.some((event: { id: string }) => event.id === "om_episode_reply"),
        ) && worker.entries().length === 0,
    );
    const root = episode().find((call) =>
      JSON.parse(call.context).events.some((event: { id: string }) => event.id === "om_episode_root"),
    );
    const reply = episode().find((call) =>
      JSON.parse(call.context).events.some((event: { id: string }) => event.id === "om_episode_reply"),
    );
    assert.equal(root.snapshot.content, "原始内容");
    assert.equal(reply.snapshot.content, "回复内容");
    assert.equal(reply.snapshot.message_id, "om_episode_reply");
    assert.equal(reply.snapshot.subject, "om_episode_root");
    assert.equal(reply.workspace, root.workspace);
  } finally {
    stop.abort();
    await delivery;
  }
}

test("a mention runs Pi in its automatic workspace and returns its receipt", async () => {
  await source.event({
    id: "om_1",
    type: "mention.received",
    subject: "om_1",
    summary: "资料文字",
    detail: "private task material",
  });
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    if (existsSync(piCall) && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(existsSync(piCall), "Pi must actually execute in the workspace");
  const [invocation] = invocations();
  assert.equal(invocation.workspace, "workspace-1");
  assert.ok(realpathSync(invocation.cwd).startsWith(`${realpathSync(tasks)}/`));
  const sessionIndex = invocation.args.indexOf("--session-id");
  assert.ok(sessionIndex >= 0);
  assert.match(invocation.args[sessionIndex + 1], /^[0-9a-f-]{36}$/i);
  assert.ok(invocation.args.includes("--session-dir"));
  assert.match(invocation.context, /private task material/);
  assert.ok(!invocation.args.some((arg: string) => arg.includes("private task material")));
  const cmuxCalls: string[][] = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const group = cmuxCalls.find((args) => args.includes("workspace-group"));
  assert.ok(group);
  assert.equal(group[group.indexOf("--name") + 1], "自动");
  assert.ok(group.includes("create"));
  assert.equal(group[group.indexOf("--idempotency-key") + 1], "agent-autoloop-automatic");
  const created = cmuxCalls.find((args) => args.includes("new-workspace"));
  assert.ok(created);
  assert.equal(created[created.indexOf("--group") + 1], "automatic");
  const state = await owner.state();
  assert.ok(state.runs.some((run: { summary?: string }) => run.summary === "处理完成"));
});

test("duplicate deliveries do not run again and a retry uses the original workspace and session", async () => {
  const tracker = alignmentEntry({
    command: cmux,
    stateDir: join(home, "tracker"),
    itemId: "tracker-1",
    title: "测试",
    cwd: tasks,
    openCommand: "pi --resume",
  });
  const find = () => invocations().filter((call) => JSON.parse(call.context).events[0].id === "om_retry");
  await dispatch("om_retry");
  const duplicate = await dispatch("om_retry");
  assert.equal(duplicate.duplicate, true);
  await until(worker, () => find().length === 1 && worker.entries().length === 0);
  const [first] = find();
  assert.notEqual(first.workspace, invocations()[0].workspace);
  assert.notEqual(first.workspace, tracker.workspace);
  const groupCalls = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line) as string[]);
  const grouped = groupCalls.filter((argv) => argv.includes("new-workspace"));
  assert.equal(grouped.length, 3);
  assert.ok(grouped.every((argv) => argv[argv.indexOf("--group") + 1] === "automatic"));
  assert.notEqual(first.session, invocations()[0].session);
  clockOffset += 6 * 60_000;
  runtime.tick();
  await until(worker, () => find().length === 2 && worker.entries().length === 0);
  const [, retried] = find();
  assert.equal(retried.workspace, first.workspace);
  assert.equal(retried.session, first.session);
  assert.notEqual(retried.pid, first.pid);
  assert.equal((await owner.state()).runs.filter((run: { summary?: string }) => run.summary === "处理完成").length, 2);
});

test("if the cmux runner dies, the live Pi is stopped before the attempt can settle and retry", async () => {
  await dispatch("om_interrupted");
  const find = () => invocations().filter((call) => JSON.parse(call.context).events[0].id === "om_interrupted");
  await until(worker, () => find().length === 1);
  const [first] = find();
  const terminal = Number(readFileSync(childPid, "utf8").trim().split("\n").at(-1));
  process.kill(terminal, "SIGKILL");
  try {
    await until(worker, () => worker.entries().length === 0);
    assert.throws(() => process.kill(first.pid, 0), { code: "ESRCH" });
    clockOffset += 6 * 60_000;
    runtime.tick();
    await until(worker, () => find().length === 2 && worker.entries().length === 0);
    const [, second] = find();
    assert.equal(second.workspace, first.workspace);
    assert.equal(second.session, first.session);
  } finally {
    try {
      process.kill(first.pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
    }
  }
});

test("if the wrapper dies, the worker waits for the terminal to publish a completed receipt", async () => {
  await dispatch("om_recover");
  const received = () => invocations().filter((call) => JSON.parse(call.context).events[0].id === "om_recover");
  await until(worker, () => received().length === 1);
  const [{ pid, dir, turn }] = worker.entries();
  assert.ok(pid);
  const terminal = Number(readFileSync(childPid, "utf8").trim().split("\n").at(-1));
  const saved = join(dir, `terminal-${turn}.receipt.json`);
  const restarted = makeWorker();
  process.kill(terminal, "SIGSTOP");
  process.kill(-pid, "SIGSTOP");
  try {
    writeFileSync(join(home, "finish-recover"), "");
    const [{ pid: pi }] = received();
    const alive = () => spawnSync("ps", ["-p", String(pi), "-o", "pid="], { stdio: "ignore" }).status === 0;
    for (let i = 0; i < 160 && alive(); i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(alive(), false, "Pi exited before the wrapper was killed");
    process.kill(pid, "SIGKILL");
    await restarted.tick();
    await restarted.tick();
    assert.equal(restarted.entries().length, 1, "the terminal is still writing the result");
    assert.equal(existsSync(saved), false);
  } finally {
    process.kill(terminal, "SIGCONT");
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
    }
  }
  await until(restarted, () => restarted.entries().length === 0);
  assert.equal(received().length, 1);
  assert.ok(existsSync(saved), readFileSync(join(home, "terminal.log"), "utf8"));
  assert.ok((await owner.state()).runs.some((run: { summary?: string }) => run.summary === "回执已找回"));
});

test("a verified reply waits for the original task, resumes its Pi session, and cannot silently replace it", async () => {
  const subject = "om_resume_base";
  const run = () => invocations().filter((call) => JSON.parse(call.context).events[0].subject === subject);
  const reply = (id: string) => source.event({ id, type: "mention.received", subject, summary: "补充资料" });
  await dispatch(subject);
  await until(worker, () => run().length === 1);
  try {
    await reply("om_resume_reply");
    assert.equal((await reply("om_resume_reply")).duplicate, true);
    const restarted = makeWorker();
    await restarted.tick();
    assert.equal(run().length, 1);
    writeFileSync(join(home, "finish-parent"), "");
    await until(restarted, () => run().length === 2 && restarted.entries().length === 0);
    const [first, second] = run();
    const arg = (call: { args: string[] }, flag: string) => call.args[call.args.indexOf(flag) + 1];
    assert.equal(first.workspace, second.workspace);
    const sessionFile = join(arg(first, "--session-dir"), `test_${arg(first, "--session-id")}.jsonl`);
    assert.equal(arg(second, "--session"), sessionFile);
    assert.match(second.context, /om_resume_reply/);
    rmSync(sessionFile);
    const recoveryCard = async () =>
      (await owner.state()).cards.find(
        (card: { id: number; title: string; state: string }) =>
          card.title === "请恢复原来的 Pi 会话" && card.state === "open",
      );
    await reply("om_resume_no_session");
    await until(restarted, async () => restarted.entries().length === 0 && !!(await recoveryCard()));
    assert.equal(run().length, 2, "a reply must not generate a new Pi session if the original disappeared");
    const waiting = await recoveryCard();
    assert.ok(waiting, "the owner gets the recovery instructions in a card");
    assert.deepEqual(waiting.options, ["已恢复，继续", "稍后恢复"]);
    await reply("om_resume_queued_while_waiting");
    await owner.answer(waiting.id, { choice: 1 });
    await restarted.tick();
    await until(restarted, () => restarted.entries().length === 0);
    const pending = JSON.parse(readFileSync(join(first.cwd, "pending-session.json"), "utf8"));
    assert.ok(pending.some((event: { id: string }) => event.id === "om_resume_queued_while_waiting"));
    await reply("om_resume_ask_again");
    await until(restarted, async () => {
      const card = await recoveryCard();
      return restarted.entries().length === 0 && !!card && card.id !== waiting.id;
    });
    const ready = await recoveryCard();
    assert.ok(ready);
    writeFileSync(sessionFile, JSON.stringify({ type: "session", id: first.session, cwd: first.cwd }) + "\n");
    await owner.answer(ready.id, { choice: 0 });
    await until(restarted, () => run().length === 3 && restarted.entries().length === 0);
    assert.equal(arg(run()[2], "--session"), sessionFile);
  } finally {
    writeFileSync(join(home, "finish-parent"), "");
  }
});

test("Pi repairs the receipt in its original session without a link", async () => {
  await dispatch("om_repair");
  const runs = () => invocations().filter((call) => JSON.parse(call.context).events[0].id === "om_repair");
  await until(worker, () => runs().length === 2 && worker.entries().length === 0);
  const [first, repaired] = runs();
  assert.equal(repaired.session, first.session);
  assert.match(repaired.args.at(-1), /^你上一条消息的回执读不懂/);
  assert.ok(repaired.args.includes("--no-tools"));
  assert.ok((await owner.state()).runs.some((row: { summary?: string }) => row.summary === "修好了回执"));
});

test("a restarted worker cancels the Pi process in the cmux terminal before settling", async () => {
  await dispatch("om_cancel");
  const find = () => invocations().find((call) => JSON.parse(call.context).events[0].id === "om_cancel");
  await until(worker, () => Boolean(find()));
  const [{ run }] = worker.entries();
  await owner.cancel(run);
  const restarted = makeWorker();
  await until(restarted, () => restarted.entries().length === 0);
  assert.throws(() => process.kill(find().pid, 0), { code: "ESRCH" });
  const state = await owner.state();
  assert.ok(state.runs.some((row: { summary?: string }) => row.summary === "已停止"));
});

test("collector, worker and Feishu channel carry a mention and verified reply end to end", episodeTest);
