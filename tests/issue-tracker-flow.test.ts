// Failure mode: a successful delivery lacks a run-bound proof, or a discussion is mistaken for one.
// Failure mode: a co-batched revision can consume a confirmation answer or be lost when an older receipt is replayed.
// Failure mode: a revision loses the delivered session or reuses stale evidence and receipts.
// Failure mode: feedback after a checked delivery is dropped or reruns development instead of resuming a read-only discussion.
// Failure mode: an interrupted native round restarts without consent, loses immediate input, or resumes a different session.
// Failure modes: empty work is offered for verification, check failures leak private output, or isolated B starts another worktree.
// Failure mode: a completed sibling blocks reopening an unfinished project's original development session.
// Failure mode: reusing a development tab loses its protected reopen command and prevents manual continuation.
// Failure mode: one confirmed multi-project assignment starts fewer than one scoped development round per ready project.
// Failure mode: partially blocked work hides dependencies or offers the wrong scope for confirmation.
// Failure mode: opt-in analysis creates or fetches a development worktree before A starts.
// Failure mode: a screenshot scope change reruns B, or unrelated text can send B back to A.
// Failure modes: a production screenshot question never reaches its original interactive development terminal, or a losing terminal answer repeats a card-first approval.
// Failure mode: an old agreement answered during replacement publication starts development after the new agreement is published.
// Failure mode: publishing a replacement final agreement leaves its predecessor answerable or closes an unrelated same-text question.
// Failure modes: a ruled parent pauses over an unrelated child allocation, or a stale ruling strands an uninstalled intent after a scope split.
// Failure modes: a retained rewind's old object ID is missed; a split found at the final eligibility check or during recovery strands an uninstalled intent; a confirmed out-of-scope child's document blocks the parent.
// Failure modes: rejected receipts and legacy conflicts can leave A permanently blocked or let a stale confirmation start B; operator reconciliation leaves a partial install permanently blocked or loses evidence; material conflicts prematurely start B before every ruling is included in an explicitly confirmed agreement; a design revision changes at the final pre-write check and leaves an intent that blocks realignment; a reopened unassigned terminal child allows partially installed commit recovery to alter the index or publish before scope is resolved; accepted parent scope changes are blocked before realignment or start duplicate child work; a snapshot-less frontend intent with stale screenshot evidence launches B, issues a new screenshot route, or completes a partially installed commit without approved material provenance; confirmed eligibility loss is mistaken for an access outage or replayed into new work; frontend selection can be forged or lost, or commit activity can bypass screenshot approval and actual installation; Git objects, refs or the real index are not hardened before the installed checkpoint; staged edits after an installed commit's lost writeback response are overwritten or block recovery; mixed and repeated wake-ups duplicate work or suppress unrelated questions; a completed claim loses wrapped pending timers; a pending bundle becomes unreachable after its claiming run expires while a late result remains valid; an old development answer restarts work after a newer agreement was accepted; distinct dispatches for one item lose recovery cards during an outage; a successful checked development result is rerun after a tracker outage; a failed development result is cached across hub retries; a cached receipt loses inputs merged into the same run; a claimed job loses its session or pending answers across separate outage turns and deferral; a fresh dispatch hides an agreement or development answer; batched dispatches are stranded or exceed the receipt timer limit; full receipts delay cancellation or moves of imminent timers; cached commit completions lack proof or use indirect HEAD refs.
// Failure modes: a stale wrapped conflict answer reaches A after verified evidence changes, or a lone obsolete answer retries during a stop.
// Failure modes: the parent answer is sampled while still queued, or stopped recovery answers another item's same-title card.
// Failure mode for explicit recovery: a fired dispatch wake coalesced with final confirmation strands the dispatch, including when confirmation is replayed before submission.
// Failure modes: a final agreement decision can be overwritten or replayed, an ordinary answer can consume it,
// a hub restart can lose the winning wake, or interactive B can commit a wrong program result or repeat delivery on replay.
// Failure mode: a manually opened A session holds the lock after a card answer, and the recovery card hides what to do.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer, request } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { once } from "node:events";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test, type TestContext } from "node:test";
import { setup } from "./helpers.ts";
import { screenshotReaderFixture } from "./screenshot-reader-fixture.ts";
import { hubClient } from "../protocol/client.ts";
import { readMessage, resultFrom } from "../worker/contract.ts";
import { alignmentSession } from "../examples/recipes/issue-tracker/cmux.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
import { poll } from "../examples/recipes/issue-tracker/poll.ts";
import { proveLocalCommitInstall } from "../examples/recipes/issue-tracker/local-install-proof.ts";
import { publishRealignmentProgress } from "../examples/recipes/issue-tracker/progress.ts";
import { resumeDispatch } from "../examples/recipes/issue-tracker/resume.ts";
import { stopActiveRuns } from "../examples/recipes/issue-tracker/stop-active.ts";
import { stopFencePath } from "../examples/recipes/issue-tracker/stop-fence.ts";
import { lockWorkspace } from "../examples/recipes/issue-tracker/workspace-lock.ts";
import { availabilityTitle } from "../examples/recipes/issue-tracker/continuation-card.ts";
import { executeWorkItemOperation } from "../examples/recipes/issue-tracker/push-task-branch.ts";
import { terminalSlot } from "../examples/recipes/issue-tracker/run-in-terminal.ts";

const screenshotReader = screenshotReaderFixture();
after(screenshotReader.cleanup);
const home = setup("issue-receiver-flow");
const repo = join(home, "hasaki");
execFileSync("git", ["init", "-b", "master", repo]);
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
git("config", "user.name", "Test");
git("config", "user.email", "test@example.invalid");
writeFileSync(join(repo, "file"), "base");
writeFileSync(
  join(repo, "avatar.mjs"),
  "import {readFileSync} from 'node:fs'; console.log(readFileSync('file','utf8'));\n",
);
git("add", "file", "avatar.mjs");
git("commit", "-m", "base");
execFileSync("git", ["clone", "--bare", repo, join(home, "remote.git")]);
git("remote", "add", "origin", join(home, "remote.git"));
const pi = join(home, "fake-pi.mjs"),
  cmux = join(home, "fake-cmux.mjs"),
  itemPath = join(home, "item.json"),
  cmuxState = join(home, "cmux.json"),
  piLog = join(home, "pi.log"),
  configPath = join(home, "receiver.json"),
  launcher = join(home, "fake-launcher.mjs"),
  launchLog = join(home, "launch.log"),
  itemLaunchLog = join(home, "item-launch.log"),
  alignmentOutput = join(home, "alignment-output.txt"),
  developmentOutput = join(home, "development-output.txt"),
  check = join(home, "fake-check.mjs"),
  checkLog = join(home, "check.log"),
  acceptanceOutput = join(home, "acceptance-output.log"),
  developmentEdit = join(home, "development-edit"),
  developmentRefAction = join(home, "development-ref-action.json"),
  checkAction = join(home, "check-action.json"),
  trackerDown = join(home, "tracker-down"),
  progressLog = join(home, "progress.log"),
  developmentContext = join(home, "development-context.json");
const item = {
  id: "ABC-1",
  rootId: "ABC-1",
  parentId: null,
  title: "Avatar",
  type: "ITEM" as const,
  categoryId: "avatar",
  ownerId: "me",
  collaborators: [],
  description: "requirements",
  titleDocumentUrl: null,
  status: "TODO" as const,
  deletedAt: null,
  treeVersion: 1,
};
writeFileSync(itemPath, JSON.stringify(item));
writeFileSync(
  configPath,
  JSON.stringify({
    repo,
    categoryId: "avatar",
    memberId: "me",
    classifierModel: "fake",
    alignmentSkill: "/fake/skill",
    alignmentTools: "read,bash,mcp",
    mcpConfig: "/fake/mcp.json",
    alignmentMcpConfig: "/fake/narrow.json",
    alignmentSessionDir: home,
    interactiveAlignment: false,
    developmentLauncher: launcher,
    developmentSkill: "/ship-logic",
    developmentTools: "read,write,bash",
    developmentSessionDir: home,
    developmentCheck: [check],
    screenshotReader: screenshotReader.reader,
  }),
);
writeFileSync(
  pi,
  `#!${process.execPath}\nimport {readFileSync,appendFileSync,existsSync,writeFileSync,rmSync} from 'node:fs'; import extension from ${JSON.stringify(new URL("../examples/recipes/issue-tracker/receive-extension.ts", import.meta.url).href)}; if(!process.argv.includes('rpc')) {if(!process.argv.includes('/ship-logic')) {const input=JSON.parse(readFileSync(3,'utf8')); if(input.tracker.item.description!=='requirements' && input.tracker.item.description!=='负责人分工：前端' && input.previousTracker?.item.description!=='requirements') process.exit(8);} appendFileSync(process.env.FAKE_PI_LOG,JSON.stringify(process.argv)+'\\n'); const output=process.argv.includes('/ship-logic') ? process.env.FAKE_DEVELOPMENT_OUTPUT ?? '需要确认开发细节\\n\\n\\x60\\x60\\x60agent-autoloop\\n{"ask":[{"title":"开发问题","text":"请选择","options":["继续","稍后"]}]}\\n\\x60\\x60\\x60' : process.env.FAKE_PI_OUTPUT ?? '范围已整理\\n\\n\\x60\\x60\\x60agent-autoloop\\n{"ask":[{"title":"请确认","text":"核对范围","options":["继续","稍后"]}]}\\n\\x60\\x60\\x60'; const lifecycle=process.argv.find(a=>a.endsWith('/alignment-lifecycle.ts')); if (lifecycle && process.argv.includes('/ship-logic')) { const data=JSON.parse(readFileSync(3,'utf8')); writeFileSync(${JSON.stringify(join(home, "agreement.json"))},JSON.stringify(data.agreement)); writeFileSync(${JSON.stringify(developmentContext)},JSON.stringify(data.answers)); } if(lifecycle && existsSync(${JSON.stringify(cmuxState)}+'.cancel-fixture')) { const {spawn}=await import('node:child_process'); const child=spawn(process.execPath,['-e','process.on(\"SIGTERM\",()=>{});setInterval(()=>{},1000)'],{stdio:'ignore'}); writeFileSync(${JSON.stringify(cmuxState)}+'.cancel-fixture.active',JSON.stringify([process.pid,child.pid,process.ppid])); await new Promise(resolve=>child.once('exit',resolve)); } if(lifecycle) { const {default: install}=await import(lifecycle); install({registerCommand(name,command){if(name==='pause' && output==='fixture-pause') command.handler('',{abort(){},shutdown(){}})},on(name,handler){if(name==='agent_settled') handler({aborted:false},{sessionManager:{getEntries:()=>[{type:'message',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:output}]}}]},shutdown(){}});}}); } else {const stop=${JSON.stringify(join(home, "feedback-stop-trigger"))}; if(existsSync(stop) && process.argv.includes('--session')) {writeFileSync(readFileSync(stop,'utf8'),JSON.stringify({id:${JSON.stringify("ABC-3")},title:'Avatar'}));rmSync(stop);} console.log(output);} } else {if(existsSync(${JSON.stringify(trackerDown)})) process.exit(7); const item=JSON.parse(readFileSync(process.env.FAKE_ITEM,'utf8')); let start; extension({events:{emit(_n,r){if(r.tool==='issue_tracker_publish_activity') { appendFileSync(process.env.FAKE_PROGRESS_LOG ?? ${JSON.stringify(progressLog)},JSON.stringify(r.args)+'\\n'); const ledger=process.env.FAKE_PROGRESS_LEDGER ?? ${JSON.stringify(join(home, "progress-ledger.json"))}; const entries=existsSync(ledger)?JSON.parse(readFileSync(ledger,'utf8')):{}; entries[r.args.metadata.idempotencyKey] ??= r.args; writeFileSync(ledger,JSON.stringify(entries)); const lost=${JSON.stringify(join(home, "lose-progress"))}; if(existsSync(lost) && ((readFileSync(lost,'utf8')==='commit' && r.args.data.activity.content.startsWith('本地提交：')) || (readFileSync(lost,'utf8')==='realignment' && r.args.data.activity.content.startsWith('需求已更新')))) { rmSync(lost); r.result=Promise.resolve({ok:false,error:new Error('response lost')}); return; }} const rows=item.children ? [item,...item.children] : [item]; const offset=r.args.metadata?.page?.offset; const body=r.tool==='issue_tracker_search'?{metadata:{page:{offset,total:1,nextOffset:null}},data:{items:[item],treeItems:rows}}:{data:rows.find(row=>row.id===r.args.data.target.id)}; r.result=Promise.resolve({ok:true,result:{details:{mcpResult:{structuredContent:body}}}})}},on(_n,fn){start=fn}}); await start({}, {shutdown(){}});}`,
  { mode: 0o700 },
);
writeFileSync(
  launcher,
  `#!${process.execPath}\nimport {spawn,spawnSync} from 'node:child_process'; import {existsSync,fstatSync,readFileSync,readSync,writeFileSync,appendFileSync} from 'node:fs'; if(process.env.ISSUE_TRACKER_RECEIVER_CONFIG || process.env.ISSUE_TRACKER_SOURCE_KEY_FILE) process.exit(9); const phase=process.argv[2]; if(phase==='preflight') {console.log(JSON.stringify({uid:process.getuid()+1,writable:[]})); process.exit(0);} appendFileSync(process.env.FAKE_LAUNCH_LOG ?? ${JSON.stringify(launchLog)},phase+'\\n'); appendFileSync(${JSON.stringify(itemLaunchLog)},JSON.stringify({phase,cwd:process.cwd()})+'\\n'); const terminal=process.argv.some(a=>a.endsWith('/alignment-lifecycle.ts')); if(phase==='development' && !terminal && process.argv.includes('-p')) {writeFileSync(${JSON.stringify(join(home, "development-args.json"))},JSON.stringify(process.argv));writeFileSync(${JSON.stringify(join(home, "agreement.json"))},readFileSync(3)); writeFileSync(${JSON.stringify(developmentContext)},readFileSync(4)); if(existsSync(${JSON.stringify(developmentEdit)})) { const edit=readFileSync(${JSON.stringify(developmentEdit)}); writeFileSync('file',edit); const inbox=process.argv.at(-1).match(/产品证据目录「([^」]+)」/)?.[1]; if(inbox) { writeFileSync(inbox+'/操作说明.txt',edit); if(edit.toString()==='verified edit') writeFileSync(inbox+'/仅初版.txt','旧版证据'); } } if(existsSync(${JSON.stringify(developmentRefAction)})) {const a=JSON.parse(readFileSync(${JSON.stringify(developmentRefAction)},'utf8')); const r=spawnSync('git',['update-ref',a.ref,a.next,a.old]); if(r.status!==0) process.exit(10);}} const output=${JSON.stringify(alignmentOutput)};
// Project assignment tests capture the argument actually handed to each Pi process.
const multiProjectLog = ${JSON.stringify(join(home, "multi-project.log"))};
if (phase === 'development' && existsSync(${JSON.stringify(`${cmuxState}.multi-development`)})) {
  const bytes = Buffer.alloc(fstatSync(3).size);
  readSync(3, bytes, 0, bytes.length, 0);
  const input = JSON.parse(bytes.toString('utf8'));
  appendFileSync(multiProjectLog, JSON.stringify({cwd:process.cwd(), session:process.argv[process.argv.indexOf('--session-id')+1], agreement:input.agreement ?? input}) + '\\n');
}
// Match the installed launcher's lifetime when the caller times out.
const recover = process.argv[6] === '--recover';
if (recover) {
  const child = spawn(process.argv[3], process.argv.slice(4), { stdio: ['inherit','inherit','inherit','ignore',4] });
  process.on('SIGTERM', () => child.kill('SIGKILL'));
  child.once('exit', (code) => process.exit(code ?? 1));
} else {
if (phase === 'development' && terminal && existsSync(${JSON.stringify(developmentEdit)})) {
  const inbox = process.argv.at(-1).match(/产品证据目录「([^」]+)」/)?.[1];
  if (inbox) {
    writeFileSync(inbox + '/操作说明.txt', '打开菜单');
    writeFileSync(inbox + '/debug.log', 'private');
    (await import('node:fs')).symlinkSync(${JSON.stringify(configPath)}, inbox + '/secret.txt');
  }
  writeFileSync('file', readFileSync(${JSON.stringify(developmentEdit)}));
  const redoImage = ${JSON.stringify(cmuxState)} + '.redo-image';
  if (existsSync(redoImage)) { writeFileSync('screenshot.png', readFileSync(redoImage)); }
}
const r=spawnSync(process.argv[3],process.argv.slice(4),{stdio:terminal || (phase==='development' && process.argv.includes('-p'))?['inherit','inherit','inherit',3,4]:['inherit','inherit','inherit',3],env:{...process.env,FAKE_PI_LOG:${JSON.stringify(piLog)},...(existsSync(output)?{FAKE_PI_OUTPUT:readFileSync(output,'utf8')}:{}),...(existsSync(${JSON.stringify(developmentOutput)})?{FAKE_DEVELOPMENT_OUTPUT:readFileSync(${JSON.stringify(developmentOutput)},'utf8')}:{})}}); process.exit(r.status ?? 1); }`,
  { mode: 0o700 },
);
writeFileSync(
  check,
  `#!${process.execPath}
import {readFileSync,statSync,writeFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const agreement = JSON.parse(readFileSync(3, 'utf8'));
if (existsSync('.git') || (statSync('file').mode & 0o222) !== 0 || readFileSync('file', 'utf8') !== readFileSync(${JSON.stringify(developmentEdit)}, 'utf8') || !agreement.text.includes('范围')) process.exit(2);
if (agreement.text.includes('验收项：程序显示本轮约定的内容')) {
  const actual = spawnSync(process.execPath, ['avatar.mjs'], {encoding: 'utf8'});
  writeFileSync(${JSON.stringify(acceptanceOutput)}, actual.stdout ?? '');
  if (actual.status !== 0 || actual.stdout.trim() !== readFileSync(${JSON.stringify(developmentEdit)}, 'utf8')) process.exit(4);
}
if (agreement.text.includes('验收项：程序显示 verified edit')) {
  const root = JSON.parse(readFileSync(${JSON.stringify(configPath)}, 'utf8')).developmentCheckRoot;
  if (root && (!process.cwd().startsWith(root + '/') || (statSync('file').mode & 0o444) !== 0o444)) process.exit(5);
  const actual = spawnSync(process.execPath, ['avatar.mjs'], {encoding: 'utf8'});
  writeFileSync(${JSON.stringify(acceptanceOutput)}, actual.stdout ?? '');
  if (actual.status !== 0 || actual.stdout.trim() !== 'verified edit') process.exit(4);
}
if (agreement.text.includes('待验项：核心功能需要真机')) {
  console.log(JSON.stringify({coreVerified: false}));
  process.exit(0);
}
if (agreement.text.includes('验收项：程序显示 accepted')) {
  const actual = spawnSync(process.execPath, ['avatar.mjs'], {encoding: 'utf8'});
  if (actual.status !== 0 || actual.stdout.trim() !== 'accepted') {
    console.log(JSON.stringify({coreVerified: false}));
    process.exit(0);
  }
}
if (existsSync(${JSON.stringify(checkAction)})) {
  const action = JSON.parse(readFileSync(${JSON.stringify(checkAction)}, 'utf8'));
  if (action.path) writeFileSync(action.path, action.value);
  if (action.fail) process.exit(3);
}
writeFileSync(${JSON.stringify(checkLog)}, 'passed');
console.log(JSON.stringify({coreVerified: true}));
`,
  { mode: 0o700 },
);
writeFileSync(
  cmux,
  `#!${process.execPath}
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
const path = process.env.FAKE_CMUX_STATE;
if (fs.existsSync(path + '.offline')) process.exit(1);
const lock = path + '.lock';
const wait = new Int32Array(new SharedArrayBuffer(4));
const deadline = Date.now() + 2000;
// Independent receiver runs can invoke the fake at the same time.
for (;;) {
  try {
    fs.mkdirSync(lock);
    break;
  } catch (error) {
    if (error.code !== 'EEXIST' || Date.now() >= deadline) throw error;
    Atomics.wait(wait, 0, 0, 1);
  }
}
try {
  const state = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path)) : {workspaces: [], calls: []};
  const args = process.argv.slice(2);
  state.calls.push(args);
  let result = {};
  if (args.includes('workspace-group')) result = {group: {id: 'group-1'}};
  else if (args.includes('list-windows')) result = [{id: 'window-1', key: true}];
  else if (args.includes('list-workspaces')) result = {workspaces: state.workspaces};
  else if (args.includes('new-workspace')) {
    const id = state.nextWorkspaceId ?? 'workspace-1';
    delete state.nextWorkspaceId;
    state.workspaces = [{id, description: args[args.indexOf('--description') + 1]}];
    result = {workspace_id: id};
  } else if (args.includes('list-panes')) result = {panes: [{id: 'pane-1'}]};
  else if (args.includes('list-pane-surfaces')) result = {surfaces: state.closed ? [] : [{id: 'surface-1'}, ...(state.multiSurfaces ?? []).map(id => ({id, type: 'terminal'})), ...(fs.existsSync(path + '.pty-development') && state.ptySurface ? [{id: 'surface-2'}] : [])]};
  else if (args.includes('new-surface')) {
    if (fs.existsSync(path + '.multi-development')) {
      state.multiSurfaces ??= [];
      const id = 'surface-' + (2 + state.multiSurfaces.length);
      state.multiSurfaces.push(id);
      result = {surface_id: id};
    } else {
      if (fs.existsSync(path + '.pty-development')) state.ptySurface = true;
      result = {surface_id: 'surface-2'};
    }
  }
  fs.writeFileSync(path, JSON.stringify(state));
  if (args.includes('respawn-pane')) {
    const cmd = args[args.indexOf('--command')+1].split('; exec ')[0];
    const cancellation = path + '.cancel-fixture';
    if (process.env.FAKE_TERMINAL_OUTCOME) {
      const launch = process.env.FAKE_TERMINAL_LAUNCH;
      const transcript = process.env.FAKE_TERMINAL_OUTCOME;
      fs.writeFileSync(launch + '.native', '');
      fs.writeFileSync(launch + '.closed', '');
      const hungUp = JSON.parse(transcript).kind === 'disconnected';
      fs.writeFileSync(launch + '.result', JSON.stringify({status:hungUp ? null : 0, transcript, hungUp}));
    } else if (fs.existsSync(path + '.pty-fixture') && (args.includes('surface-1') || (fs.existsSync(path + '.pty-development') && args.includes('surface-2')))) {
      const fixture = JSON.parse(fs.readFileSync(path + '.pty-fixture', 'utf8'));
      const child = spawn('/usr/bin/python3', [fixture.driver, cmd, fixture.config, fixture.cert, fixture.output, fs.existsSync(path + '.pty-development') && args.includes('surface-1') ? fixture.go + '.alignment' : fixture.go], {detached:true,stdio:'ignore'});
      child.unref();
      fs.writeFileSync(path + '.pty-pid', String(child.pid));
    } else if (fs.existsSync(cancellation + '.defer')) fs.writeFileSync(cancellation + '.command', cmd);
    else if (fs.existsSync(cancellation) || fs.existsSync(path + '.async-fixture')) {
      const child = spawn('/bin/sh', ['-c', 'exec '+cmd], {detached:true,stdio:'ignore'});
      child.unref();
      fs.writeFileSync(cancellation + '.pid', String(child.pid));
    } else {
      const child = spawnSync('/bin/sh', ['-c', cmd], {stdio:'ignore'});
      if (child.status !== 0) process.exitCode = 1;
    }
  }
  console.log(args.includes('ping') ? 'PONG' : JSON.stringify(result));
} finally {
  fs.rmdirSync(lock);
}
`,
  { mode: 0o700 },
);
Object.assign(process.env, {
  ISSUE_TRACKER_PI: pi,
  ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake/adapter",
  ISSUE_TRACKER_RECEIVER_CONFIG: configPath,
  ISSUE_TRACKER_CMUX: cmux,
  FAKE_ITEM: itemPath,
  FAKE_CMUX_STATE: cmuxState,
  FAKE_PI_LOG: piLog,
});
const recoveryBin = join(home, "recovery-bin");
const desktopBin = join(home, "desktop-bin");
const desktopLog = join(home, "desktop.log");
mkdirSync(desktopBin);
for (const command of ["osascript", "notify-send"]) {
  writeFileSync(
    join(desktopBin, command),
    `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(desktopLog)}, process.argv.slice(2).join(' ')+'\\n');\n`,
    { mode: 0o700 },
  );
}
process.env.PATH = `${desktopBin}:${process.env.PATH}`;
const recoveryMarker = join(home, "fail-after-update-ref");
const lockMarker = join(home, "lock-at-index-validation");
const rewindMarker = join(home, "rewind-at-index-validation");
mkdirSync(recoveryBin, { recursive: true });
const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
writeFileSync(
  join(recoveryBin, "git"),
  `#!${process.execPath}\nimport {spawnSync} from 'node:child_process'; import {existsSync,rmSync,writeFileSync,readFileSync} from 'node:fs'; const r=spawnSync(${JSON.stringify(realGit)},process.argv.slice(2),{stdio:'inherit',env:process.env}); if(r.status===0 && process.argv.includes('diff-index') && process.env.GIT_INDEX_FILE?.endsWith('/validation-index') && existsSync(${JSON.stringify(lockMarker)})) {writeFileSync(readFileSync(${JSON.stringify(lockMarker)},'utf8'), 'foreign'); rmSync(${JSON.stringify(lockMarker)});} if(r.status===0 && process.argv.includes('diff-index') && process.env.GIT_INDEX_FILE?.endsWith('/validation-index') && existsSync(${JSON.stringify(rewindMarker)})) {const a=JSON.parse(readFileSync(${JSON.stringify(rewindMarker)},'utf8')); const x=spawnSync(${JSON.stringify(realGit)},['update-ref',a.ref,a.head,a.commit],{env:process.env}); if(x.status!==0) process.exit(11); rmSync(${JSON.stringify(rewindMarker)});} if(r.status===0 && process.argv.includes('update-ref') && existsSync(${JSON.stringify(recoveryMarker)})) {rmSync(${JSON.stringify(recoveryMarker)}); process.exit(1);} process.exit(r.status ?? 1);`,
  { mode: 0o700 },
);
const rules = {
  sources: { "issue-tracker": { name: "Tracker" } },
  agents: {
    receiver: {
      name: "Receiver",
      worker: "receiver",
      use: "command",
      command: [
        "env",
        `PATH=${recoveryBin}:${process.env.PATH}`,
        process.execPath,
        join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts"),
        "{prompt}",
      ],
    },
  },
  rules: [
    {
      name: "Receive",
      when: { source: "issue-tracker", types: ["issue.ready", "issue.resume", "issue.feedback"] },
      to: "receiver",
      cwd: repo,
      parallel: 2,
      tell: "needed",
    },
  ],
};
process.env.AGENT_AUTOLOOP_RULES = join(home, "rules.json");
writeFileSync(process.env.AGENT_AUTOLOOP_RULES, JSON.stringify(rules));
const hub = await import("../host/runtime.ts");
const { serve } = await import("../host/http.ts");
const { createWorker } = await import("../worker/worker.ts");
const sourceKey = hub.addKey("source", "issue-tracker"),
  workerKey = hub.addKey("worker", "receiver"),
  ownerKey = hub.addKey("owner", "owner");
const server = serve(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const address = server.address();
assert.ok(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}`;
const fixtureFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  try {
    // Synchronous receiver fixtures can outlast the embedded server's idle keep-alive timeout.
    const headers = new Headers(init?.headers);
    if (String(input).startsWith(`${url}/`)) headers.set("connection", "close");
    return await fixtureFetch(input, { ...init, headers });
  } catch (error) {
    const eventId = typeof init?.body === "string" ? /"id":"([^"\\]*)"/.exec(init.body)?.[1] : undefined;
    console.error("Fixture request failed", init?.method ?? "GET", String(input).replace(url, ""), eventId ?? "");
    throw error;
  }
};
const source = hubClient(url, sourceKey),
  owner = hubClient(url, ownerKey),
  workerHub = hubClient(url, workerKey);
let resultSubmissions = 0;
let resultBarrier: (() => Promise<void>) | undefined;
const worker = createWorker({
  hub: {
    ...workerHub,
    result: async (...args: Parameters<typeof workerHub.result>) => {
      resultSubmissions++;
      if (resultBarrier) await resultBarrier();
      return workerHub.result(...args);
    },
  },
  name: "receiver",
  wait: 0,
});
async function chooseDesign(
  card: { id: number; title: string; options: string[] },
  frontend = false,
  revision = "fixture-revision",
) {
  assert.deepEqual(card.options, ["有设计稿", "没有设计稿", "继续讨论"]);
  if (frontend) {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const id = JSON.parse(readFileSync(itemPath, "utf8")).id;
    writeFileSync(
      configPath,
      JSON.stringify({
        ...config,
        designReferences: { ...config.designReferences, [id]: `design://${id}` },
        designVerifier: [process.execPath, "-e", `process.stdout.write(${JSON.stringify(revision)})`, "--"],
      }),
    );
  }
  await owner.answer(card.id, { choice: frontend ? 0 : 1 });
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    const confirmation = (await owner.state()).cards.find(
      (entry: { id: number; title: string; state: string }) =>
        entry.id !== card.id && entry.title === card.title && entry.state === "open",
    );
    if (confirmation && worker.entries().length === 0) {
      assert.deepEqual(confirmation.options, [frontend ? "确认前端设计开发" : "确认逻辑开发", "继续讨论"]);
      return confirmation;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`missing confirmation: ${card.title}`);
}
async function approveAgreement(
  card: { id: number; title: string; options: string[] },
  frontend = false,
  text?: string,
  revision?: string,
) {
  const confirmation = await chooseDesign(card, frontend, revision);
  await owner.answer(confirmation.id, text ? { choice: 0, text } : { choice: 0 });
  return confirmation;
}
function answerRuns(card: number) {
  return hub.all<{ id: number; state: string }>(
    "SELECT runs.id, runs.state FROM cards JOIN run_events ON run_events.event_id=cards.answer_event JOIN runs ON runs.id=run_events.run_id WHERE cards.id=?",
    [card],
  );
}
function makeLegacyApproval(id: string, retainRouteMaterials: boolean | "no-child-allocations" = false) {
  const state = join(repo, ".git", "issue-tracker-workspaces");
  const digest = createHash("sha256").update(id).digest("hex");
  const currentPath = join(state, `${digest}.agreement-current.json`);
  const oldHash = readFileSync(currentPath, "utf8");
  const agreements = join(state, "agreements");
  const agreement = JSON.parse(readFileSync(join(agreements, `${digest}.${oldHash}.json`), "utf8"));
  delete agreement.materialSnapshot;
  const hash = createHash("sha256").update(JSON.stringify(agreement)).digest("hex");
  writeFileSync(join(agreements, `${digest}.${hash}.json`), JSON.stringify(agreement));
  const oldBinding = join(agreements, `${digest}.${oldHash}.binding.json`);
  if (existsSync(oldBinding))
    writeFileSync(join(agreements, `${digest}.${hash}.binding.json`), readFileSync(oldBinding));
  writeFileSync(currentPath, hash);
  const routes = join(state, "agreement-routes");
  for (const name of readdirSync(routes)) {
    const path = join(routes, name);
    const route = JSON.parse(readFileSync(path, "utf8"));
    if (route.itemId === id && route.hash === oldHash) {
      if (!retainRouteMaterials) delete route.materials;
      else if (retainRouteMaterials === "no-child-allocations") delete route.materials.childAllocations;
      route.hash = hash;
      writeFileSync(path, JSON.stringify(route));
    }
  }
  const developmentPath = join(state, `${digest}.development-current.json`);
  if (existsSync(developmentPath)) {
    const current = JSON.parse(readFileSync(developmentPath, "utf8"));
    if (!retainRouteMaterials) delete current.route.materials;
    else if (retainRouteMaterials === "no-child-allocations") delete current.route.materials.childAllocations;
    current.route.hash = hash;
    writeFileSync(developmentPath, JSON.stringify(current));
  }
  const intents = join(state, "commit-intents");
  if (existsSync(intents))
    for (const name of readdirSync(intents)) {
      const path = join(intents, name);
      const intent = JSON.parse(readFileSync(path, "utf8"));
      if (intent.itemId === id && intent.agreement === oldHash) {
        intent.agreement = hash;
        writeFileSync(path, JSON.stringify(intent));
      }
    }
}
async function drain(finished: () => boolean | Promise<boolean> = () => existsSync(piLog)) {
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (worker.entries().length === 0 && (await finished())) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("worker did not finish");
}
test("closed workspace rebuilds B with its original session and invalidates the old reopen route", async () => {
  const id = "ABC-198";
  const next = { ...item, id, rootId: id };
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认重建工作区", text: "范围：头像\n验收项：显示头像\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  const waitCard = async (title: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (c: { title: string; state: string }) => c.title === title && c.state === "open",
      );
      if (card && worker.entries().length === 0) return card;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Missing card ${title}`);
  };
  let receiverSettled = false;
  try {
    await source.event({
      id: "closed-workspace-198",
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
    });
    await approveAgreement(await waitCard("确认重建工作区"));
    const question = await waitCard("开发问题");
    const stateDir = join(repo, ".git", "issue-tracker-workspaces");
    const digest = createHash("sha256").update(id).digest("hex");
    const currentPath = join(stateDir, `${digest}.development-current.json`);
    const old = JSON.parse(readFileSync(currentPath, "utf8"));
    const fake = JSON.parse(readFileSync(cmuxState, "utf8"));
    fake.workspaces = [];
    fake.nextWorkspaceId = "reopened-workspace";
    writeFileSync(cmuxState, JSON.stringify(fake));
    await owner.answer(question.id, { choice: 0 });
    let replaced = false;
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      let current;
      try {
        current = JSON.parse(readFileSync(currentPath, "utf8"));
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
          await new Promise((resolve) => setTimeout(resolve, 20));
          continue;
        }
        throw error;
      }
      if (current.entry.workspace !== old.entry.workspace) {
        replaced = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(replaced, "development route was not replaced");
    await drain();
    receiverSettled = true;
    const current = JSON.parse(readFileSync(currentPath, "utf8"));
    assert.notEqual(current.entry.workspace, old.entry.workspace);
    assert.equal(current.entry.session, old.entry.session);
    const worktree = join(home, `hasaki-worktree-${id}-avatar`);
    const openSession = join(
      dirname(fileURLToPath(import.meta.url)),
      "../examples/recipes/issue-tracker/open-session.ts",
    );
    const stale = spawnSync(
      process.execPath,
      [
        openSession,
        configPath,
        "/fake/adapter",
        stateDir,
        id,
        old.entry.session,
        join(stateDir, "sessions"),
        "development",
        old.route.hash,
        old.token,
        old.entry.window,
        old.entry.workspace,
      ],
      { cwd: worktree, encoding: "utf8" },
    );
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /Development route changed/);
  } finally {
    if (!receiverSettled) await drain();
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

for (const variant of [
  "normal",
  "snapshotless",
  "unbound",
  "child-owner",
  "child-eligible",
  "child-expansion",
  "child-outside",
  "child-uncertain",
])
  test(`changed ${variant} material returns to the original alignment session before resuming development`, async () => {
    const legacy = variant === "snapshotless";
    const childVariant = variant.startsWith("child-");
    const id = childVariant
      ? variant === "child-owner"
        ? "ABC-397"
        : variant === "child-expansion"
          ? "ABC-597"
          : variant === "child-outside"
            ? "ABC-697"
            : variant === "child-uncertain"
              ? "ABC-797"
              : "ABC-497"
      : variant === "unbound"
        ? "ABC-297"
        : legacy
          ? "ABC-197"
          : "ABC-97";
    const child = {
      ...item,
      id: `${id}-child`,
      rootId: id,
      parentId: id,
      type: "TASK",
      ownerId: variant === "child-expansion" || variant === "child-outside" ? "colleague" : null,
      title: "Child",
      description: "child requirements",
    };
    const next = { ...item, id, rootId: id, ...(childVariant ? { children: [child] } : {}) };
    const title = "确认变更前的需求";
    const pollState = join(home, `${id}-collector.json`);
    const collect = (present: boolean) => {
      const fresh = JSON.parse(readFileSync(itemPath, "utf8"));
      const rows = present ? [fresh, ...(fresh.children ?? [])] : [];
      return poll(
        {
          async search(offset) {
            return {
              metadata: { page: { offset, total: present ? 1 : 0, nextOffset: null } },
              data: { items: rows.slice(0, 1), treeItems: rows },
            };
          },
          async detail(key) {
            return { data: rows.find((row) => row.id === key) };
          },
        },
        { categoryId: item.categoryId, memberId: item.ownerId },
        pollState,
      );
    };
    const originalPi = readFileSync(pi, "utf8");
    const originalConfig = readFileSync(configPath);
    const originalItem = readFileSync(itemPath);
    writeFileSync(
      pi,
      originalPi.replace(
        ".tracker.item.description!=='requirements'",
        ".tracker.item.description.startsWith('requirements')===false",
      ),
    );
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
        ask: [
          {
            key: "issue-confirm",
            title,
            text: `范围：头像${variant === "child-outside" ? `〔范围外子项：${child.id}〕` : variant === "child-owner" || variant === "child-eligible" ? `〔范围内子项：${child.id}〕` : ""}\n验收项：显示头像\n待验项：无`,
            options: ["确认整份约定", "继续讨论"],
          },
        ],
      })}\n\`\`\``,
    );
    try {
      if (childVariant) {
        await collect(false);
        const dispatch = await collect(true);
        assert.deepEqual(
          dispatch.events.map((event) => event.subject),
          [id],
        );
        await source.event(dispatch.events[0]);
        const saved = JSON.parse(readFileSync(pollState, "utf8"));
        writeFileSync(pollState, JSON.stringify({ ...saved, accepted: [id], events: [] }));
      } else
        await source.event({
          id: `realign-${id}`,
          type: "issue.ready",
          subject: next.id,
          summary: "ready",
          detail: JSON.stringify({
            id: next.id,
            excluded: variant === "child-expansion" || variant === "child-outside" ? [child.id] : [],
            unassigned: childVariant && variant !== "child-expansion" && variant !== "child-outside" ? [child.id] : [],
          }),
        });
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (
          (await owner.state()).cards.some((c: { title: string }) => c.title === title) &&
          worker.entries().length === 0
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const card = (await owner.state()).cards.find((c: { title: string }) => c.title === title);
      assert.ok(card);
      const confirmation = await approveAgreement(card);
      let development;
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        const [approvalRun] = answerRuns(confirmation.id);
        if (approvalRun?.state === "done" && worker.entries().length === 0) {
          const cards = hub.all<{ id: number }>("SELECT id FROM cards WHERE run_id=? AND title=? AND state=?", [
            approvalRun.id,
            "开发问题",
            "open",
          ]);
          assert.equal(cards.length, 1);
          development = cards[0];
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(development);
      const worktree = join(home, `hasaki-worktree-${id}-avatar`);
      if (legacy) makeLegacyApproval(id);
      writeFileSync(join(worktree, "file"), "unfinished edit");
      writeFileSync(
        itemPath,
        JSON.stringify(
          childVariant
            ? {
                ...next,
                children: [
                  {
                    ...child,
                    ownerId: variant === "child-owner" ? "colleague" : variant === "child-expansion" ? null : "me",
                  },
                ],
              }
            : { ...next, description: "requirements: show a purchase button" },
        ),
      );
      writeFileSync(
        alignmentOutput,
        `重新对齐\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: "确认受影响范围", text: "购买按钮需要确认", options: ["继续", "稍后"] }] })}\n\`\`\``,
      );
      await owner.answer(development.id, { choice: 0 });
      const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: worktree, encoding: "utf8" });
      if (childVariant && !["child-expansion", "child-outside"].includes(variant)) {
        assert.deepEqual((await collect(true)).events, [], "reserved child cannot dispatch during realignment");
      }
      if (variant === "child-outside") {
        const separate = await collect(true);
        assert.deepEqual(
          separate.events.map((event) => event.subject),
          [child.id],
        );
        await source.event(separate.events[0]);
        const deadline = Date.now() + 15_000;
        let childRun;
        let parentRuns = answerRuns(development.id);
        while (Date.now() < deadline) {
          await worker.tick();
          parentRuns = answerRuns(development.id);
          childRun = (await owner.state()).runs.find((run: { events: { subject: string; type: string }[] }) =>
            run.events.some((event) => event.subject === child.id && event.type === "issue.ready"),
          );
          if (parentRuns[0]?.state === "done" && childRun?.state === "done" && worker.entries().length === 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.deepEqual(
          parentRuns.map((run) => run.state),
          ["done"],
          `parent answer card ${development.id}`,
        );
        assert.equal(childRun?.state, "done", JSON.stringify(childRun));
        const launches = readFileSync(itemLaunchLog, "utf8")
          .trim()
          .split("\n")
          .map((line): { phase: string; cwd: string } => JSON.parse(line));
        assert.equal(
          launches.filter(({ phase, cwd }) => phase === "development" && cwd === realpathSync(worktree)).length,
          2,
        );
        const phases = readFileSync(launchLog, "utf8").trim().split("\n");
        assert.equal(phases.filter((phase) => phase === "development").length, 2);
        assert.ok(readdirSync(home).some((name) => name.startsWith(`hasaki-worktree-${child.id}-`)));
        assert.equal(readFileSync(join(worktree, "file"), "utf8"), "unfinished edit");
        return;
      }
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (
          (await owner.state()).cards.some((c: { title: string }) => c.title === "确认受影响范围") &&
          worker.entries().length === 0
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok((await owner.state()).cards.some((c: { title: string }) => c.title === "确认受影响范围"));
      const calls = readFileSync(piLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(readFileSync(launchLog, "utf8").trim().split("\n"), ["alignment", "development", "alignment"]);
      assert.equal(calls[0][calls[0].indexOf("--session-id") + 1], calls[2][calls[2].indexOf("--session-id") + 1]);
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "unfinished edit");
      assert.equal(
        execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: worktree, encoding: "utf8" }),
        branch,
      );
      assert.ok(!readdirSync(home).some((name) => name.startsWith(`hasaki-worktree-${child.id}-`)));
      const digest = createHash("sha256").update(next.id).digest("hex");
      const materials = JSON.parse(
        readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
      );
      if (childVariant) {
        assert.deepEqual(materials.previousTracker.unassigned, variant === "child-expansion" ? [] : [child.id]);
        assert.deepEqual(materials.tracker.unassigned, variant === "child-expansion" ? [child.id] : []);
        assert.deepEqual(materials.tracker.excluded, variant === "child-owner" ? [child.id] : []);
        assert.deepEqual(
          materials.tracker.eligibleChildren,
          variant === "child-owner" || variant === "child-expansion" ? [] : [child.id],
        );
        assert.equal(
          execFileSync("git", ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }).trim(),
          "M file",
        );
      } else {
        if (!legacy) assert.equal(materials.previousTracker.item.description, "requirements");
        assert.equal(materials.tracker.item.description, "requirements: show a purchase button");
      }
      const affected = (await owner.state()).cards.find((c: { title: string }) => c.title === "确认受影响范围");
      writeFileSync(
        alignmentOutput,
        `重新对齐\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认变更后的需求", text: `范围：头像和购买按钮${childVariant ? `〔范围外子项：${child.id}〕` : ""}\n验收项：显示购买按钮\n待验项：无`, options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
      );
      await owner.answer(affected.id, { choice: 0 });
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (
          (await owner.state()).cards.some((c: { title: string }) => c.title === "确认变更后的需求") &&
          worker.entries().length === 0
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const updated = (await owner.state()).cards.find((c: { title: string }) => c.title === "确认变更后的需求");
      assert.ok(updated);
      if (variant === "normal") {
        const currentConfig = JSON.parse(readFileSync(configPath, "utf8"));
        writeFileSync(configPath, JSON.stringify({ ...currentConfig, frontendSkill: "/ship-logic-frontend" }));
        writeFileSync(join(home, "lose-progress"), "realignment");
      }
      if (variant === "unbound") {
        const confirmation = await chooseDesign(updated);
        const routes = join(repo, ".git", "issue-tracker-workspaces", "agreement-routes");
        for (const name of readdirSync(routes)) {
          const path = join(routes, name);
          const saved = JSON.parse(readFileSync(path, "utf8"));
          if (saved.itemId === id && saved.kind === "agreement" && saved.title === confirmation.title) {
            delete saved.baseAgreement;
            writeFileSync(path, JSON.stringify(saved));
          }
        }
        const before = readFileSync(launchLog, "utf8");
        writeFileSync(
          alignmentOutput,
          `重新对齐\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "升级后重新确认", text: "范围：头像和购买按钮\n验收项：显示购买按钮\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
        );
        await owner.answer(confirmation.id, { choice: 0 });
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          if (
            (await owner.state()).cards.some(
              (c: { title: string; state: string }) => c.title === "升级后重新确认" && c.state === "open",
            ) &&
            worker.entries().length === 0
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const fresh = (await owner.state()).cards.find(
          (c: { title: string; state: string }) => c.title === "升级后重新确认" && c.state === "open",
        );
        assert.ok(fresh);
        assert.equal(readFileSync(launchLog, "utf8"), `${before}alignment\n`);
        assert.equal(readFileSync(join(worktree, "file"), "utf8"), "unfinished edit");
        await approveAgreement(fresh);
      } else {
        if (variant === "normal") await approveAgreement(updated, true, undefined, "revision-1");
        else await approveAgreement(updated);
      }
      if (variant === "normal") {
        let recovery;
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          recovery = (await owner.state()).cards.find(
            (c: { title: string; state: string }) => c.title === "请核对工作项和访问权限" && c.state === "open",
          );
          if (recovery && worker.entries().length === 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok(recovery, "lost confirmed-realignment response should wait for authorization recovery");
        const attempts = readFileSync(progressLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.data.target.id === id && entry.data.activity.content.startsWith("需求已更新"));
        assert.equal(attempts.length, 1);
        assert.match(attempts[0].data.activity.content, /范围变化：头像 → 头像和购买按钮/);
        writeFileSync(itemPath, JSON.stringify({ ...next, description: "requirements: recovery drift" }));
        const currentConfig = JSON.parse(readFileSync(configPath, "utf8"));
        writeFileSync(
          configPath,
          JSON.stringify({
            ...currentConfig,
            designVerifier: [process.execPath, "-e", "process.stdout.write('revision-2')", "--"],
          }),
        );
        const beforeRetryLaunches = readFileSync(launchLog, "utf8");
        const beforeRetryHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
        await owner.answer(recovery.id, { choice: 0 });
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          if (
            (await owner.state()).cards.some(
              (c: { title: string; state: string }) => c.title === "请核对工作项和访问权限" && c.state === "open",
            ) &&
            worker.entries().length === 0
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const replayAttempts = readFileSync(progressLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.data.target.id === id && entry.data.activity.content.startsWith("需求已更新"));
        assert.equal(replayAttempts.length, 2);
        assert.deepEqual(
          replayAttempts[1],
          replayAttempts[0],
          "receiver must retry identical request after both material and design drift",
        );
        const ledger: Record<string, unknown> = JSON.parse(readFileSync(join(home, "progress-ledger.json"), "utf8"));
        assert.equal(
          Object.values(ledger).filter(
            (entry: any) => entry.data.target.id === id && entry.data.activity.content.startsWith("需求已更新"),
          ).length,
          1,
        );
        assert.equal(
          readFileSync(launchLog, "utf8")
            .split("\n")
            .filter((phase) => phase === "development").length,
          beforeRetryLaunches.split("\n").filter((phase) => phase === "development").length,
          "recovery drift must not launch stale B",
        );
        assert.equal(
          execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(),
          beforeRetryHead,
        );
        assert.equal(
          execFileSync("git", ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }).trim(),
          "M file",
        );
        return;
      }
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (
          readFileSync(launchLog, "utf8")
            .trim()
            .split("\n")
            .filter((phase) => phase === "development").length === 2 &&
          worker.entries().length === 0
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const allCalls = readFileSync(piLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const developmentCalls = allCalls.filter(
        (args: string[]) => args.includes("--skill") && args.includes("/ship-logic"),
      );
      assert.equal(
        developmentCalls.length,
        2,
        JSON.stringify({
          calls: allCalls,
          cards: (await owner.state()).cards,
          launches: readFileSync(launchLog, "utf8"),
        }),
      );
      assert.equal(
        developmentCalls[0][developmentCalls[0].indexOf("--session-id") + 1],
        developmentCalls[1][developmentCalls[1].indexOf("--session-id") + 1],
      );
      assert.match(JSON.parse(readFileSync(join(home, "agreement.json"), "utf8")).text, /购买按钮/);
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "unfinished edit");
      if (variant === "normal") {
        const attempts = readFileSync(progressLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.data.target.id === id && entry.data.activity.content.startsWith("需求已更新"));
        assert.equal(attempts.length, 2);
        assert.deepEqual(attempts[0], attempts[1]);
        const ledger: Record<string, { data: { target: { id: string }; activity: { content: string } } }> = JSON.parse(
          readFileSync(join(home, "progress-ledger.json"), "utf8"),
        );
        const published = Object.values(ledger).filter(
          (entry) => entry.data.target.id === id && entry.data.activity.content.startsWith("需求已更新"),
        );
        assert.equal(published.length, 1);
        assert.equal(JSON.parse(readFileSync(itemPath, "utf8")).status, next.status);
      }
    } finally {
      writeFileSync(pi, originalPi);
      writeFileSync(configPath, originalConfig);
      writeFileSync(itemPath, originalItem);
      for (const path of [alignmentOutput, cmuxState, piLog, launchLog, join(home, "lose-progress")])
        rmSync(path, { force: true });
    }
  });

for (const changedSection of ["outside", "acceptance", "outside-child"] as const)
  test(`confirmed document scope is checked before installation: ${changedSection}`, async () => {
    const id =
      changedSection === "outside-child" ? "DOC-CHILD-598" : changedSection === "outside" ? "ABC-598" : "ABC-698";
    const docUrl = "https://example.invalid/prd";
    const documentPath = join(home, "scoped-document.txt");
    const documentReads = join(home, "scoped-document-reads.log");
    const fakeLark = join(desktopBin, "lark-cli");
    const child = {
      ...item,
      id: `${id}-child`,
      rootId: id,
      parentId: id,
      type: "TASK",
      ownerId: null,
      titleDocumentUrl: docUrl,
    };
    const next = {
      ...item,
      id,
      rootId: id,
      ...(changedSection === "outside-child" ? { children: [child] } : { titleDocumentUrl: docUrl }),
    };
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(documentPath, "# 头像\n显示头像\n# 支付\n旧内容");
    writeFileSync(
      fakeLark,
      `#!${process.execPath}\nconst fs=require('node:fs');const t=fs.readFileSync(${JSON.stringify(documentPath)},'utf8');fs.appendFileSync(${JSON.stringify(documentReads)},JSON.stringify(t)+'\\n');const n=[...t].length;console.log(JSON.stringify({ok:true,identity:'user',data:{doc_id:'prd',markdown:t,has_more:false,offset:0,next_offset:n,total_length:n}}));\n`,
      { mode: 0o700 },
    );
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: `确认文档范围 ${id}`, text: `范围：头像${changedSection === "outside-child" ? `〔范围外子项：${child.id}〕` : `〔文档范围：${docUrl} | # 头像〕`}\n验收项：显示头像\n待验项：无`, options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
    );
    writeFileSync(developmentOutput, "已完成开发");
    writeFileSync(developmentEdit, "verified edit");
    writeFileSync(
      checkAction,
      JSON.stringify({
        path: documentPath,
        value:
          changedSection === "outside" ? "# 头像\n显示头像\n# 支付\n新内容" : "# 头像\n显示所有头像\n# 支付\n旧内容",
      }),
    );
    try {
      await source.event({
        id: `scope-document-${id}`,
        type: "issue.ready",
        subject: id,
        summary: "ready",
        detail: JSON.stringify({ id, excluded: [], unassigned: changedSection === "outside-child" ? [child.id] : [] }),
      });
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (
          (await owner.state()).cards.some((c: { title: string }) => c.title === `确认文档范围 ${id}`) &&
          worker.entries().length === 0
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const card = (await owner.state()).cards.find((c: { title: string }) => c.title === `确认文档范围 ${id}`);
      assert.ok(card);
      const worktree = join(home, `hasaki-worktree-${id}-avatar`);
      const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      await approveAgreement(card);
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (existsSync(checkLog) && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(existsSync(checkLog));
      const after = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      assert.equal(after === before, changedSection === "acceptance");
      if (changedSection === "outside-child")
        assert.doesNotMatch(
          readFileSync(documentReads, "utf8"),
          /显示所有头像/,
          "final recheck skips the child document",
        );
    } finally {
      writeFileSync(itemPath, JSON.stringify(item));
      for (const path of [
        documentPath,
        documentReads,
        fakeLark,
        alignmentOutput,
        developmentOutput,
        developmentEdit,
        checkAction,
        checkLog,
        cmuxState,
        piLog,
        launchLog,
      ])
        rmSync(path, { force: true });
    }
  });

for (const scopeChange of ["parent", "owner", "child", "reopened", "new-split"] as const)
  test(`material changed during checks cannot be installed: ${scopeChange}`, async () => {
    const id =
      scopeChange === "owner"
        ? "ABC-398"
        : scopeChange === "child"
          ? "ABC-498"
          : scopeChange === "reopened"
            ? "REOPENED-598"
            : scopeChange === "new-split"
              ? "SPLIT-598"
              : "ABC-98";
    const child = {
      ...item,
      id: `${id}-child`,
      rootId: id,
      parentId: id,
      type: "TASK",
      ownerId: scopeChange === "reopened" ? "colleague" : null,
      title: "Child",
      ...(scopeChange === "reopened" ? { status: "COMPLETED" } : {}),
    };
    const next = {
      ...item,
      id,
      rootId: id,
      ...(!["parent", "new-split"].includes(scopeChange) ? { children: [child] } : {}),
    };
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认检查期间变化", text: "范围：头像\n验收项：显示头像\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
    );
    if (scopeChange !== "reopened") writeFileSync(developmentOutput, "已完成开发");
    writeFileSync(developmentEdit, "verified edit");
    writeFileSync(
      checkAction,
      JSON.stringify({
        path: itemPath,
        value: JSON.stringify(
          scopeChange === "owner"
            ? { ...next, children: [{ ...child, ownerId: "colleague" }] }
            : scopeChange === "child"
              ? { ...next, children: [{ ...child, description: "changed acceptance criterion" }] }
              : scopeChange === "reopened"
                ? { ...next, children: [{ ...child, ownerId: null, status: "TODO" }] }
                : scopeChange === "new-split"
                  ? { ...next, children: [{ ...child, description: "父项头像工作拆到此子项" }] }
                  : { ...next, description: "requirements changed during check" },
        ),
      }),
    );
    try {
      await source.event({
        id: `check-material-${id}`,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({
          id: next.id,
          excluded: scopeChange === "reopened" ? [child.id] : [],
          unassigned: !["parent", "reopened", "new-split"].includes(scopeChange) ? [child.id] : [],
        }),
      });
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (
          (await owner.state()).cards.some((c: { title: string }) => c.title === "确认检查期间变化") &&
          worker.entries().length === 0
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const card = (await owner.state()).cards.find((c: { title: string }) => c.title === "确认检查期间变化");
      assert.ok(card);
      const worktree = join(home, `hasaki-worktree-${id}-avatar`);
      const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      await approveAgreement(card);
      if (scopeChange === "reopened") {
        let development;
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          development = (await owner.state()).cards.find(
            (c: { title: string; state: string }) => c.title === "开发问题" && c.state === "open",
          );
          if (development && worker.entries().length === 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok(development);
        writeFileSync(itemPath, JSON.stringify({ ...next, children: [{ ...child, ownerId: null }] }));
        writeFileSync(
          alignmentOutput,
          `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认恢复后的范围", text: "范围：头像\n验收项：显示头像\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
        );
        await owner.answer(development.id, { choice: 0 });
        let updated;
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          updated = (await owner.state()).cards.find(
            (c: { title: string; state: string }) => c.title === "确认恢复后的范围" && c.state === "open",
          );
          if (updated && worker.entries().length === 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok(updated);
        writeFileSync(developmentOutput, "已完成开发");
        await approveAgreement(updated);
      }
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (existsSync(checkLog) && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(existsSync(checkLog));
      assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "verified edit");
      if (scopeChange === "new-split") {
        const hold = (await owner.state()).cards.find(
          (c: { title: string; state: string }) => c.title === "请核对工作项和访问权限" && c.state === "open",
        );
        assert.ok(hold);
        rmSync(checkAction);
        const coordinationTitle = "确认头像拆分后的分工";
        writeFileSync(
          alignmentOutput,
          `需要协调\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: coordinationTitle, text: `${child.id} 从父项拆出头像工作，当前未分配。父项工作区已有 file 改动，请决定保留在哪一单。`, options: ["保留在父项", "继续讨论"] }] })}\n\`\`\``,
        );
        await owner.answer(hold.id, { choice: 0 });
        let coordination;
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          coordination = (await owner.state()).cards.find((c: { title: string }) => c.title === coordinationTitle);
          if (coordination && worker.entries().length === 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok(coordination, "the last check must return to A for scope coordination");
        assert.ok(coordination.text.includes(child.id));
        assert.match(coordination.text, /未分配/);
        assert.match(coordination.text, /file 改动/);
        const digest = createHash("sha256").update(id).digest("hex");
        const materials = JSON.parse(
          readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
        );
        assert.deepEqual(materials.previousTracker.childAllocations, []);
        assert.deepEqual(materials.tracker.childAllocations, [
          { id: child.id, ownerId: null, parentId: id, active: true },
        ]);
        assert.ok(!readdirSync(home).some((name) => name.startsWith(`hasaki-worktree-${child.id}-`)));
        const calls = readFileSync(piLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        const original = calls[0];
        const resumed = calls.at(-1);
        assert.equal(resumed[resumed.indexOf("--session-id") + 1], original[original.indexOf("--session-id") + 1]);
        assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
        assert.equal(readFileSync(join(worktree, "file"), "utf8"), "verified edit");
      }
      if (scopeChange === "reopened") {
        const hold = (await owner.state()).cards.find(
          (c: { title: string; state: string }) => c.title === "请核对工作项和访问权限" && c.state === "open",
        );
        assert.ok(hold);
        assert.match(hold.text, /新增子项/);
        const intents = join(repo, ".git", "issue-tracker-workspaces", "commit-intents-invalidated");
        const archived = readdirSync(intents)
          .map((name) => JSON.parse(readFileSync(join(intents, name), "utf8")))
          .find((intent) => intent.itemId === id);
        assert.equal(archived?.head, before);
        assert.equal(archived?.installState, "unattempted");
        assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
        assert.equal(readFileSync(join(worktree, "file"), "utf8"), "verified edit");
      }
    } finally {
      writeFileSync(itemPath, JSON.stringify(item));
      for (const path of [
        alignmentOutput,
        developmentOutput,
        developmentEdit,
        checkAction,
        checkLog,
        cmuxState,
        piLog,
        launchLog,
      ])
        rmSync(path, { force: true });
    }
  });

for (const recovery of [
  "changed",
  "snapshot-less legacy",
  "legacy split",
  "reopened split",
  "ruled split",
  "ruled ambiguous split",
  "ruled outside allocation",
  "ambiguous split",
  "rewind-only split",
  "missing reflog split",
] as const)
  test(`pre-install recovery rechecks ${recovery} material before moving the branch`, async () => {
    const legacy = recovery === "snapshot-less legacy";
    const split = recovery.endsWith("split");
    const ruled = recovery.startsWith("ruled ");
    const outside = recovery === "ruled outside allocation";
    const reopened = recovery === "reopened split";
    const id = ruled || split ? `RECOVERY-${recovery.replaceAll(" ", "-")}` : legacy ? "ABC-199" : "ABC-99";
    const child = { ...item, id: `${id}-child`, rootId: id, parentId: id, type: "TASK" as const };
    const next: WorkItem & { treeVersion: number; children?: WorkItem[] } = {
      ...item,
      id,
      rootId: id,
      ...(outside
        ? { children: [{ ...child, ownerId: "colleague" }] }
        : reopened
          ? { children: [{ ...child, status: "COMPLETED" as const }] }
          : {}),
    };
    let rows: WorkItem[] = [next, ...(next.children ?? [])];
    const collect = (state: string) =>
      poll(
        {
          async search(offset) {
            return {
              metadata: { page: { offset, total: Math.min(1, rows.length), nextOffset: null } },
              data: { items: rows.slice(0, 1), treeItems: rows },
            };
          },
          async detail(key) {
            const data = rows.find((row) => row.id === key);
            assert.ok(data);
            return { data };
          },
        },
        { categoryId: item.categoryId, memberId: item.ownerId },
        join(home, `${id}-${state}-collector.json`),
      );
    const originalPi = readFileSync(pi, "utf8");
    writeFileSync(
      pi,
      originalPi.replace(
        ".tracker.item.description!=='requirements'",
        ".tracker.item.description.startsWith('requirements')===false",
      ),
    );
    if (ruled)
      writeFileSync(
        pi,
        readFileSync(pi, "utf8").replace(
          "if(!process.argv.includes('rpc'))",
          "if(process.argv.includes('--no-session') && process.argv.includes('-p')) { console.log(JSON.parse(readFileSync(3,'utf8')).digest); process.exit(0); } if(!process.argv.includes('rpc'))",
        ),
      );
    writeFileSync(itemPath, JSON.stringify(next));
    const draft = `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认恢复前需求", text: `范围：头像${outside ? `〔范围外子项：${child.id}〕` : ""}\n验收项：显示头像\n待验项：无`, options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
      conflict = `资料有分歧\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-material-conflict:avatar", title: "请选择头像验收要求", text: "工单要求显示头像，设计稿只显示头像预览。", options: ["显示头像", "继续讨论"] }] })}\n\`\`\``;
    writeFileSync(alignmentOutput, ruled ? conflict : draft);
    writeFileSync(developmentOutput, "已完成开发");
    writeFileSync(developmentEdit, "verified edit");
    writeFileSync(checkAction, JSON.stringify({ path: trackerDown, value: "down" }));
    try {
      if (split) {
        const initial = rows;
        rows = [];
        await collect("accepted");
        await collect("control");
        rows = initial;
        const dispatch = (await collect("accepted")).events;
        assert.deepEqual(
          dispatch.map((event) => event.subject),
          [id],
        );
        await source.event(dispatch[0]);
        const pollState = join(home, `${id}-accepted-collector.json`);
        const saved = JSON.parse(readFileSync(pollState, "utf8"));
        writeFileSync(pollState, JSON.stringify({ ...saved, accepted: [id], events: [] }));
      } else
        await source.event({
          id: `recovery-material-${id}`,
          type: "issue.ready",
          subject: next.id,
          summary: "ready",
          detail: JSON.stringify({ id: next.id, excluded: outside ? [child.id] : [], unassigned: [] }),
        });
      const waitCard = async (title: string) => {
        for (let i = 0; i < 200; i++) {
          await worker.tick();
          const card = (await owner.state()).cards.find(
            (c: { title: string; state: string }) => c.title === title && c.state === "open",
          );
          if (card && worker.entries().length === 0) return card;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(`Missing card ${title}`);
      };
      if (ruled) {
        const question = await waitCard("请选择头像验收要求");
        writeFileSync(alignmentOutput, draft);
        await owner.answer(question.id, { choice: 0 });
      }
      const card = await waitCard("确认恢复前需求");
      const worktree = join(home, `hasaki-worktree-${id}-avatar`);
      const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      if (outside) rmSync(developmentOutput);
      await approveAgreement(card);
      if (outside) {
        const question = await waitCard("开发问题");
        writeFileSync(
          itemPath,
          JSON.stringify({ ...next, treeVersion: 2, children: [{ ...child, ownerId: "another-colleague" }] }),
        );
        const state = join(repo, ".git", "issue-tracker-workspaces");
        const digest = createHash("sha256").update(id).digest("hex");
        const active = JSON.parse(readFileSync(join(state, `${digest}.development-current.json`), "utf8"));
        const config = JSON.parse(readFileSync(configPath, "utf8"));
        const manualLauncher = join(home, "manual-launcher.mjs");
        const manualConfig = join(home, "manual-receiver.json");
        writeFileSync(
          manualLauncher,
          readFileSync(launcher, "utf8")
            .replace(`writeFileSync(${JSON.stringify(developmentContext)},readFileSync(4));`, "")
            .replace("['inherit','inherit','inherit',3,4]", "['inherit','inherit','inherit',3]"),
          { mode: 0o700 },
        );
        writeFileSync(manualConfig, JSON.stringify({ ...config, developmentLauncher: manualLauncher }));
        const reopen = spawnSync(
          process.execPath,
          [
            fileURLToPath(new URL("../examples/recipes/issue-tracker/open-session.ts", import.meta.url)),
            manualConfig,
            "/fake/adapter",
            state,
            id,
            active.entry.session,
            config.alignmentSessionDir,
            "development",
            active.route.hash,
            active.token,
            active.entry.window,
            active.entry.workspace,
          ],
          { cwd: worktree, encoding: "utf8" },
        );
        assert.equal(reopen.status, 0, reopen.stderr);
        writeFileSync(developmentOutput, "已完成开发");
        await owner.answer(question.id, { choice: 0 });
      }
      const outage = await waitCard("请核对工作项和访问权限");
      if (legacy) makeLegacyApproval(id);
      if (recovery === "legacy split") makeLegacyApproval(id, "no-child-allocations");
      const fresh: typeof next = split
        ? { ...next, children: [child] }
        : outside
          ? { ...next, treeVersion: 3, children: [{ ...child, ownerId: "third-colleague" }] }
          : { ...next, description: "requirements changed during outage" };
      writeFileSync(itemPath, JSON.stringify(fresh));
      rows = [fresh, ...(fresh.children ?? [])];
      const intents = join(repo, ".git", "issue-tracker-workspaces", "commit-intents");
      const intentFile = readdirSync(intents)
        .map((name) => join(intents, name))
        .find((path) => JSON.parse(readFileSync(path, "utf8")).itemId === id);
      assert.ok(intentFile);
      const pending = readFileSync(intentFile, "utf8");
      const candidate = JSON.parse(pending);
      assert.equal(candidate.installState, "unattempted");
      const ambiguous =
        recovery.includes("ambiguous split") || ["rewind-only split", "missing reflog split"].includes(recovery);
      if (recovery.includes("ambiguous split") || recovery === "rewind-only split") {
        execFileSync("git", ["update-ref", candidate.ref, candidate.commit, before], { cwd: worktree });
        execFileSync("git", ["update-ref", candidate.ref, before, candidate.commit], { cwd: worktree });
      }
      if (recovery === "rewind-only split" || recovery === "missing reflog split") {
        const reflog = join(repo, ".git", "logs", candidate.ref);
        if (recovery === "missing reflog split") rmSync(reflog);
        else {
          const transitions = readFileSync(reflog, "utf8").trimEnd().split("\n");
          const rewind = transitions.at(-1) ?? "";
          assert.deepEqual(rewind.split(" ", 2), [candidate.commit, before]);
          writeFileSync(reflog, `${transitions.slice(0, -2).concat(rewind).join("\n")}\n`);
          const newIds = execFileSync("git", ["reflog", "show", "--format=%H", candidate.ref], {
            cwd: worktree,
            encoding: "utf8",
          })
            .trim()
            .split("\n");
          assert.ok(newIds.includes(before));
          assert.ok(!newIds.includes(candidate.commit));
        }
      }
      rmSync(trackerDown);
      rmSync(checkAction);
      await owner.answer(outage.id, { choice: 0 });
      if (outside) {
        for (let i = 0; i < 200; i++) {
          await worker.tick();
          if (
            worker.entries().length === 0 &&
            execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim() === candidate.commit
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(
          execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(),
          candidate.commit,
        );
        return;
      }
      const recheck = await waitCard("请核对工作项和访问权限");
      assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "verified edit");
      if (ambiguous) {
        assert.match(recheck.text, /无法确认先前的提交是否曾经安装/);
        assert.equal(readFileSync(intentFile, "utf8"), pending);
      } else if (split) {
        assert.deepEqual(
          (await collect("control")).events.map((event) => event.subject),
          [child.id],
        );
        assert.deepEqual((await collect("accepted")).events, [], "the eligible overlapping child stays covered");
        const title = "确认拆分后的父项范围";
        const revised = `重新对齐\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: `范围：保留父项已有头像改动，子项后续独立处理〔范围外子项：${child.id}〕\n验收项：显示头像\n待验项：无`, options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``;
        assert.match(recheck.text, /范围/);
        assert.equal(existsSync(intentFile), false);
        assert.equal(
          readFileSync(join(intents, "..", "commit-intents-invalidated", basename(intentFile)), "utf8"),
          pending,
        );
        writeFileSync(alignmentOutput, ruled ? conflict : revised);
        await owner.answer(recheck.id, { choice: 0 });
        if (ruled) {
          const question = await waitCard("请选择头像验收要求");
          writeFileSync(alignmentOutput, revised);
          await owner.answer(question.id, { choice: 0 });
        }
        const adjudication = await waitCard(title);
        const calls = () =>
          readFileSync(piLog, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
        const session = (args: string[]) => args[args.indexOf("--session-id") + 1];
        assert.equal(session(calls().at(-1)), session(calls()[0]));
        assert.deepEqual((await collect("accepted")).events, [], "the child stays covered while adjudication is open");
        assert.equal(readFileSync(join(worktree, "file"), "utf8"), "verified edit");
        assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
        const callsBeforeApproval = calls().length;
        rmSync(developmentEdit);
        rmSync(developmentOutput);
        await approveAgreement(adjudication);
        await waitCard("开发问题");
        assert.equal(calls().length, callsBeforeApproval + 1);
        assert.deepEqual(JSON.parse(readFileSync(itemLaunchLog, "utf8").trim().split("\n").at(-1)!), {
          phase: "development",
          cwd: execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: worktree, encoding: "utf8" }).trim(),
        });
        assert.equal(readFileSync(join(worktree, "file"), "utf8"), "verified edit");
        assert.ok(!readdirSync(home).some((name) => name.startsWith(`hasaki-worktree-${child.id}-`)));
      } else if (legacy) {
        writeFileSync(
          alignmentOutput,
          `重新对齐\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: "确认旧约定的新资料", text: "重新确认", options: ["继续", "稍后"] }] })}\n\`\`\``,
        );
        await owner.answer(recheck.id, { choice: 0 });
        await waitCard("确认旧约定的新资料");
        assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
        assert.equal(readFileSync(join(worktree, "file"), "utf8"), "verified edit");
      }
    } finally {
      writeFileSync(pi, originalPi);
      writeFileSync(itemPath, JSON.stringify(item));
      for (const path of [
        alignmentOutput,
        developmentOutput,
        developmentEdit,
        trackerDown,
        checkAction,
        checkLog,
        cmuxState,
        piLog,
        launchLog,
      ])
        rmSync(path, { force: true });
    }
  });

test("batched dispatches stay ordered across bounded pending wake-ups", () => {
  const next = { ...item, id: "ABC-90", rootId: "ABC-90" };
  writeFileSync(itemPath, JSON.stringify(next));
  const contextPath = join(home, "batch-context.json");
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const unrelated = Array.from({ length: 10 }, (_, index) => ({
    key: `other-${index}`,
    at: "2099-01-01T00:00:00.000Z",
    about: `unrelated ${index}`,
  }));
  const events = Array.from({ length: 12 }, (_, index) => ({
    id: `batch-${index}`,
    source: "issue-tracker",
    type: "issue.ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  }));
  const run = (context: unknown, number: number) => {
    writeFileSync(contextPath, JSON.stringify(context));
    const child = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(number) },
      encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    const receipt = resultFrom(readMessage(child.stdout), {});
    assert.equal(receipt.problem, undefined, child.stderr);
    return receipt.result;
  };
  try {
    writeFileSync(alignmentOutput, `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: unrelated })}\n\`\`\``);
    let result = run({ events: [...events, events[1]], answers: [], timers: [] }, 900001);
    const restoredTimers = (result.later ?? []).filter((timer) => timer.key.startsWith("other-"));
    assert.equal(restoredTimers.length, 10);
    const wake = result.ask?.find((ask) => ask.title === "继续处理排队工作项");
    assert.ok(wake);
    writeFileSync(alignmentOutput, "完成");
    result = run({ events: [], answers: [{ ...wake, choice: 0 }], timers: [] }, 900100);
    assert.ok((result.later?.length ?? 0) <= 10);
    const digest = createHash("sha256").update(next.id).digest("hex");
    const materialsPath = join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`);
    const processed = [JSON.parse(readFileSync(materialsPath, "utf8")).events[0].id];
    const wakeTimers = () => (result.later ?? []).filter((timer) => timer.key.startsWith("issue-pending:"));
    for (let turn = 0; wakeTimers().length && turn <= events.length; turn++) {
      result = run({ events: [], answers: [], timers: wakeTimers() }, 900002 + turn);
      assert.ok((result.later?.length ?? 0) <= 10);
      restoredTimers.push(...(result.later ?? []).filter((timer) => timer.key.startsWith("other-")));
      const current = JSON.parse(readFileSync(materialsPath, "utf8")).events[0].id;
      if (processed.at(-1) !== current) processed.push(current);
    }
    assert.deepEqual(
      restoredTimers.sort((a, b) => a.key.localeCompare(b.key)),
      unrelated,
    );
    assert.deepEqual(
      processed,
      events.map((event) => event.id),
    );
    assert.equal(wakeTimers().length, 0);
    assert.equal(
      readFileSync(launchLog, "utf8")
        .split("\n")
        .filter((line) => line === "alignment").length,
      events.length,
    );
  } finally {
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

test("a full receipt keeps its timers and continues through a real hub card", async () => {
  const next = { ...item, id: "ABC-91", rootId: "ABC-91" };
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const contextPath = join(home, "hub-batch-context.json");
  const unrelated = Array.from({ length: 10 }, (_, index) => ({
    key: `hub-other-${index}`,
    at: "2099-01-01T00:00:00.000Z",
    about: `unrelated ${index}`,
  }));
  const run = (job: { run: number; context: unknown }) => {
    writeFileSync(contextPath, JSON.stringify(job.context));
    const child = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
    });
    assert.equal(child.status, 0, child.stderr);
    const result = resultFrom(readMessage(child.stdout), {});
    assert.equal(result.problem, undefined, child.stderr);
    return result.result;
  };
  let claimed: { run: number; token: string } | undefined;
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(alignmentOutput, `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: unrelated })}\n\`\`\``);
    for (const id of ["hub-batch-one", "hub-batch-two"])
      await source.event({
        id,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
    const now = Date.now();
    const first = hub.claimNext("receiver", "hub-batch-first", now);
    assert.ok(first);
    claimed = first;
    const receipt = run(first);
    assert.equal(receipt.outcome, "done");
    assert.equal(receipt.later?.length, 10);
    assert.deepEqual(receipt.later, unrelated);
    hub.finish(first.run, first.token, receipt, now);
    claimed = undefined;
    const card = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "继续处理排队工作项");
    assert.ok(card);
    await owner.answer(card.id, { choice: 0 });
    const nextNow = Math.max(now + 4000, Date.now());
    const nextJob = hub.claimNext("receiver", "hub-batch-next", nextNow);
    assert.ok(nextJob);
    claimed = nextJob;
    assert.deepEqual(
      nextJob.context.waiting
        .filter((timer) => timer.key.startsWith("hub-other-"))
        .sort((a, b) => a.key.localeCompare(b.key)),
      unrelated,
    );
    writeFileSync(alignmentOutput, "完成");
    const nextReceipt = run(nextJob);
    assert.equal(nextReceipt.outcome, "done");
    hub.finish(nextJob.run, nextJob.token, nextReceipt, nextNow);
    claimed = undefined;
    assert.equal(nextReceipt.later?.length, 1);
    hub.tick(nextNow + 1000);
    const pending = hub.claimNext("receiver", "hub-batch-pending", nextNow + 1000);
    assert.ok(pending);
    claimed = pending;
    assert.equal(pending.context.timers[0]?.key, nextReceipt.later?.[0].key);
    const pendingReceipt = run(pending);
    assert.equal(pendingReceipt.outcome, "done");
    assert.equal(pendingReceipt.later?.length ?? 0, 0);
    hub.finish(pending.run, pending.token, pendingReceipt, nextNow + 1000);
    claimed = undefined;
  } finally {
    if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

for (const repeatedMove of [false, true])
  test(`full receipts apply imminent timer cancellation and ${repeatedMove ? "ordered moves" : "a move"} before queued dispatches`, async () => {
    const next = { ...item, id: repeatedMove ? "ABC-94" : "ABC-95", rootId: repeatedMove ? "ABC-94" : "ABC-95" };
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const contextPath = join(home, "hub-cancellation-context.json");
    const now = Date.now() + 120_000;
    const imminent = new Date(now + 1000).toISOString();
    const future = "2099-01-01T00:00:00.000Z";
    const operations = [
      { key: "cancel-imminent", cancel: true },
      { key: "move-imminent", at: future, about: "first move" },
      ...(repeatedMove ? [{ key: "move-imminent", at: "2099-02-01T00:00:00.000Z", about: "second move" }] : []),
      ...Array.from({ length: repeatedMove ? 7 : 8 }, (_, index) => ({
        key: `new-future-${index}`,
        at: future,
        about: "new",
      })),
    ];
    let claimed: { run: number; token: string } | undefined;
    try {
      writeFileSync(itemPath, JSON.stringify(next));
      const event = (id: string) => ({
        id,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
      await source.event(event(`cancel-seed-${next.id}`));
      const seed = hub.claimNext("receiver", `cancel-seed-claim-${next.id}`, now);
      assert.ok(seed);
      claimed = seed;
      hub.finish(
        seed.run,
        seed.token,
        {
          outcome: "done",
          later: [
            { key: "cancel-imminent", at: imminent, about: "cancel me" },
            { key: "move-imminent", at: imminent, about: "move me" },
          ],
        },
        now,
      );
      claimed = undefined;
      await source.event(event(`cancel-first-${next.id}`));
      await source.event(event(`cancel-queued-${next.id}`));
      const job = hub.claimNext("receiver", `cancel-job-${next.id}`, now);
      assert.ok(job);
      claimed = job;
      writeFileSync(contextPath, JSON.stringify(job.context));
      writeFileSync(alignmentOutput, `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: operations })}\n\`\`\``);
      const child = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
      });
      assert.equal(child.status, 0, child.stderr);
      const receipt = resultFrom(readMessage(child.stdout), {});
      assert.equal(receipt.problem, undefined);
      assert.deepEqual(receipt.result.later, operations);
      hub.finish(job.run, job.token, receipt.result, now);
      claimed = undefined;
      const card = (await owner.state()).cards.find(
        (entry: { title: string; state: string }) => entry.title === "继续处理排队工作项" && entry.state === "open",
      );
      assert.ok(card);
      await owner.answer(card.id, { choice: 0 });
      hub.tick(now + 2000);
      const follow = hub.claimNext("receiver", `cancel-follow-${next.id}`, now + 2000);
      assert.ok(follow);
      claimed = follow;
      assert.ok(follow.context.timers.every((timer) => !["cancel-imminent", "move-imminent"].includes(timer.key)));
      assert.equal(
        follow.context.waiting.find((timer) => timer.key === "move-imminent")?.about,
        repeatedMove ? "second move" : "first move",
      );
    } finally {
      if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
      writeFileSync(itemPath, JSON.stringify(item));
      for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
    }
  });

for (const alreadyOpen of [false, true])
  test(`five questions and ten cancellations keep queued dispatches reachable${alreadyOpen ? " when all keys are already open" : ""}`, async () => {
    const next = { ...item, id: alreadyOpen ? "ABC-98" : "ABC-97", rootId: alreadyOpen ? "ABC-98" : "ABC-97" };
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const contextPath = join(home, "five-questions-context.json");
    const now = Date.now() + 120_000;
    const operations = Array.from({ length: 10 }, (_, index) => ({ key: `five-${index}`, cancel: true as const }));
    const questions = Array.from({ length: 5 }, (_, index) => ({
      key: `${next.id}-five-question-${index}`,
      title: `${next.id} 问题 ${index}`,
      text: `内容 ${index}`,
      options: ["继续", "稍后"],
      recommend: 1,
    }));
    const run = (job: { run: number; context: unknown }) => {
      writeFileSync(contextPath, JSON.stringify(job.context));
      const child = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
      });
      assert.equal(child.status, 0, child.stderr);
      const receipt = resultFrom(readMessage(child.stdout), {});
      assert.equal(receipt.problem, undefined);
      return receipt.result;
    };
    let claimed: { run: number; token: string } | undefined;
    try {
      writeFileSync(itemPath, JSON.stringify(next));
      const event = (id: string) => ({
        id,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
      await source.event(event(`${next.id}-five-seed`));
      const seed = hub.claimNext("receiver", `${next.id}-five-seed`, now);
      assert.ok(seed);
      claimed = seed;
      const seedLater = operations.map(({ key }) => ({ key, at: new Date(now + 1000).toISOString(), about: key }));
      if (alreadyOpen) {
        writeFileSync(
          alignmentOutput,
          `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: seedLater, ask: questions })}\n\`\`\``,
        );
        hub.finish(seed.run, seed.token, run(seed), now);
      } else {
        hub.finish(seed.run, seed.token, { outcome: "done", later: seedLater }, now);
      }
      claimed = undefined;
      for (const id of ["five-first", "five-second", "five-third"]) await source.event(event(`${next.id}-${id}`));
      const job = hub.claimNext("receiver", `${next.id}-five-job`, now);
      assert.ok(job);
      claimed = job;
      writeFileSync(
        alignmentOutput,
        `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: operations, ask: questions })}\n\`\`\``,
      );
      const receipt = run(job);
      assert.deepEqual(receipt.later, operations);
      assert.equal(receipt.ask?.length, 5);
      for (const [index, question] of questions.entries()) {
        const actual: NonNullable<typeof receipt.ask>[number] | undefined = receipt.ask?.[index];
        assert.deepEqual(
          {
            key: actual?.key,
            title: actual?.title,
            text: actual?.text,
            options: actual?.options,
            recommend: actual?.recommend,
          },
          question,
        );
      }
      hub.finish(job.run, job.token, receipt, now);
      claimed = undefined;
      const cards = (await owner.state()).cards.filter((card: { title: string }) =>
        questions.some((q) => q.title === card.title),
      );
      assert.equal(cards.length, 5);
      await owner.answer(cards.find((card: { title: string }) => card.title === questions[0].title).id, { choice: 1 });
      writeFileSync(alignmentOutput, "完成");
      const processed: string[] = [];
      const launchesBeforeQueue = readFileSync(launchLog, "utf8")
        .split("\n")
        .filter((line) => line === "alignment").length;
      const digest = createHash("sha256").update(next.id).digest("hex");
      for (let index = 0; index < 2; index++) {
        const at = now + 3000 + index * 2000;
        hub.tick(at);
        const follow = hub.claimNext("receiver", `five-follow-${index}`, at);
        assert.ok(follow);
        claimed = follow;
        assert.ok(follow.context.timers.every((timer) => !timer.key.startsWith("five-")));
        const nextReceipt = run(follow);
        hub.finish(follow.run, follow.token, nextReceipt, at);
        claimed = undefined;
        const material = JSON.parse(
          readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
        );
        processed.push(material.events.find((entry: { type: string }) => entry.type === "issue.ready").id);
      }
      assert.deepEqual(processed, [`${next.id}-five-second`, `${next.id}-five-third`]);
      assert.equal(
        readFileSync(launchLog, "utf8")
          .split("\n")
          .filter((line) => line === "alignment").length,
        launchesBeforeQueue + 2,
      );
      for (const question of questions.slice(1)) {
        await owner.answer(cards.find((card: { title: string }) => card.title === question.title).id, { choice: 1 });
      }
      const follow = hub.claimNext("receiver", "five-other-answers", now + 9000);
      assert.ok(follow);
      claimed = follow;
      assert.equal(follow.context.answers.length, 4);
      const nextReceipt = run(follow);
      hub.finish(follow.run, follow.token, nextReceipt, now + 9000);
      claimed = undefined;
      hub.tick(now + 10000);
      assert.equal(hub.claimNext("receiver", "five-no-repeat", now + 10000), null);
    } finally {
      if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
      writeFileSync(itemPath, JSON.stringify(item));
      for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
    }
  });

for (const scenario of [
  "mixed-answer",
  "wrapped-claim",
  "wrapped-claim-early",
  "wrapped-claim-ordinary",
  "wrapped-claim-fresh",
  "wrapped-claim-card",
  "wrapped-claim-five",
  "wrapped-claim-relay-five",
  "wrapped-claim-relay-card-five",
  "wrapped-claim-relay-card-recovery",
  "wrapped-claim-relay-spent",
] as const)
  test(`expired bundle claim remains reachable without duplication: ${scenario}`, async () => {
    const next = { ...item, id: `ABC-lease-${scenario}`, rootId: `ABC-lease-${scenario}` };
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const contextPath = join(home, "lease-bundle-context.json");
    const now = Date.now() + 120_000;
    const operations = Array.from({ length: 10 }, (_, index) => ({ key: `lease-${index}`, cancel: true as const }));
    const questions = Array.from({ length: 5 }, (_, index) => ({
      key: `lease-question-${index}`,
      title: `租约问题 ${scenario} ${index}`,
      text: "请选择",
      options: ["继续", "稍后"],
    }));
    const run = (job: { run: number; context: unknown }) => {
      writeFileSync(contextPath, JSON.stringify(job.context));
      const child = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
      });
      assert.equal(child.status, 0, child.stderr);
      const receipt = resultFrom(readMessage(child.stdout), {});
      assert.equal(receipt.problem, undefined, child.stderr);
      return receipt.result;
    };
    let claimed: { run: number; token: string } | undefined;
    try {
      writeFileSync(itemPath, JSON.stringify(next));
      const event = (id: string) => ({
        id: `${scenario}-${id}`,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
      for (const id of [
        "lease-first",
        "lease-second",
        "lease-third",
        ...(scenario.startsWith("wrapped-claim") ? ["lease-fourth"] : []),
      ])
        await source.event(event(id));
      const first = hub.claimNext("receiver", "lease-first-claim", now);
      assert.ok(first);
      claimed = first;
      writeFileSync(
        alignmentOutput,
        `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: operations, ask: questions })}\n\`\`\``,
      );
      const firstReceipt = run(first);
      assert.equal(firstReceipt.ask?.length, 5);
      assert.equal(firstReceipt.later?.length, 10);
      hub.finish(first.run, first.token, firstReceipt, now);
      claimed = undefined;
      const cards = (await owner.state()).cards.filter((card: { title: string }) =>
        questions.some((q) => q.title === card.title),
      );
      assert.equal(cards.length, 5);
      await owner.answer(cards.find((card: { title: string }) => card.title === questions[0].title).id, { choice: 1 });
      writeFileSync(alignmentOutput, "完成");
      const old = hub.claimNext("receiver", "lease-old-claim", now + 1000);
      assert.ok(old);
      claimed = old;
      const oldReceipt = run(old);
      assert.ok(
        oldReceipt.later?.some((timer) => timer.key.startsWith("issue-pending:")),
        JSON.stringify({ oldReceipt, context: old.context }),
      );
      hub.heartbeat("receiver", [], now + 302_000);
      hub.sweep(now + 302_000);
      assert.equal((await owner.state()).runs.find((entry: { id: number }) => entry.id === old.run)?.state, "unknown");
      claimed = undefined;
      await owner.answer(cards.find((card: { title: string }) => card.title === questions[1].title).id, { choice: 1 });
      const later = hub.claimNext("receiver", "lease-later-claim", now + 303_000);
      assert.ok(later);
      claimed = later;
      const oldWake = (oldReceipt.later ?? []).filter((timer) => timer.key.startsWith("issue-pending:"));
      assert.equal(oldWake.length, scenario.startsWith("wrapped-claim") ? 2 : 1);
      const ordinary = { key: "ordinary-wake", at: new Date(now + 304_000).toISOString(), about: "普通定时" };
      if (scenario.startsWith("wrapped-claim"))
        writeFileSync(
          alignmentOutput,
          `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: scenario === "wrapped-claim-card" || scenario === "wrapped-claim-five" ? operations : scenario === "wrapped-claim-ordinary" ? [...operations.slice(0, 8), ordinary] : operations.slice(0, 9), ...(scenario === "wrapped-claim-five" ? { ask: questions } : {}) })}\n\`\`\``,
        );
      const laterReceipt = run(later);
      const republishedWake = (laterReceipt.later ?? []).filter((timer) => timer.key.startsWith("issue-pending:"));
      if (scenario === "mixed-answer") assert.deepEqual(republishedWake, oldWake);
      else
        assert.equal(
          republishedWake.length,
          scenario === "wrapped-claim-card" || scenario === "wrapped-claim-five" ? 0 : 1,
        );
      hub.finish(later.run, later.token, laterReceipt, now + 303_000);
      claimed = undefined;
      if (
        [
          "wrapped-claim-relay-five",
          "wrapped-claim-relay-card-five",
          "wrapped-claim-relay-card-recovery",
          "wrapped-claim-relay-spent",
        ].includes(scenario)
      ) {
        const throughCard =
          scenario === "wrapped-claim-relay-card-five" || scenario === "wrapped-claim-relay-card-recovery";
        await source.event(event("lease-fresh"));
        writeFileSync(
          alignmentOutput,
          `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: operations, ask: throughCard ? [] : questions })}\n\`\`\``,
        );
        hub.tick(now + 303_200);
        const mixed = hub.claimNext("receiver", "relay-five-fresh", now + 303_200);
        assert.ok(mixed);
        claimed = mixed;
        assert.ok(mixed.context.events.some((entry) => entry.id === `${scenario}-lease-fresh`));
        assert.ok(mixed.context.timers.some((timer) => timer.key === republishedWake[0].key));
        const mixedReceipt = run(mixed);
        assert.equal(mixedReceipt.ask?.length, throughCard ? 1 : 5);
        assert.equal(mixedReceipt.later?.length, 10);
        hub.finish(mixed.run, mixed.token, mixedReceipt, now + 303_200);
        claimed = undefined;
        const overflowCard = throughCard
          ? (await owner.state()).cards.find(
              (card: { title: string; state: string }) => card.title === "继续处理排队工作项" && card.state === "open",
            )
          : undefined;
        if (throughCard) assert.ok(overflowCard);
        if (scenario !== "wrapped-claim-relay-spent") hub.finish(old.run, old.token, oldReceipt, now + 303_201);
        if (scenario === "wrapped-claim-relay-spent") {
          await owner.answer(cards.find((card: { title: string }) => card.title === questions[2].title).id, {
            choice: 1,
          });
          const answer = hub.claimNext("receiver", "spent-relay-answer", now + 303_300);
          assert.ok(answer);
          claimed = answer;
          writeFileSync(
            alignmentOutput,
            `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: operations.slice(0, 9) })}\n\`\`\``,
          );
          const reply = run(answer);
          const relay = reply.later?.find((timer) => timer.key.startsWith("issue-pending:"));
          assert.ok(relay);
          assert.notEqual(relay.key, republishedWake[0].key);
          hub.finish(answer.run, answer.token, reply, now + 303_300);
          claimed = undefined;
        }
        writeFileSync(alignmentOutput, "完成");
        const digest = createHash("sha256").update(next.id).digest("hex");
        const processed: string[] = [];
        for (let index = 0; index < (scenario === "wrapped-claim-relay-spent" ? 3 : 2); index++) {
          const at = now + 304_000 + index * 2000;
          hub.tick(at);
          const wake = hub.claimNext("receiver", `relay-five-drain-${index}`, at);
          assert.ok(wake);
          claimed = wake;
          const before = readFileSync(launchLog, "utf8");
          const receipt = run(wake);
          const material = JSON.parse(
            readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
          );
          if (readFileSync(launchLog, "utf8") !== before)
            processed.push(material.events.find((entry: { type: string }) => entry.type === "issue.ready").id);
          hub.finish(wake.run, wake.token, receipt, at);
          claimed = undefined;
        }
        assert.deepEqual(processed, [`${scenario}-lease-third`, `${scenario}-lease-fourth`]);
        if (scenario === "wrapped-claim-relay-spent") return;
        if (overflowCard) {
          if (scenario === "wrapped-claim-relay-card-recovery") {
            await owner.answer(cards.find((card: { title: string }) => card.title === questions[3].title).id, {
              choice: 1,
            });
          } else {
            await source.event(event("lease-fresh-after-card"));
          }
          await owner.answer(overflowCard.id, { choice: 0 });
          const resumed = hub.claimNext("receiver", "relay-card-five-resume", now + 308_000);
          assert.ok(resumed);
          claimed = resumed;
          writeFileSync(
            alignmentOutput,
            `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: operations, ask: questions })}\n\`\`\``,
          );
          if (scenario === "wrapped-claim-relay-card-recovery") writeFileSync(trackerDown, "down");
          let receipt = run(resumed);
          if (scenario === "wrapped-claim-relay-card-recovery") {
            rmSync(trackerDown, { force: true });
            const recovery = receipt.ask?.find((ask) => ask.title === "请核对工作项和访问权限");
            assert.ok(recovery);
            const recoveryToken = /issue-continuation:([a-f0-9]{64})$/.exec(recovery.about ?? "")?.[1];
            assert.ok(recoveryToken);
            const savedRecovery = JSON.parse(
              readFileSync(
                join(repo, ".git", "issue-tracker-workspaces", "continuations", `${recoveryToken}.json`),
                "utf8",
              ),
            );
            assert.deepEqual(savedRecovery.recovered?.sort(), oldWake.map((timer) => timer.key).sort());
            hub.finish(resumed.run, resumed.token, receipt, now + 308_000);
            claimed = undefined;
            const card = (await owner.state()).cards.find(
              (entry: { title: string; state: string }) => entry.title === recovery.title && entry.state === "open",
            );
            assert.ok(card);
            await owner.answer(card.id, { choice: 0 });
            const restored = hub.claimNext("receiver", "relay-card-recovery", now + 308_100);
            assert.ok(restored);
            claimed = restored;
            receipt = run(restored);
            const continuationPath = join(
              repo,
              ".git",
              "issue-tracker-workspaces",
              "continuations",
              `item-${digest}`,
              `${createHash("sha256").update(`issue-receiver-run:${restored.run}`).digest("hex")}.json`,
            );
            const continuation = JSON.parse(readFileSync(continuationPath, "utf8"));
            assert.deepEqual(continuation.recovered?.sort(), oldWake.map((timer) => timer.key).sort());
            hub.finish(restored.run, restored.token, receipt, now + 308_100);
            claimed = undefined;
          } else {
            assert.deepEqual(receipt.later, operations);
            assert.equal(receipt.ask?.length, 5);
            hub.finish(resumed.run, resumed.token, receipt, now + 308_000);
            claimed = undefined;
          }
          writeFileSync(alignmentOutput, "完成");
        }
        const calls = readFileSync(launchLog, "utf8")
          .split("\n")
          .filter((line) => line === "alignment").length;
        await owner.answer(cards.find((card: { title: string }) => card.title === questions[2].title).id, {
          choice: 1,
        });
        const answer = hub.claimNext("receiver", "relay-five-answer", now + 309_000);
        assert.ok(answer);
        claimed = answer;
        assert.equal(answer.context.timers.length, 0);
        const reply = run(answer);
        assert.deepEqual(
          reply.later?.filter((timer) => timer.key.startsWith("issue-pending:")),
          oldWake,
        );
        hub.finish(answer.run, answer.token, reply, now + 309_000);
        claimed = undefined;
        assert.equal(
          readFileSync(launchLog, "utf8")
            .split("\n")
            .filter((line) => line === "alignment").length,
          calls + 1,
        );
        hub.tick(now + 310_000);
        assert.equal(hub.claimNext("receiver", "relay-five-no-repeat", now + 310_000), null);
        return;
      }
      if (scenario === "wrapped-claim-five") {
        hub.finish(old.run, old.token, oldReceipt, now + 303_001);
        writeFileSync(alignmentOutput, "完成");
        hub.tick(now + 304_000);
        const drain = hub.claimNext("receiver", "five-recovered-drain", now + 304_000);
        assert.ok(drain);
        assert.ok(drain.context.timers.some((timer) => oldWake.some((entry) => entry.key === timer.key)));
        claimed = drain;
        const drained = run(drain);
        hub.finish(drain.run, drain.token, drained, now + 304_000);
        claimed = undefined;
        const calls = readFileSync(launchLog, "utf8")
          .split("\n")
          .filter((line) => line === "alignment").length;
        await owner.answer(cards.find((card: { title: string }) => card.title === questions[2].title).id, {
          choice: 1,
          text: "original answer",
        });
        const answer = hub.claimNext("receiver", "five-recovered-answer", now + 304_100);
        assert.ok(answer);
        claimed = answer;
        const reply = run(answer);
        assert.deepEqual(
          reply.later?.filter((timer) => timer.key.startsWith("issue-pending:")),
          oldWake,
        );
        hub.finish(answer.run, answer.token, reply, now + 304_100);
        claimed = undefined;
        assert.equal(
          readFileSync(launchLog, "utf8")
            .split("\n")
            .filter((line) => line === "alignment").length,
          calls + 1,
        );
        const digest = createHash("sha256").update(next.id).digest("hex");
        const material = JSON.parse(
          readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
        );
        assert.ok(material.answers.some((entry: { text?: string }) => entry.text === "original answer"));
        for (let index = 0; index < 3; index++) {
          const at = now + 305_000 + index * 2000;
          hub.tick(at);
          const wake = hub.claimNext("receiver", `five-recovered-final-${index}`, at);
          if (!wake) continue;
          claimed = wake;
          hub.finish(wake.run, wake.token, run(wake), at);
          claimed = undefined;
        }
        const finalCalls = readFileSync(launchLog, "utf8")
          .split("\n")
          .filter((line) => line === "alignment").length;
        assert.ok(finalCalls === calls + 1 || finalCalls === calls + 2);
        return;
      }
      if (scenario === "wrapped-claim-early") hub.finish(old.run, old.token, oldReceipt, now + 303_001);
      writeFileSync(
        alignmentOutput,
        scenario === "mixed-answer"
          ? `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "wake-question", title: "唤醒问题", text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\``
          : "完成",
      );
      if (scenario === "mixed-answer")
        await owner.answer(cards.find((card: { title: string }) => card.title === questions[2].title).id, {
          choice: 1,
        });
      const digest = createHash("sha256").update(next.id).digest("hex");
      const worktree = join(home, `hasaki-worktree-${next.id}-avatar`);
      const head = execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      const callsBefore = readFileSync(launchLog, "utf8")
        .split("\n")
        .filter((line) => line === "alignment").length;
      if (scenario === "wrapped-claim-card") {
        const card = (await owner.state()).cards.find(
          (card: { title: string; state: string }) => card.title === "继续处理排队工作项" && card.state === "open",
        );
        assert.ok(card);
        await owner.answer(card.id, { choice: 0 });
        const reopen = hub.claimNext("receiver", "lease-overflow-answer", now + 303_100);
        assert.ok(reopen);
        claimed = reopen;
        const reply = run(reopen);
        assert.deepEqual(reply.later, oldWake);
        hub.finish(reopen.run, reopen.token, reply, now + 303_100);
        claimed = undefined;
      }
      if (scenario === "wrapped-claim-fresh") {
        await source.event(event("lease-fresh"));
        writeFileSync(
          alignmentOutput,
          `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: operations.slice(0, 9) })}\n\`\`\``,
        );
        const at = now + 303_200;
        hub.tick(at);
        const mixed = hub.claimNext("receiver", "lease-fresh-with-relay", at);
        assert.ok(mixed);
        claimed = mixed;
        assert.ok(mixed.context.events.some((entry) => entry.id === `${scenario}-lease-fresh`));
        assert.ok(mixed.context.timers.some((timer) => timer.key === republishedWake[0].key));
        const reply = run(mixed);
        const nextRelay = reply.later?.find((timer) => timer.key.startsWith("issue-pending:"));
        assert.ok(nextRelay);
        assert.notEqual(nextRelay.key, republishedWake[0].key);
        assert.equal(nextRelay.about, republishedWake[0].about);
        hub.finish(mixed.run, mixed.token, reply, at);
        claimed = undefined;
        writeFileSync(alignmentOutput, "完成");
      }
      const processed: string[] = [];
      let wakeCount = 0;
      for (let index = 0; index < 4; index++) {
        const at = now + 304_000 + index * 2000;
        hub.tick(at);
        const wake = hub.claimNext("receiver", `lease-wake-${index}`, at);
        if (wake) {
          wakeCount++;
          claimed = wake;
          const beforeWake = readFileSync(launchLog, "utf8")
            .split("\n")
            .filter((line) => line === "alignment").length;
          const receipt = run(wake);
          if (scenario === "wrapped-claim-ordinary" && index === 0) {
            assert.ok(wake.context.timers.some((timer) => timer.key === ordinary.key));
            assert.deepEqual(receipt.later, oldWake);
          }
          const afterWake = readFileSync(launchLog, "utf8")
            .split("\n")
            .filter((line) => line === "alignment").length;
          const material = JSON.parse(
            readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
          );
          if (afterWake > beforeWake)
            processed.push(
              ...material.events
                .filter(
                  (entry: { id: string }) =>
                    entry.id === `${scenario}-lease-third` ||
                    (scenario.startsWith("wrapped-claim") && entry.id === `${scenario}-lease-fourth`),
                )
                .map((entry: { id: string }) => entry.id.slice(scenario.length + 1)),
            );
          hub.finish(wake.run, wake.token, receipt, at);
          claimed = undefined;
        }
        if (
          index ===
          (scenario === "wrapped-claim" || scenario === "wrapped-claim-ordinary" || scenario === "wrapped-claim-fresh"
            ? 2
            : scenario === "wrapped-claim-card"
              ? 1
              : 0)
        ) {
          if (scenario === "mixed-answer") {
            const wakeCard = (await owner.state()).cards.find((card: { title: string }) => card.title === "唤醒问题");
            assert.ok(wakeCard);
            writeFileSync(alignmentOutput, "完成");
            await owner.answer(wakeCard.id, { choice: 1 });
          }
          hub.finish(old.run, old.token, oldReceipt, at + 1);
          const repeated = hub.finish(old.run, old.token, oldReceipt, at + 2);
          assert.equal(repeated.duplicate, true);
        }
      }
      assert.ok(
        scenario === "wrapped-claim-card"
          ? laterReceipt.ask?.length
          : laterReceipt.later?.some((timer) => timer.key.startsWith("issue-pending:")),
        "pending bundle must stay reachable",
      );
      if (scenario === "mixed-answer")
        assert.equal(
          (await owner.state()).cards.filter((card: { title: string }) => card.title === "唤醒问题").length,
          0,
        );
      assert.equal(
        wakeCount,
        scenario === "wrapped-claim" || scenario === "wrapped-claim-ordinary" || scenario === "wrapped-claim-fresh"
          ? 3
          : 2,
        "late publication must not create another run",
      );
      assert.deepEqual(
        processed,
        scenario.startsWith("wrapped-claim") ? ["lease-third", "lease-fourth"] : ["lease-third", "lease-third"],
      );
      assert.equal(
        readFileSync(launchLog, "utf8")
          .split("\n")
          .filter((line) => line === "alignment").length,
        callsBefore + (scenario === "wrapped-claim-fresh" ? 3 : 2),
      );
      assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), head);
      if (
        scenario === "wrapped-claim-ordinary" ||
        scenario === "wrapped-claim-card" ||
        scenario === "wrapped-claim-fresh"
      )
        return;
      const mixed = run({
        run: scenario === "mixed-answer" ? 999901 : scenario === "wrapped-claim" ? 999902 : 999903,
        context: { events: [{ ...event("lease-fourth"), source: "issue-tracker" }], answers: [], timers: oldWake },
      });
      const mixedMaterial = JSON.parse(
        readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
      );
      assert.equal(
        mixedMaterial.events.find((entry: { type: string }) => entry.type === "issue.ready").id,
        `${scenario}-lease-fourth`,
      );
      const mixedWake = (mixed.later ?? []).filter((timer) => timer.key.startsWith("issue-pending:"));
      assert.deepEqual(
        mixedWake.map((timer) => timer.about),
        oldWake.map((timer) => timer.about),
      );
      assert.equal(mixedWake.length, oldWake.length);
      assert.ok(mixedWake.every((timer) => timer.once && !oldWake.some((old) => old.key === timer.key)));
    } finally {
      if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
      writeFileSync(itemPath, JSON.stringify(item));
      for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
    }
  });

test("full time-sensitive operations retain atomicity and queued dispatches continue by card", async () => {
  const next = { ...item, id: "ABC-96", rootId: "ABC-96" };
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const contextPath = join(home, "atomic-timer-context.json");
  const now = Date.now() + 120_000;
  const operations = Array.from({ length: 10 }, (_, index) => ({ key: `atomic-${index}`, cancel: true as const }));
  const run = (job: { run: number; context: unknown }) => {
    writeFileSync(contextPath, JSON.stringify(job.context));
    const child = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
    });
    assert.equal(child.status, 0, child.stderr);
    const receipt = resultFrom(readMessage(child.stdout), {});
    assert.equal(receipt.problem, undefined, child.stderr);
    assert.doesNotMatch(receipt.result.summary ?? "", /请核对工作项和访问权限/, child.stderr);
    return receipt.result;
  };
  let claimed: { run: number; token: string } | undefined;
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    const event = (id: string) => ({
      id,
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    await source.event(event("atomic-seed"));
    const seed = hub.claimNext("receiver", "atomic-seed", now);
    assert.ok(seed);
    claimed = seed;
    hub.finish(
      seed.run,
      seed.token,
      {
        outcome: "done",
        later: operations.map(({ key }) => ({ key, at: new Date(now + 1000).toISOString(), about: key })),
      },
      now,
    );
    claimed = undefined;
    for (const id of ["atomic-first", "atomic-second", "atomic-third"]) await source.event(event(id));
    const job = hub.claimNext("receiver", "atomic-job", now);
    assert.ok(job);
    claimed = job;
    writeFileSync(
      alignmentOutput,
      `完成\n\n\`\`\`agent-autoloop\n${JSON.stringify({ later: operations, ask: [{ key: "original-question", title: "原有问题", text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\``,
    );
    const receipt = run(job);
    assert.deepEqual(receipt.later, operations, JSON.stringify(receipt));
    assert.equal(receipt.ask?.length, 2);
    hub.finish(job.run, job.token, receipt, now);
    claimed = undefined;
    hub.tick(now + 2000);
    const state = await owner.state();
    const originalCard = state.cards.find((card: { title: string }) => card.title === "原有问题");
    const continuationCard = state.cards.find((card: { title: string }) => card.title === "继续处理排队工作项");
    assert.ok(originalCard);
    assert.ok(continuationCard);
    await owner.answer(continuationCard.id, { choice: 0 });
    writeFileSync(alignmentOutput, "完成");
    const answered = hub.claimNext("receiver", "atomic-card-answer", now + 2500);
    assert.ok(answered);
    claimed = answered;
    const answerReceipt = run(answered);
    assert.equal(answerReceipt.later?.filter((timer) => timer.once).length, 2);
    hub.finish(answered.run, answered.token, answerReceipt, now + 2500);
    claimed = undefined;
    const processed: string[] = [];
    const digest = createHash("sha256").update(next.id).digest("hex");
    for (let index = 0; index < 2; index++) {
      const at = now + 3000 + index * 2000;
      hub.tick(at);
      const follow = hub.claimNext("receiver", `atomic-follow-${index}`, at);
      assert.ok(follow);
      claimed = follow;
      assert.ok(follow.context.timers.every((timer) => !timer.key.startsWith("atomic-")));
      const nextReceipt = run(follow);
      hub.finish(follow.run, follow.token, nextReceipt, at);
      claimed = undefined;
      const material = JSON.parse(
        readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
      );
      processed.push(material.events.find((entry: { type: string }) => entry.type === "issue.ready").id);
    }
    assert.deepEqual(processed, ["atomic-second", "atomic-third"]);
    assert.ok(
      (await owner.state()).cards.some(
        (card: { id: number; state: string }) => card.id === originalCard.id && card.state === "open",
      ),
    );
  } finally {
    if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

test("fresh dispatches defer while agreement and development answers continue", async () => {
  const next = { ...item, id: "ABC-93", rootId: "ABC-93" };
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const contextPath = join(home, "mixed-answer-context.json");
  const event = (id: string) => ({
    id,
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  });
  const run = (job: { run: number; context: unknown }) => {
    writeFileSync(contextPath, JSON.stringify(job.context));
    const child = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
    });
    assert.equal(child.status, 0, child.stderr);
    const result = resultFrom(readMessage(child.stdout), {});
    assert.equal(result.problem, undefined, child.stderr);
    return result.result;
  };
  let claimed: { run: number; token: string } | undefined;
  const now = Date.now() + 60_000;
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认混合需求", text: "范围：混合\n验收项：保留回答\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
    );
    await source.event(event("mixed-original"));
    const first = hub.claimNext("receiver", "mixed-first", now);
    assert.ok(first);
    claimed = first;
    hub.finish(first.run, first.token, run(first), now);
    claimed = undefined;
    const agreement = (await owner.state()).cards.find((card: { title: string }) => card.title === "确认混合需求");
    assert.ok(agreement);
    const confirmation = await approveAgreement(agreement, false, "agreement exact answer");
    await source.event(event("mixed-fresh-agreement"));
    const second = hub.claimNext("receiver", "mixed-second", now + 1);
    assert.ok(second);
    claimed = second;
    const secondReceipt = run(second);
    assert.equal(secondReceipt.outcome, "done");
    assert.ok(secondReceipt.later?.some((timer) => timer.key.startsWith("issue-pending:")));
    let context = JSON.parse(readFileSync(developmentContext, "utf8"));
    assert.ok(
      context.answers.some(
        (answer: { card: number; text: string }) =>
          answer.card === confirmation.id && answer.text === "agreement exact answer",
      ),
    );
    hub.finish(second.run, second.token, secondReceipt, now + 1);
    claimed = undefined;
    const question = (await owner.state()).cards.find(
      (card: { title: string; state: string }) => card.title === "开发问题" && card.state === "open",
    );
    assert.ok(question);
    await owner.answer(question.id, { choice: 1, text: "development exact answer" });
    await source.event(event("mixed-fresh-development"));
    const third = hub.claimNext("receiver", "mixed-third", now + 2);
    assert.ok(third);
    claimed = third;
    const thirdReceipt = run(third);
    assert.equal(thirdReceipt.outcome, "done");
    assert.ok(thirdReceipt.later?.some((timer) => timer.key.startsWith("issue-pending:")));
    context = JSON.parse(readFileSync(developmentContext, "utf8"));
    assert.ok(
      context.answers.some(
        (answer: { card: number; choice: number; text: string }) =>
          answer.card === question.id && answer.choice === 1 && answer.text === "development exact answer",
      ),
    );
    hub.finish(third.run, third.token, thirdReceipt, now + 2);
    claimed = undefined;
    writeFileSync(alignmentOutput, "完成");
    const digest = createHash("sha256").update(next.id).digest("hex");
    const processed: string[] = [];
    for (let index = 0; index < 2; index++) {
      const at = now + 5000 + index * 5000;
      hub.tick(at);
      const pending = hub.claimNext("receiver", `mixed-pending-${index}`, at);
      assert.ok(pending);
      claimed = pending;
      const pendingReceipt = run(pending);
      assert.equal(pendingReceipt.outcome, "done");
      hub.finish(pending.run, pending.token, pendingReceipt, at);
      claimed = undefined;
      const materials = JSON.parse(
        readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
      );
      processed.push(materials.events.find((entry: { type: string }) => entry.type === "issue.ready").id);
    }
    assert.deepEqual(processed.sort(), ["mixed-fresh-agreement", "mixed-fresh-development"]);
  } finally {
    if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

test("mixed pending timer replay uses each input identity across runs", async () => {
  const next = { ...item, id: "ABC-196", rootId: "ABC-196" };
  const contextPath = join(home, "individual-pending-context.json");
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const run = (job: { run: number; context: unknown }) => {
    writeFileSync(contextPath, JSON.stringify(job.context));
    const child = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
    });
    assert.equal(child.status, 0, child.stderr);
    const result = resultFrom(readMessage(child.stdout), {});
    assert.equal(result.problem, undefined, child.stderr);
    return result.result;
  };
  const now = Date.now() + 60_000;
  let claimed: { run: number; token: string } | undefined;
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(alignmentOutput, "完成");
    for (const id of ["individual-one", "individual-two", "individual-three"])
      await source.event({
        id,
        type: "issue.ready",
        subject: next.id,
        summary: id,
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
    const seed = hub.claimNext("receiver", "individual-seed", now);
    assert.ok(seed);
    claimed = seed;
    const seedResult = run(seed);
    assert.equal(seedResult.later?.length, 2);
    hub.heartbeat("receiver", [], now + 302_000);
    hub.sweep(now + 302_000);
    claimed = undefined;
    await source.event({
      id: "individual-republish",
      type: "issue.ready",
      subject: next.id,
      summary: "republish",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    const republisher = hub.claimNext("receiver", "individual-republisher", now + 303_000);
    assert.ok(republisher);
    claimed = republisher;
    hub.finish(republisher.run, republisher.token, { outcome: "done", later: seedResult.later }, now + 303_000);
    claimed = undefined;
    hub.tick(now + 304_000);
    const mixed = hub.claimNext("receiver", "individual-mixed", now + 304_000);
    assert.ok(mixed);
    claimed = mixed;
    assert.equal(mixed.context.timers.length, 2);
    const mixedResult = run(mixed);
    hub.finish(mixed.run, mixed.token, mixedResult, now + 304_000);
    claimed = undefined;
    const digest = createHash("sha256").update(next.id).digest("hex");
    const materialPath = join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`);
    const processed = JSON.parse(readFileSync(materialPath, "utf8")).events.find(
      (entry: { type: string }) => entry.type === "issue.ready",
    ).id;
    hub.finish(seed.run, seed.token, seedResult, now + 304_001);
    hub.tick(now + 305_000);
    const replay = hub.claimNext("receiver", "individual-replay", now + 305_000);
    assert.ok(replay);
    claimed = replay;
    const replayResult = run(replay);
    const replayed = JSON.parse(readFileSync(materialPath, "utf8")).events.find(
      (entry: { type: string }) => entry.type === "issue.ready",
    ).id;
    assert.notEqual(replayed, processed, "deferred sibling must be processed");
    hub.finish(replay.run, replay.token, replayResult, now + 305_000);
    claimed = undefined;
    hub.tick(now + 306_000);
    const last = hub.claimNext("receiver", "individual-last", now + 306_000);
    if (last) {
      claimed = last;
      const lastResult = run(last);
      const lastId = JSON.parse(readFileSync(materialPath, "utf8")).events.find(
        (entry: { type: string }) => entry.type === "issue.ready",
      ).id;
      assert.notEqual(lastId, processed, "already accepted input ran again");
      hub.finish(last.run, last.token, lastResult, now + 306_000);
      claimed = undefined;
    }
  } finally {
    if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

for (const freshDispatch of [false, true])
  test(`a timer retry keeps its receipt when a second timer${freshDispatch ? " and a dispatch" : ""} join the same run`, async () => {
    const suffix = freshDispatch ? "-fresh" : "";
    const next = { ...item, id: `ABC-198${suffix}`, rootId: `ABC-198${suffix}` };
    const contextPath = join(home, "merged-timer-retry-context.json");
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const run = (job: { run: number; context: unknown }) => {
      writeFileSync(contextPath, JSON.stringify(job.context));
      const child = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
      });
      assert.equal(child.status, 0, child.stderr);
      const result = resultFrom(readMessage(child.stdout), {});
      assert.equal(result.problem, undefined, child.stderr);
      return result.result;
    };
    const launches = () =>
      readFileSync(launchLog, "utf8")
        .split("\n")
        .filter((line) => line === "alignment").length;
    const materialsPath = join(
      repo,
      ".git",
      "issue-tracker-workspaces",
      `${createHash("sha256").update(next.id).digest("hex")}.materials.json`,
    );
    const processed = () =>
      JSON.parse(readFileSync(materialsPath, "utf8")).events.find(
        (event: { type: string }) => event.type === "issue.ready",
      ).id;
    const now = Date.now() + 60_000;
    let claimed: { run: number; token: string } | undefined;
    try {
      writeFileSync(itemPath, JSON.stringify(next));
      writeFileSync(alignmentOutput, "完成");
      for (const id of ["retry-timer-seed", "retry-timer-one", "retry-timer-two"])
        await source.event({
          id: `${id}${suffix}`,
          type: "issue.ready",
          subject: next.id,
          summary: id,
          detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
        });
      const seed = hub.claimNext("receiver", `retry-timer-seed${suffix}`, now);
      assert.ok(seed);
      claimed = seed;
      const seeded = run(seed);
      assert.equal(seeded.later?.length, 2);
      const [one, two] = seeded.later;
      assert.ok(one && two && "at" in one && "at" in two);
      one.at = new Date(now + 1_000).toISOString();
      two.at = new Date(now + 2_000).toISOString();
      hub.finish(seed.run, seed.token, seeded, now);
      claimed = undefined;
      hub.tick(now + 1_000);
      const first = hub.claimNext("receiver", `retry-timer-first${suffix}`, now + 1_000);
      assert.ok(first);
      claimed = first;
      assert.deepEqual(
        first.context.timers.map((timer) => timer.key),
        [one.key],
      );
      const firstReceipt = run(first);
      assert.equal(firstReceipt.outcome, "done");
      assert.equal(launches(), 2);
      assert.equal(processed(), `retry-timer-one${suffix}`);
      hub.tick(now + 2_000);
      if (freshDispatch)
        await source.event({
          id: "retry-timer-fresh",
          type: "issue.ready",
          subject: next.id,
          summary: "fresh",
          detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
        });
      hub.finish(first.run, first.token, { outcome: "failed", error: "submission failed" }, now + 2_000);
      claimed = undefined;
      const retry = hub.claimNext("receiver", `retry-timer-retry${suffix}`, now + 303_000);
      assert.ok(retry);
      claimed = retry;
      assert.equal(retry.run, first.run);
      assert.deepEqual(new Set(retry.context.timers.map((timer) => timer.key)), new Set([one.key, two.key]));
      const replay = run(retry);
      assert.equal(replay.outcome, "done");
      assert.equal(launches(), 2, "replaying the saved receipt must not launch alignment again");
      hub.finish(retry.run, retry.token, replay, now + 303_000);
      claimed = undefined;
      hub.tick(now + 304_000);
      const later = hub.claimNext("receiver", `retry-timer-later${suffix}`, now + 304_000);
      assert.ok(later);
      claimed = later;
      const laterReceipt = run(later);
      assert.equal(laterReceipt.outcome, "done");
      assert.equal(launches(), 3, "the second timer must run once afterwards");
      const laterId = processed();
      hub.finish(later.run, later.token, laterReceipt, now + 304_000);
      claimed = undefined;
      if (freshDispatch) {
        hub.tick(now + 305_000);
        const last = hub.claimNext("receiver", "retry-timer-fresh-later", now + 305_000);
        assert.ok(last);
        claimed = last;
        const lastReceipt = run(last);
        assert.equal(lastReceipt.outcome, "done");
        assert.equal(launches(), 4, "the fresh dispatch must also run once afterwards");
        assert.deepEqual(new Set([laterId, processed()]), new Set([`retry-timer-two${suffix}`, "retry-timer-fresh"]));
        hub.finish(last.run, last.token, lastReceipt, now + 305_000);
        claimed = undefined;
      } else {
        assert.equal(laterId, `retry-timer-two${suffix}`);
      }
      hub.tick(now + 306_000);
      assert.equal(hub.claimNext("receiver", `retry-timer-drained${suffix}`, now + 306_000), null);
    } finally {
      if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
      writeFileSync(itemPath, JSON.stringify(item));
      for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
    }
  });

test("unrelated decided card with the same title cannot suppress a pending question", async () => {
  const next = { ...item, id: "ABC-197", rootId: "ABC-197" };
  const contextPath = join(home, "same-title-pending-context.json");
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const run = (job: { run: number; context: unknown }) => {
    writeFileSync(contextPath, JSON.stringify(job.context));
    const child = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
    });
    assert.equal(child.status, 0, child.stderr);
    const result = resultFrom(readMessage(child.stdout), {});
    assert.equal(result.problem, undefined, child.stderr);
    return result.result;
  };
  const now = Date.now() + 60_000;
  let claimed: { run: number; token: string } | undefined;
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    for (const id of ["same-title-one", "same-title-two"])
      await source.event({
        id,
        type: "issue.ready",
        subject: next.id,
        summary: id,
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
    const seed = hub.claimNext("receiver", "same-title-seed", now);
    assert.ok(seed);
    claimed = seed;
    const seedResult = run(seed);
    assert.equal(seedResult.ask?.[0]?.title, "请确认");
    assert.equal(seedResult.later?.length, 1);
    seedResult.later[0].at = new Date(now + 4000).toISOString();
    hub.finish(seed.run, seed.token, seedResult, now);
    claimed = undefined;
    const card = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "请确认");
    assert.ok(card);
    await owner.answer(card.id, { choice: 1 });
    const answer = hub.claimNext("receiver", "same-title-answer", now + 1000);
    assert.ok(answer);
    claimed = answer;
    hub.finish(answer.run, answer.token, { outcome: "done" }, now + 1000);
    claimed = undefined;
    hub.tick(now + 5000);
    const pending = hub.claimNext("receiver", "same-title-pending", now + 5000);
    assert.ok(pending);
    claimed = pending;
    assert.ok(pending.context.decided.some((entry) => entry.card === card.id));
    const first = run(pending);
    assert.equal(first.ask?.[0]?.title, "请确认");
    const replayResult = run(pending);
    assert.deepEqual(replayResult.ask, first.ask, "same-run replay keeps question identity stable");
    hub.finish(pending.run, pending.token, first, now + 5000);
    claimed = undefined;
    const secondCard = (await owner.state()).cards.find(
      (entry: { id: number; title: string }) => entry.id !== card.id && entry.title === "请确认",
    );
    assert.ok(secondCard, "distinct same-title question must open");
    await owner.answer(secondCard.id, { choice: 1 });
    const replay = hub.claimNext("receiver", "same-title-replay", now + 6000);
    assert.ok(replay);
    claimed = replay;
    hub.finish(replay.run, replay.token, { outcome: "done", ask: replayResult.ask }, now + 6000);
    claimed = undefined;
    assert.equal(
      (await owner.state()).cards.filter((entry: { title: string }) => entry.title === "请确认").length,
      0,
      "cached answered question must not reopen",
    );
  } finally {
    if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

test("opt-in A starts in the trusted analysis directory without fetching or a worktree", async (t) => {
  const originalConfig = readFileSync(configPath, "utf8");
  const id = "ABC-OPT-IN";
  const analysisCwd = join(home, "analysis-only");
  mkdirSync(analysisCwd);
  const fetchLog = join(home, "unexpected-fetch");
  const gitWrapper = join(recoveryBin, "git");
  const originalGitWrapper = readFileSync(gitWrapper, "utf8");
  writeFileSync(
    gitWrapper,
    `#!/bin/sh\nif [ "$1" = fetch ]; then touch '${fetchLog}'; exit 42; fi\nexec '${realGit}' "$@"\n`,
    { mode: 0o700 },
  );
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(originalConfig), analysisCwd }));
  writeFileSync(itemPath, JSON.stringify({ ...item, id, rootId: id }));
  rmSync(piLog, { force: true });
  rmSync(launchLog, { force: true });
  rmSync(itemLaunchLog, { force: true });
  t.after(() => {
    writeFileSync(gitWrapper, originalGitWrapper, { mode: 0o700 });
    writeFileSync(configPath, originalConfig);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [piLog, launchLog, itemLaunchLog, cmuxState]) rmSync(path, { force: true });
  });
  await source.event({
    id: "opt-in-analysis",
    type: "issue.ready",
    subject: id,
    summary: "ready",
    detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
  });
  await drain();
  const launches = readFileSync(itemLaunchLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(launches, [{ phase: "alignment", cwd: realpathSync(analysisCwd) }]);
  assert.equal(existsSync(fetchLog), false);
  assert.doesNotMatch(git("worktree", "list", "--porcelain"), /ABC-OPT-IN/);
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  const saved = JSON.parse(
    readFileSync(join(stateDir, `${createHash("sha256").update(id).digest("hex")}.alignment.json`), "utf8"),
  );
  const open = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/open-session.ts");
  const args = [open, configPath, "/fake/adapter", stateDir, id, saved.entry.session, join(stateDir, "sessions")];
  const recovery = spawnSync(process.execPath, args, { cwd: analysisCwd, encoding: "utf8", env: process.env });
  assert.equal(recovery.status, 0, recovery.stderr);
  const development = spawnSync(
    process.execPath,
    [...args, "development", "0".repeat(64), "0".repeat(64), "window", "workspace"],
    { cwd: analysisCwd, encoding: "utf8", env: process.env },
  );
  assert.notEqual(development.status, 0);
  assert.match(development.stderr, /Development is unavailable/);
  assert.equal(existsSync(fetchLog), false);
});

test("analysis preflight rejects an analysis directory in another Git checkout", async (t) => {
  const originalConfig = readFileSync(configPath, "utf8");
  const id = "ABC-ANALYSIS-CHECKOUT";
  const unsafe = join(home, "analysis-checkout");
  execFileSync("git", ["init", "-q", unsafe]);
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(originalConfig), analysisCwd: unsafe }));
  writeFileSync(itemPath, JSON.stringify({ ...item, id, rootId: id }));
  rmSync(itemLaunchLog, { force: true });
  t.after(() => {
    writeFileSync(configPath, originalConfig);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [piLog, launchLog, itemLaunchLog, cmuxState]) rmSync(path, { force: true });
  });
  await source.event({
    id: "unsafe-analysis-cwd",
    type: "issue.ready",
    subject: id,
    summary: "ready",
    detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
  });
  await drain(async () =>
    (await owner.state()).cards.some((card: { title: string }) => card.title === "请核对工作项和访问权限"),
  );
  assert.equal(existsSync(itemLaunchLog), false);
});

test("assignment mode asks the owner to clarify an absent role and continues the original A", async (t) => {
  const originalConfig = readFileSync(configPath, "utf8");
  const id = "ABC-ROLE";
  const analysisCwd = join(home, "analysis-role");
  mkdirSync(analysisCwd);
  writeFileSync(
    configPath,
    JSON.stringify({ ...JSON.parse(originalConfig), analysisCwd, workAssignmentPolicy: "avatar-market-frontend" }),
  );
  writeFileSync(itemPath, JSON.stringify({ ...item, id, rootId: id, title: "前端：核对后端接口" }));
  for (const path of [piLog, launchLog, itemLaunchLog, cmuxState]) rmSync(path, { force: true });
  t.after(() => {
    writeFileSync(configPath, originalConfig);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [piLog, launchLog, itemLaunchLog, cmuxState]) rmSync(path, { force: true });
  });
  await source.event({
    id: "assigned-role-missing",
    type: "issue.ready",
    subject: id,
    summary: "ready",
    detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
  });
  await drain();
  const card = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "请确认工作项分工");
  assert.ok(card);
  assert.match(card.text, /前端：核对后端接口/);
  assert.deepEqual(card.options, ["我负责前端", "我负责后端或后台"]);
  const unlock = lockWorkspace(join(repo, ".git", "issue-tracker-workspaces"), `alignment:${id}`);
  const observed: { recovery?: { id: number; text: string } } = {};
  try {
    await owner.answer(card.id, { choice: 0 });
    await drain(async () => {
      observed.recovery = (await owner.state()).cards.find(
        (entry: { title: string }) => entry.title === availabilityTitle,
      );
      return Boolean(observed.recovery);
    });
    assert.ok(observed.recovery);
    assert.match(observed.recovery.text, /Pi 会话还开着/);
  } finally {
    unlock();
  }
  await owner.answer(observed.recovery.id, { choice: 0 });
  await drain();
  const state = await owner.state();
  assert.ok(state.cards.some((entry: { title: string }) => entry.title === "请确认"));
  assert.equal(
    state.cards.some((entry: { title: string }) => entry.title === "请确认工作项分工"),
    false,
  );
  const phases = readFileSync(itemLaunchLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).phase);
  assert.deepEqual(phases, ["alignment", "alignment"]);
  assert.doesNotMatch(git("worktree", "list", "--porcelain"), /ABC-ROLE/);
});

// A newly installed logic skill must not trap the old confirmation in an endless recovery loop.
test("assignment requests fresh confirmation when the logic skill was added after alignment", async (t) => {
  const original = readFileSync(configPath, "utf8");
  const id = "ABC-SKILL-CHANGE";
  const analysisCwd = join(home, "analysis-skill-change");
  mkdirSync(analysisCwd);
  const config = {
    ...JSON.parse(original),
    analysisCwd,
    workAssignmentPolicy: "avatar-market-frontend",
    businessProjects: { hasaki: { repo } },
  };
  t.after(() => {
    writeFileSync(configPath, original);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [
      alignmentOutput,
      developmentOutput,
      developmentEdit,
      cmuxState,
      piLog,
      launchLog,
      itemLaunchLog,
    ])
      rmSync(path, { force: true });
  });
  writeFileSync(configPath, JSON.stringify({ ...config, developmentSkill: undefined }));
  writeFileSync(
    itemPath,
    JSON.stringify({ ...item, id, rootId: id, title: "前端：头像购买", description: "负责人分工：前端" }),
  );
  const ask = {
    key: "issue-confirm",
    title: "确认头像预览",
    text: "范围：头像预览\n验收项：显示头像\n待验项：无",
    options: ["确认整份约定", "继续讨论"],
    work: [{ project: "hasaki", scope: "头像预览", acceptance: "显示头像", dependencies: [] }],
  };
  writeFileSync(alignmentOutput, `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [ask] })}\n\`\`\``);
  await source.event({
    id,
    type: "issue.ready",
    subject: id,
    summary: "ready",
    detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
  });
  await drain();
  const current = async () =>
    (await owner.state()).cards.find(
      (entry: { title: string; state: string }) => entry.title === ask.title && entry.state === "open",
    );
  const proposal = await current();
  assert.ok(proposal);
  writeFileSync(configPath, JSON.stringify(config));
  await owner.answer(proposal.id, { choice: 1 });
  await drain();
  const confirmation = await current();
  assert.ok(confirmation);
  writeFileSync(configPath, JSON.stringify({ ...config, workspaceSetup: join(home, "missing-setup") }));
  await owner.answer(confirmation.id, { choice: 0 });
  await drain();
  const retry = (await owner.state()).cards.find(
    (entry: { title: string; state: string }) => entry.title === "请核对工作项和访问权限" && entry.state === "open",
  );
  assert.ok(retry);
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(alignmentOutput, "沿用已确认的约定。\n\n```agent-autoloop\n{}\n```");
  await owner.answer(retry.id, { choice: 0 });
  await drain();
  assert.doesNotMatch(git("worktree", "list", "--porcelain"), /ABC-SKILL-CHANGE/);
  const updated = await current();
  assert.ok(updated);
  assert.notEqual(updated.id, confirmation.id);
  assert.deepEqual(updated.options, ["确认逻辑开发", "继续讨论"]);
  assert.equal(updated.text, confirmation.text);
  writeFileSync(developmentEdit, "single project delivery");
  writeFileSync(developmentOutput, "已完成开发");
  await owner.answer(updated.id, { choice: 0 });
  await drain();
  assert.match(git("worktree", "list", "--porcelain"), /ABC-SKILL-CHANGE/);
  assert.match(readFileSync(itemLaunchLog, "utf8"), /"phase":"development"/);
  const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
  const installed = readdirSync(join(stateDirectory, "commit-intents"))
    .map((name) => JSON.parse(readFileSync(join(stateDirectory, "commit-intents", name), "utf8")))
    .find((intent) => intent.itemId === id && intent.installed === intent.commit);
  assert.ok(installed);
  assert.equal(installed.project, undefined);
  const remote = join(home, "remote.git");
  const pushed = executeWorkItemOperation(
    { itemId: id, commit: installed.commit, kind: "push" },
    { stateDirectory, gitCommonDirectory: join(repo, ".git"), project: "hasaki", remote },
  );
  assert.equal(pushed.status, "pushed");
  assert.equal(
    execFileSync("git", ["--git-dir", remote, "rev-parse", installed.ref], { encoding: "utf8" }).trim(),
    installed.commit,
  );
});

test("development cards distinguish no changes, missing configuration and failed checks without leaking output", async (t) => {
  const config = readFileSync(configPath, "utf8");
  const id = "ABC-EMPTY";
  const title = "确认空开发用例";
  t.after(() => {
    writeFileSync(configPath, config);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [
      alignmentOutput,
      developmentOutput,
      developmentEdit,
      cmuxState,
      piLog,
      launchLog,
      itemLaunchLog,
    ])
      rmSync(path, { force: true });
  });
  writeFileSync(itemPath, JSON.stringify({ ...item, id, rootId: id }));
  const ask = [
    {
      key: "issue-confirm",
      title,
      text: "范围：头像\n验收项：显示头像\n待验项：无",
      options: ["确认整份约定", "继续讨论"],
    },
  ];
  writeFileSync(alignmentOutput, `已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask })}\n\`\`\``);
  writeFileSync(developmentOutput, "已完成开发 private-agent-output");
  await source.event({
    id,
    type: "issue.ready",
    subject: id,
    summary: "ready",
    detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
  });
  await drain();
  const card = (await owner.state()).cards.find((entry: { title: string }) => entry.title === title);
  const worktree = join(home, `hasaki-worktree-${id}-avatar`);
  const head = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" });
  const before = head();
  await approveAgreement(card);
  const nextCard = async (after: number) => {
    await drain();
    const next = (await owner.state()).cards.find(
      (entry: { id: number; state: string }) => entry.id > after && entry.state === "open",
    );
    assert.ok(next);
    assert.deepEqual(next.options, ["继续核对", "稍后处理"]);
    assert.doesNotMatch(JSON.stringify(next), /private-|fake-check|fake-launcher/);
    assert.equal(head(), before);
    return next;
  };
  const empty = await nextCard(card.id);
  assert.match(empty.title, /没有可提交的改动/);
  assert.match(empty.text, /开发会话.*继续核对/);
  assert.doesNotMatch(readFileSync(launchLog, "utf8"), /^check$/m);
  assert.doesNotMatch(readFileSync(join(home, "development-args.json"), "utf8"), /独立任务目录/);
  writeFileSync(developmentEdit, "private-edit");
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(config), developmentCheck: undefined }));
  await owner.answer(empty.id, { choice: 0 });
  const missing = await nextCard(empty.id);
  assert.match(missing.text, /未配置.*developmentCheck.*继续核对/);
  const developmentCheck = [
    process.execPath,
    "-e",
    "console.log('private-out'); console.error('private-err'); process.exit(3)",
  ];
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(config), developmentCheck }));
  await owner.answer(missing.id, { choice: 0 });
  const failed = await nextCard(missing.id);
  assert.match(failed.text, /检查失败.*修复.*继续核对/);
  assert.match(failed.text, /退出码 3/);
  assert.match(readFileSync(launchLog, "utf8"), /^check$/m);
  assert.equal(readFileSync(join(worktree, "file"), "utf8"), "private-edit");
  const unverified = [
    process.execPath,
    "-e",
    "console.log(JSON.stringify({coreVerified:false, detail:'private-reason'}))",
  ];
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(config), developmentCheck: unverified }));
  await owner.answer(failed.id, { choice: 0 });
  const pending = await nextCard(failed.id);
  assert.match(pending.text, /未确认核心验收项通过.*继续核对/);
  await owner.resolve(pending.id, "测试结束");
});

test("assignment card separates ready work and launches only the confirmed project after confirmation", async (t) => {
  const originalConfig = readFileSync(configPath, "utf8");
  const id = "ABC-PARTIAL";
  const analysisCwd = join(home, "analysis-partial");
  const otherRepo = join(home, "other-frontend");
  execFileSync("git", ["clone", join(home, "remote.git"), otherRepo]);
  mkdirSync(analysisCwd);
  writeFileSync(
    configPath,
    JSON.stringify({
      ...JSON.parse(originalConfig),
      analysisCwd,
      workAssignmentPolicy: "avatar-market-frontend",
      businessProjects: { "other-frontend": { repo: otherRepo } },
    }),
  );
  writeFileSync(
    itemPath,
    JSON.stringify({ ...item, id, rootId: id, title: "前端：头像购买", description: "负责人分工：前端" }),
  );
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
      ask: [
        {
          key: "issue-confirm",
          title: "确认需求",
          text: "范围：头像购买\n验收项：显示头像\n待验项：真机验证",
          options: ["确认整份约定", "继续讨论"],
          work: [
            { project: "other-frontend", scope: "头像预览", acceptance: "预览显示头像", dependencies: [] },
            {
              project: "other-frontend",
              scope: "购买联调",
              acceptance: "购买成功",
              dependencies: [
                {
                  project: "backend",
                  missing: "购买接口",
                  reason: "没有接口无法购买",
                  condition: "接口可用",
                  ready: false,
                },
              ],
            },
          ],
        },
      ],
    })}\n\`\`\``,
  );
  t.after(() => {
    writeFileSync(configPath, originalConfig);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog, itemLaunchLog]) rmSync(path, { force: true });
  });
  await source.event({
    id: "assigned-partial",
    type: "issue.ready",
    subject: id,
    summary: "ready",
    detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
  });
  await drain();
  const card = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "确认需求");
  assert.ok(card);
  assert.match(card.text, /头像预览/);
  assert.match(card.text, /预览显示头像/);
  assert.doesNotMatch(card.text, /范围：头像购买|验收项：显示头像/);
  assert.match(card.text, /购买联调/);
  assert.match(card.text, /购买接口/);
  assert.match(card.text, /真机验证/);
  assert.match(card.text, /没有接口无法购买/);
  assert.match(card.text, /接口可用/);
  await owner.answer(card.id, { choice: 1 });
  await drain();
  const confirmation = (await owner.state()).cards.find(
    (entry: { title: string; id: number }) => entry.title === "确认需求" && entry.id !== card.id,
  );
  assert.ok(confirmation);
  assert.match(confirmation.text, /前端分工依据/);
  assert.match(confirmation.text, /可先做：other-frontend · 头像预览/);
  assert.match(confirmation.text, /联调及开工条件.*购买接口/);
  const otherWorktrees = () =>
    execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: otherRepo, encoding: "utf8" });
  assert.doesNotMatch(otherWorktrees(), /ABC-PARTIAL/);
  await owner.answer(confirmation.id, { choice: 0 });
  await drain();
  assert.doesNotMatch(git("worktree", "list", "--porcelain"), /ABC-PARTIAL/);
  assert.match(otherWorktrees(), /other-frontend-worktree-ABC-PARTIAL-work/);
  const developmentArgs: string[] = JSON.parse(readFileSync(join(home, "development-args.json"), "utf8"));
  assert.equal(developmentArgs[developmentArgs.indexOf("--tools") + 1], "read,write,bash");
  const prompt = developmentArgs[developmentArgs.indexOf("-p") + 1];
  assert.match(prompt, /独立任务目录.*git status.*git diff.*git log/);
  assert.match(prompt, /直接修改源码.*检查/);
  assert.match(prompt, /不要.*工单.*工作树.*提交.*接单程序.*启动器/);
  assert.match(prompt, /具体.*ask.*结束本轮/);
  assert.match(prompt, /回执.*检查.*结果.*待验/);
  assert.doesNotMatch(prompt, /购买接口|头像预览/);
  const developmentAgreement = JSON.parse(readFileSync(join(home, "agreement.json"), "utf8"));
  assert.match(developmentAgreement.text, /范围：可先做：other-frontend · 头像预览/);
  assert.match(developmentAgreement.text, /验收项：预览显示头像/);
  assert.match(developmentAgreement.text, /真机验证/);
  assert.doesNotMatch(developmentAgreement.text, /范围：头像购买|验收项：显示头像/);
  assert.equal(developmentAgreement.workPlan.ready[0].acceptance, "预览显示头像");
  assert.equal(developmentAgreement.workPlan.waiting[0].scope, "购买联调");
  assert.match(
    readFileSync(itemLaunchLog, "utf8"),
    /"phase":"development","cwd":"[^"]*other-frontend-worktree-ABC-PARTIAL-work"/,
  );
  const question = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "开发问题");
  assert.ok(question);
  await owner.answer(question.id, { choice: 0 });
  await drain(
    () =>
      readFileSync(itemLaunchLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.phase === "development").length === 2,
  );
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  const digest = createHash("sha256").update(id).digest("hex");
  const saved = JSON.parse(readFileSync(join(stateDir, `${digest}.development-current.json`), "utf8"));
  assert.deepEqual(saved.entry, JSON.parse(readFileSync(join(stateDir, `${digest}.development.json`), "utf8")));
  const bPath = join(home, "other-frontend-worktree-ABC-PARTIAL-work");
  const open = fileURLToPath(new URL("../examples/recipes/issue-tracker/open-session.ts", import.meta.url));
  const reopened = spawnSync(
    process.execPath,
    [
      open,
      configPath,
      "/fake/adapter",
      stateDir,
      id,
      saved.entry.session,
      join(stateDir, "sessions"),
      "development",
      saved.route.hash,
      saved.token,
      saved.entry.window,
      saved.entry.workspace,
    ],
    { cwd: bPath, encoding: "utf8", env: process.env },
  );
  assert.equal(reopened.status, 0, reopened.stderr);
});

test("one confirmation starts a separate development round for each ready project", (t) =>
  multiProjectFlow(t, "start"));
test("loss of eligibility stops a timer-driven project and fences the queued sibling", (t) =>
  multiProjectFlow(t, "stop"));
test("retrying a project commit preserves a coalesced sibling from the same confirmation card", (t) =>
  multiProjectFlow(t, "retry"));

async function multiProjectFlow(t: TestContext, scenario: "start" | "stop" | "retry") {
  const originalConfig = readFileSync(configPath, "utf8");
  const stopBeforeLaunch = scenario === "stop";
  const id = scenario === "start" ? "ABC-MULTI" : `ABC-MULTI-${scenario.toUpperCase()}`;
  const originalPi = readFileSync(pi, "utf8");
  const outsideChild = { ...item, id: `${id}-child`, rootId: id, parentId: id, type: "TASK", ownerId: null };
  const assignedItem = {
    ...item,
    id,
    rootId: id,
    title: "前端：头像购买",
    description: scenario === "start" ? "requirements\n\n#  Preview" : "负责人分工：前端\n\n#  Preview",
    ...(scenario === "start" ? { children: [outsideChild] } : {}),
  };
  const updateOutside = (description: string, childDescription: string) => {
    writeFileSync(
      itemPath,
      JSON.stringify({ ...assignedItem, description, children: [{ ...outsideChild, description: childDescription }] }),
    );
  };
  writeFileSync(
    pi,
    originalPi
      .replace(
        "if(!process.argv.includes('rpc'))",
        `if(process.argv.includes('读取随本轮输入提供的资料，核对约定和裁定。')) { const draft = JSON.parse(readFileSync(3, 'utf8')); if(!draft.draft.includes('只做预览和入口')) process.exit(8); console.log(draft.digest); process.exit(0); } if(!process.argv.includes('rpc'))`,
      )
      .replace(
        "input.tracker.item.description!=='负责人分工：前端'",
        "!['负责人分工：前端', 'requirements'].some(prefix => input.tracker.item.description.startsWith(prefix))",
      ),
  );
  const analysisCwd = join(home, `analysis-${id}`);
  const first = join(home, `multi-first-${id}`);
  const second = join(home, `multi-second-${id}`);
  for (const path of [first, second]) execFileSync("git", ["clone", join(home, "remote.git"), path]);
  mkdirSync(analysisCwd);
  writeFileSync(
    configPath,
    JSON.stringify({
      ...JSON.parse(originalConfig),
      analysisCwd,
      interactiveDevelopment: true,
      workAssignmentPolicy: "avatar-market-frontend",
      businessProjects: { first: { repo: first }, second: { repo: second } },
    }),
  );
  writeFileSync(itemPath, JSON.stringify(assignedItem));
  const conflictQuestion = {
    key: "issue-material-conflict:preview",
    title: "请裁定头像范围",
    text: "工单只要求预览，设计资料同时有编辑功能。请选择范围。",
    options: ["只做预览和入口", "继续讨论"],
  };
  const proposal = `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
    ask: [
      {
        key: "issue-confirm",
        title: "确认需求",
        text: `范围：头像购买${scenario === "start" ? `〔范围外子项：${outsideChild.id}〕` : ""}\n验收项：显示头像\n待验项：联调`,
        options: ["确认整份约定", "继续讨论"],
        work: [
          { project: "first", scope: "头像预览", acceptance: "预览显示", dependencies: [] },
          { project: "second", scope: "购买入口", acceptance: "入口显示", dependencies: [] },
          {
            project: "second",
            scope: "购买联调",
            acceptance: "购买成功",
            dependencies: [{ project: "backend", missing: "购买接口", reason: "没有接口", condition: "接口可用" }],
          },
        ],
      },
    ],
  })}\n\`\`\``;
  writeFileSync(
    alignmentOutput,
    scenario === "start"
      ? `资料有分歧\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [conflictQuestion] })}\n\`\`\``
      : proposal,
  );
  const multiProjectLog = join(home, "multi-project.log");
  const deferred = `${cmuxState}.cancel-fixture`;
  for (const path of [cmuxState, piLog, launchLog, itemLaunchLog, multiProjectLog]) rmSync(path, { force: true });
  writeFileSync(`${cmuxState}.multi-development`, "");
  t.after(() => {
    writeFileSync(pi, originalPi);
    writeFileSync(configPath, originalConfig);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [
      alignmentOutput,
      cmuxState,
      piLog,
      launchLog,
      itemLaunchLog,
      `${cmuxState}.multi-development`,
      multiProjectLog,
      `${deferred}.defer`,
      `${deferred}.command`,
      developmentOutput,
      developmentEdit,
      join(home, "lose-progress"),
    ])
      rmSync(path, { force: true });
  });
  const worktrees = (cwd: string) =>
    execFileSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" });
  await source.event({
    id: `assigned-${id}`,
    type: "issue.ready",
    subject: id,
    summary: "ready",
    detail: JSON.stringify({ id, excluded: [], unassigned: scenario === "start" ? [outsideChild.id] : [] }),
  });
  await drain();
  if (scenario === "start") {
    const role = (await owner.state()).cards.find(
      (entry: { title: string; state: string }) => entry.title === "请确认工作项分工" && entry.state === "open",
    );
    assert.ok(role);
    await owner.answer(role.id, { choice: 0 });
    await drain();
    const conflict = (await owner.state()).cards.find(
      (entry: { title: string; state: string }) => entry.title === conflictQuestion.title && entry.state === "open",
    );
    assert.ok(conflict);
    writeFileSync(alignmentOutput, proposal);
    await owner.answer(conflict.id, { choice: 0 });
    await drain();
  }
  const card = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "确认需求");
  assert.ok(card);
  assert.match(card.text, /头像预览/);
  assert.match(card.text, /购买入口/);
  assert.match(card.text, /购买联调/);
  assert.doesNotMatch(worktrees(first), /-worktree-ABC-MULTI/);
  assert.doesNotMatch(worktrees(second), /-worktree-ABC-MULTI/);
  await owner.answer(card.id, { choice: 1 });
  await drain();
  const confirmation = (await owner.state()).cards.find(
    (entry: { title: string; id: number }) => entry.title === "确认需求" && entry.id !== card.id,
  );
  assert.ok(confirmation);
  assert.doesNotMatch(worktrees(first), /-worktree-ABC-MULTI/);
  assert.doesNotMatch(worktrees(second), /-worktree-ABC-MULTI/);
  if (scenario === "start") updateOutside(assignedItem.description, "Unrelated edit before confirmation");
  if (stopBeforeLaunch) writeFileSync(`${deferred}.defer`, "");
  await owner.answer(confirmation.id, { choice: 0 });
  if (stopBeforeLaunch) {
    const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
    const deadline = Date.now() + 15_000;
    while (!existsSync(`${deferred}.command`) && Date.now() < deadline) {
      await worker.tick();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const command = readFileSync(`${deferred}.command`, "utf8");
    const [active] = worker.entries();
    assert.ok(active);
    const cancelled = { ...item, id, rootId: id, title: "前端：头像购买", status: "CANCELLED" };
    writeFileSync(itemPath, JSON.stringify(cancelled));
    const stopped = await stopActiveRuns({
      state: () => owner.state(),
      why: (run) => owner.why(run),
      detail: async (target) => {
        assert.equal(target, id);
        return cancelled;
      },
      cancel: (run, condition, attempt) => owner.cancel(run, condition, attempt),
      notify: () => {},
      stateDirectory,
      rule: "Receive",
      categoryId: item.categoryId,
      memberId: item.ownerId,
    });
    assert.deepEqual(stopped, { stopped: [id], paused: [] });
    await drain();
    const run = (await owner.state()).runs.find((entry: { id: number }) => entry.id === active.run);
    assert.equal(run?.state, "cancelled");
    assert.equal(spawnSync("/bin/sh", ["-c", command], { timeout: 2000 }).status, 0);
    await worker.tick();
    await drain();
    assert.equal(existsSync(multiProjectLog), false);
    assert.equal([first, second].filter((cwd) => worktrees(cwd).includes(`worktree-${id}-work`)).length, 1);
    return;
  }
  const confirmationRun = hub.claimNext("receiver", "retry-project-confirmation", Date.now() + 1_000);
  assert.ok(confirmationRun);
  const context = join(home, "retry-project-confirmation.json");
  const invoke = (job: { context: unknown; run: number }) => {
    writeFileSync(context, JSON.stringify(job.context));
    const result = spawnSync(
      process.execPath,
      [join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context, AGENT_AUTOLOOP_RUN: String(job.run) },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  try {
    const firstReceipt = invoke(confirmationRun);
    const replay = invoke(confirmationRun);
    assert.equal(replay, firstReceipt, "confirmation replay must return both saved project timers");
    const { result } = resultFrom(readMessage(replay), {});
    assert.equal(result.later?.length, 2);
    hub.finish(confirmationRun.run, confirmationRun.token, result, Date.now());
    if (scenario === "start")
      updateOutside(assignedItem.description.replace("#  Preview", "# Preview"), "Unrelated edit before launch");
    if (scenario === "retry") {
      writeFileSync(developmentOutput, "完成开发");
      writeFileSync(developmentEdit, "verified edit");
      const now = Date.now() + 1_000;
      hub.tick(now);
      const work = hub.claimNext("receiver", "retry-coalesced-projects", now);
      assert.ok(work);
      assert.equal(work.context.timers.length, 2);
      const before = resultFrom(readMessage(invoke(work)), {});
      assert.equal(before.result.outcome, "done");
      assert.equal(before.result.later?.length, 1, JSON.stringify(before));
      const after = resultFrom(readMessage(invoke(work)), {});
      assert.deepEqual(
        after.result.later?.map(({ key }) => key),
        before.result.later?.map(({ key }) => key),
      );
      hub.finish(work.run, work.token, after.result, Date.now());
      await drain(() => [first, second].every((path) => worktrees(path).includes(`worktree-${id}-work`)));
      const resumed = readFileSync(multiProjectLog, "utf8").trim().split("\n");
      assert.equal(resumed.length, 2, "each project must run exactly once");
      return;
    }
  } finally {
    rmSync(context, { force: true });
  }
  try {
    await drain(() => {
      const launches = readFileSync(itemLaunchLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      return launches.filter((entry) => entry.phase === "development").length >= 2;
    });
  } catch (error) {
    const { cards } = await owner.state();
    const state = join(repo, ".git", "issue-tracker-workspaces");
    const receipts = readdirSync(join(state, "receipts")).map((name) =>
      readFileSync(join(state, "receipts", name), "utf8"),
    );
    throw new Error(JSON.stringify({ cards, receipts, launches: readFileSync(itemLaunchLog, "utf8") }), {
      cause: error,
    });
  }
  const launches = readFileSync(itemLaunchLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.phase === "development");
  assert.deepEqual(
    launches.map((entry) => entry.cwd).sort(),
    [first, second].map((path) => realpathSync(`${path}-worktree-ABC-MULTI-work`)).sort(),
  );
  assert.doesNotMatch(git("worktree", "list", "--porcelain"), /ABC-MULTI/);
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  const originalDigest = createHash("sha256").update(id).digest("hex");
  const alignment = JSON.parse(readFileSync(join(stateDir, `${originalDigest}.alignment.json`), "utf8"));
  const development = ["first", "second"].map((project) => {
    const digest = createHash("sha256")
      .update(JSON.stringify([id, project]))
      .digest("hex");
    return JSON.parse(readFileSync(join(stateDir, `${digest}.development-current.json`), "utf8"));
  });
  assert.equal(new Set(development.map(({ entry }) => entry.session)).size, 2);
  assert.equal(new Set(development.map(({ entry }) => entry.surface)).size, 2);
  assert.ok(development.every(({ entry }) => entry.workspace === alignment.entry.workspace));
  assert.ok(
    (await owner.state()).runs.some(
      (run: { events: { type: string }[] }) => run.events.filter(({ type }) => type === "timer.due").length === 2,
    ),
    "both project timers must be delivered in the same claim",
  );
  const material = (): {
    cwd: string;
    session: string;
    agreement: { workPlan: { ready: { scope: string }[]; waiting: { scope: string }[] } };
  }[] =>
    readFileSync(multiProjectLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const projects = new Map(material().map((launch) => [launch.cwd, launch.agreement.workPlan]));
  const firstPlan = projects.get(realpathSync(`${first}-worktree-ABC-MULTI-work`));
  const secondPlan = projects.get(realpathSync(`${second}-worktree-ABC-MULTI-work`));
  assert.deepEqual(
    firstPlan?.ready.map((work: { scope: string }) => work.scope),
    ["头像预览"],
  );
  assert.deepEqual(firstPlan?.waiting, []);
  assert.deepEqual(
    secondPlan?.ready.map((work: { scope: string }) => work.scope),
    ["购买入口"],
  );
  assert.deepEqual(
    secondPlan?.waiting.map((work: { scope: string }) => work.scope),
    ["购买联调"],
  );
  const questions = (await owner.state()).cards
    .filter((card: { title: string; id: number }) => card.id > confirmation.id && card.title === "开发问题")
    .sort((first: { id: number }, second: { id: number }) => first.id - second.id);
  assert.equal(questions.length, 2);
  const initial = material()[0];
  updateOutside(assignedItem.description.replace("#  Preview", "# Preview"), "Unrelated edit before resume");
  await owner.answer(questions[0].id, { choice: 0 });
  await drain(() => material().length >= 3);
  assert.deepEqual(material().at(-1), initial, "answering one B card must resume only that project's session");
  const [saved] = development;
  const command = [
    fileURLToPath(new URL("../examples/recipes/issue-tracker/open-session.ts", import.meta.url)),
    configPath,
    "/fake/adapter",
    stateDir,
    id,
    saved.entry.session,
    join(stateDir, "sessions"),
    "development",
    saved.route.hash,
    saved.token,
    saved.entry.window,
    saved.entry.workspace,
  ];
  assert.notEqual(spawnSync(process.execPath, command, { cwd: `${second}-worktree-ABC-MULTI-work` }).status, 0);
  const reopened = spawnSync(process.execPath, command, { cwd: `${first}-worktree-ABC-MULTI-work`, encoding: "utf8" });
  assert.equal(reopened.status, 0, reopened.stderr);
  assert.equal(material().at(-1)?.session, saved.entry.session);
  assert.deepEqual(material().at(-1)?.agreement.workPlan, firstPlan);

  // One project's lost writeback must not consume or block the sibling's delivery.
  writeFileSync(developmentOutput, "已完成开发");
  writeFileSync(developmentEdit, "verified edit");
  writeFileSync(join(home, "lose-progress"), "commit");
  const resumedQuestion = (await owner.state()).cards.find(
    (entry: { title: string; id: number; state: string }) =>
      entry.id > questions[1].id && entry.title === "开发问题" && entry.state === "open",
  );
  assert.ok(resumedQuestion);
  const firstPath = initial.cwd;
  const secondPath = launches.find(({ cwd }) => cwd !== firstPath)?.cwd;
  assert.ok(secondPath);
  const originalSecond = execFileSync("git", ["rev-parse", "HEAD"], { cwd: secondPath, encoding: "utf8" }).trim();
  await owner.answer(resumedQuestion.id, { choice: 0 });
  await drain();
  assert.notEqual(
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: firstPath, encoding: "utf8" }).trim(),
    originalSecond,
  );
  assert.ok(
    !JSON.parse(readFileSync(cmuxState, "utf8")).calls.some(
      (args: string[]) => args[0] === "rename-workspace" && args.at(-1)?.includes("已完成"),
    ),
    "item must remain open while the sibling has not finished",
  );
  assert.equal(
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: secondPath, encoding: "utf8" }).trim(),
    originalSecond,
  );
  const retry = (await owner.state()).cards.find(
    (entry: { title: string; id: number; state: string }) =>
      entry.id > resumedQuestion.id && entry.title === "请核对工作项和访问权限" && entry.state === "open",
  );
  assert.ok(retry, "lost ACK must offer recovery");
  const completedReopen = spawnSync(process.execPath, command, { cwd: firstPath, encoding: "utf8" });
  assert.notEqual(completedReopen.status, 0, "the installed project's session must remain blocked");
  const sibling = development.find(({ entry }) => entry.session !== initial.session);
  assert.ok(sibling);
  const siblingCommand = [
    command[0],
    configPath,
    "/fake/adapter",
    stateDir,
    id,
    sibling.entry.session,
    join(stateDir, "sessions"),
    "development",
    sibling.route.hash,
    sibling.token,
    sibling.entry.window,
    sibling.entry.workspace,
  ];
  const reopenedSibling = spawnSync(process.execPath, siblingCommand, { cwd: secondPath, encoding: "utf8" });
  assert.equal(reopenedSibling.status, 0, reopenedSibling.stderr);
  writeFileSync(join(home, "lose-progress"), "commit");
  await owner.answer(questions[1].id, { choice: 0 });
  await drain();
  assert.notEqual(
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: secondPath, encoding: "utf8" }).trim(),
    originalSecond,
    "sibling must still install its own commit",
  );
  const secondCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: secondPath, encoding: "utf8" }).trim();
  const secondRetry = (await owner.state()).cards.find(
    (entry: { title: string; id: number; state: string }) =>
      entry.id > retry.id && entry.title === retry.title && entry.state === "open",
  );
  assert.ok(secondRetry, "each project needs its own recovery card");
  await owner.answer(retry.id, { choice: 0 });
  await owner.answer(secondRetry.id, { choice: 0 });
  await drain(async () =>
    (await owner.state()).cards.every(
      (entry: { id: number; state: string }) =>
        ![retry.id, secondRetry.id].includes(entry.id) || entry.state === "done",
    ),
  );
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: secondPath, encoding: "utf8" }).trim(), secondCommit);
  assert.equal(
    material()
      .filter((entry) => entry.cwd === realpathSync(firstPath))
      .at(-1)?.session,
    initial.session,
  );
  assert.ok(
    JSON.parse(readFileSync(cmuxState, "utf8")).calls.some(
      (args: string[]) => args[0] === "rename-workspace" && args.at(-1)?.includes("已完成"),
    ),
  );
  const commits = readFileSync(progressLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.data.target.id === id && entry.data.activity.content.startsWith("本地提交："));
  assert.equal(commits.length, 4);
  assert.equal(new Set(commits.map((entry) => entry.metadata.idempotencyKey)).size, 2);
  if (scenario === "start") {
    const firstCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: firstPath, encoding: "utf8" }).trim();
    const firstSession = development.find(({ entry }) => entry.session === initial.session).entry.session;
    writeFileSync(
      join(home, `fixture_${firstSession}.jsonl`),
      `${JSON.stringify({ type: "session", id: firstSession, cwd: firstPath })}\n${JSON.stringify({ type: "message", message: { role: "assistant", content: [] } })}\n`,
    );
    rmSync(developmentEdit, { force: true });
    writeFileSync(developmentOutput, "项目讨论回复");
    const event = {
      id: "multi-feedback",
      type: "issue.feedback",
      subject: id,
      summary: "本人提交了交付反馈",
      detail: JSON.stringify({
        itemId: id,
        commit: firstCommit,
        kind: "discuss",
        text: "为什么换行",
        id: "multi-feedback",
      }),
    };
    await source.event(event);
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      if (
        (await owner.state()).runs.some((run: { summary?: string }) => run.summary?.includes("项目讨论回复")) &&
        worker.entries().length === 0
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok((await owner.state()).runs.some((run: { summary?: string }) => run.summary?.includes("项目讨论回复")));
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: firstPath, encoding: "utf8" }).trim(), firstCommit);
  }
  for (const original of commits.slice(0, 2)) {
    assert.deepEqual(
      commits.filter((entry) => entry.metadata.idempotencyKey === original.metadata.idempotencyKey),
      [original, original],
    );
  }
}

test("a blocked assignment needs the owner's current prerequisite decision", async (t) => {
  const originalConfig = readFileSync(configPath, "utf8");
  const id = "ABC-DEPENDS";
  const analysisCwd = join(home, "analysis-dependency");
  mkdirSync(analysisCwd);
  writeFileSync(
    configPath,
    JSON.stringify({
      ...JSON.parse(originalConfig),
      analysisCwd,
      workAssignmentPolicy: "avatar-market-frontend",
      businessProjects: { hasaki: { repo } },
    }),
  );
  const current = { ...item, id, rootId: id, title: "前端：头像购买", description: "负责人分工：前端" };
  writeFileSync(itemPath, JSON.stringify(current));
  const work = [
    {
      project: "hasaki",
      scope: "购买入口",
      dependencies: [
        { project: "backend", missing: "购买接口", reason: "购买入口依赖接口", condition: "接口可用", ready: true },
      ],
    },
  ];
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认需求", text: "范围：购买入口\n验收项：可购买\n待验项：联调", options: ["确认整份约定", "继续讨论"], work }] })}\n\`\`\``,
  );
  t.after(() => {
    writeFileSync(configPath, originalConfig);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, cmuxState, piLog, launchLog, itemLaunchLog]) rmSync(path, { force: true });
  });
  await source.event({
    id: "assigned-blocked",
    type: "issue.ready",
    subject: id,
    summary: "ready",
    detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
  });
  await drain();
  const blocker = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "请核对开工前置条件");
  assert.ok(blocker);
  assert.match(blocker.text, /购买接口.*购买入口依赖接口.*接口可用/);
  writeFileSync(itemPath, JSON.stringify({ ...current, title: "前端：头像购买入口" }));
  await owner.answer(blocker.id, { choice: 0 });
  await drain();
  const next = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "请核对开工前置条件");
  assert.ok(next);
  assert.notEqual(next.id, blocker.id);
  assert.doesNotMatch(git("worktree", "list", "--porcelain"), /ABC-DEPENDS/);
  await owner.answer(next.id, { choice: 0 });
  await drain();
  const agreement = (await owner.state()).cards.find((entry: { title: string }) => entry.title === "确认需求");
  assert.ok(agreement);
  assert.match(agreement.text, /本人已核对前置条件/);
  assert.doesNotMatch(git("worktree", "list", "--porcelain"), /ABC-DEPENDS/);
  const confirmation = await chooseDesign(agreement);
  assert.doesNotMatch(git("worktree", "list", "--porcelain"), /ABC-DEPENDS/);
  await owner.answer(confirmation.id, { choice: 0 });
  await drain();
  assert.match(git("worktree", "list", "--porcelain"), /-worktree-ABC-DEPENDS-work/);
  assert.equal(
    readFileSync(itemLaunchLog, "utf8")
      .trim()
      .split("\n")
      .filter((line) => JSON.parse(line).phase === "development").length,
    1,
  );
});

test("automatic alignment requires the launcher", () => {
  const original = readFileSync(configPath, "utf8");
  const config = JSON.parse(original);
  delete config.developmentLauncher;
  writeFileSync(configPath, JSON.stringify(config));
  const context = join(home, "missing-launcher-context.json");
  writeFileSync(
    context,
    JSON.stringify({
      events: [
        {
          id: "missing",
          source: "issue-tracker",
          type: "issue.ready",
          detail: JSON.stringify({ id: item.id, excluded: [], unassigned: [] }),
        },
      ],
      answers: [],
    }),
  );
  const result = spawnSync(
    process.execPath,
    [join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts")],
    { cwd: repo, encoding: "utf8", env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context } },
  );
  writeFileSync(configPath, original);
  assert.match(result.stdout, /待你处理/);
  assert.equal(existsSync(piLog), false);
  assert.equal(existsSync(cmuxState), false);
});

test("hub dispatch, answer and revalidation resume the same alignment session", async (t) => {
  const originalConfig = readFileSync(configPath, "utf8");
  t.after(() => writeFileSync(configPath, originalConfig));
  const { interactiveAlignment: _legacy, ...normalConfig } = JSON.parse(originalConfig);
  writeFileSync(configPath, JSON.stringify(normalConfig));
  assert.equal(existsSync(cmuxState), false);
  writeFileSync(alignmentOutput, "fixture-pause");
  writeFileSync(`${cmuxState}.async-fixture`, "");
  t.after(() => {
    rmSync(alignmentOutput, { force: true });
    rmSync(`${cmuxState}.async-fixture`, { force: true });
  });
  await source.event({
    id: "one",
    type: "issue.ready",
    subject: item.id,
    summary: "ready",
    detail: JSON.stringify({ id: item.id, title: item.title, excluded: [], unassigned: [] }),
  });
  await drain();
  const paused = (await owner.state()).cards.find((c: { title: string }) => c.title === "需求对齐已暂停");
  assert.ok(paused, "paused alignment must have an explicit resume entry after its tab closes");
  assert.equal(readFileSync(piLog, "utf8").trim().split("\n").length, 1);
  await worker.tick();
  assert.equal(worker.entries().length, 0, "pausing may not start another round by itself");
  const closedWorkspace = JSON.parse(readFileSync(cmuxState, "utf8"));
  closedWorkspace.workspaces = [];
  closedWorkspace.nextWorkspaceId = "reopened-workspace";
  writeFileSync(cmuxState, JSON.stringify(closedWorkspace));
  rmSync(alignmentOutput);
  await owner.answer(paused.id, { choice: 0 });
  await drain();
  const first = await owner.state();
  const card = first.cards.find((c: { title: string }) => c.title === "请确认");
  assert.ok(card);
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  const history = readdirSync(stateDir).filter((name) => name.endsWith(".alignment-launch.json.history"));
  assert.equal(history.length, 2);
  const entries = history.flatMap((file) =>
    readFileSync(join(stateDir, file), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  );
  assert.ok(entries.some((event) => event.kind === "paused"));
  assert.ok(entries.some((event) => event.kind === "waiting-confirmation" && event.itemId === item.id));
  await owner.answer(card.id, { choice: 0 });
  await worker.tick();
  for (let i = 0; i < 150; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await worker.tick();
    if (readFileSync(piLog, "utf8").trim().split("\n").length === 3 && worker.entries().length === 0) break;
  }
  const calls = readFileSync(piLog, "utf8")
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line));
  assert.equal(calls.length, 3);
  assert.deepEqual(readFileSync(launchLog, "utf8").trim().split("\n"), ["alignment", "alignment", "alignment"]);
  const sessions = calls.map((call) => call[call.indexOf("--session-id") + 1]);
  assert.ok(sessions[0]);
  assert.deepEqual(sessions, [sessions[0], sessions[0], sessions[0]]);
  const cmuxCalls = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
  assert.equal(cmuxCalls.filter((args: string[]) => args.includes("new-workspace")).length, 2);
  assert.ok(cmuxCalls.some((args: string[]) => args.includes("respawn-pane") && args.includes("reopened-workspace")));
  assert.equal(
    cmuxCalls.filter((args: string[]) => args.includes("respawn-pane") && args.includes("surface-1")).length,
    3,
  );
  assert.ok(calls.every((args: string[]) => !args.includes("-p")));
  assert.ok(cmuxCalls.some((args: string[]) => args.includes("notify") && args.includes("surface-1")));
});

test("conditional stop recovers after A runner SIGKILL and worker restart", async (t) => {
  const originalConfig = readFileSync(configPath, "utf8");
  const marker = `${cmuxState}.cancel-fixture`;
  const live = (pid: number) => {
    const status = spawnSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
    return status.status === 0 && !status.stdout.trim().startsWith("Z");
  };
  t.after(() => {
    if (existsSync(`${marker}.pid`)) {
      const pids: number[] = existsSync(`${marker}.active`) ? JSON.parse(readFileSync(`${marker}.active`, "utf8")) : [];
      for (const pid of [...pids, Number(readFileSync(`${marker}.pid`, "utf8"))]) {
        const group = pid;
        try {
          process.kill(group, "SIGKILL");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        }
      }
    }
    for (const suffix of ["", ".pid", ".active"]) rmSync(`${marker}${suffix}`, { force: true });
    writeFileSync(configPath, originalConfig);
  });
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(originalConfig), interactiveAlignment: true }));
  writeFileSync(marker, "active");
  await source.event({
    id: "interactive-stop",
    type: "issue.ready",
    subject: item.id,
    summary: "ready",
    detail: JSON.stringify({ id: item.id, title: item.title, excluded: [], unassigned: [] }),
  });
  const waitFor = async (predicate: () => boolean, timeout: number) => {
    const deadline = Date.now() + timeout;
    while (!predicate() && Date.now() < deadline) {
      await worker.tick();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(predicate());
  };
  await waitFor(() => existsSync(`${marker}.active`), 5000);
  const pids: number[] = JSON.parse(readFileSync(`${marker}.active`, "utf8"));
  assert.ok(pids.every(live));
  const [active] = worker.entries();
  assert.ok(active);
  const run = (await owner.state()).runs.find((entry: { id: number }) => entry.id === active.run);
  assert.ok(run?.cancelCondition);
  await owner.cancel(run.id, run.cancelCondition);
  await worker.tick();
  process.kill(Number(readFileSync(`${marker}.pid`, "utf8")), "SIGKILL");
  const restarted = createWorker({ hub: hubClient(url, workerKey), name: "receiver", wait: 0 });
  const deadline = Date.now() + 25_000;
  do {
    await restarted.tick();
    if (pids.some(live)) assert.ok(restarted.entries().some((entry) => entry.run === run.id));
    if (!restarted.entries().length) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  assert.equal((await owner.state()).runs.find((entry: { id: number }) => entry.id === run.id)?.state, "cancelled");
  assert.deepEqual(pids.filter(live), [], "worker settled while terminal processes were still alive");
});

test("conditional stop fences a delayed terminal start", async (t) => {
  const config = readFileSync(configPath, "utf8");
  const marker = `${cmuxState}.cancel-fixture`;
  t.after(() => {
    for (const suffix of [".defer", ".command"]) rmSync(`${marker}${suffix}`, { force: true });
    writeFileSync(configPath, config);
  });
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(config), interactiveAlignment: true }));
  writeFileSync(`${marker}.defer`, "");
  await source.event({
    id: "delayed-terminal",
    type: "issue.ready",
    subject: item.id,
    summary: "ready",
    detail: JSON.stringify({ id: item.id, title: item.title, excluded: [], unassigned: [] }),
  });
  for (let i = 0; i < 200 && !existsSync(`${marker}.command`); i++) {
    await worker.tick();
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const command = readFileSync(`${marker}.command`, "utf8");
  const [active] = worker.entries();
  const run = (await owner.state()).runs.find((entry: { id: number }) => entry.id === active.run);
  assert.ok(run?.cancelCondition);
  await owner.cancel(run.id, run.cancelCondition);
  for (let i = 0; i < 60 && worker.entries().length; i++) {
    await worker.tick();
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal((await owner.state()).runs.find((entry: { id: number }) => entry.id === run.id)?.state, "cancelled");
  const priorLaunches = readFileSync(launchLog, "utf8");
  assert.equal(spawnSync("/bin/sh", ["-c", command], { timeout: 2000 }).status, 0);
  assert.equal(readFileSync(launchLog, "utf8"), priorLaunches);
});

test("a material conflict pauses in A until the whole ruled agreement is explicitly confirmed", () =>
  materialConflictFlow("full"));
test("a first malformed conflict survives fallback for an invalid ordinary question", () =>
  materialConflictFlow("mixed"));
test("a valid material conflict survives fallback for an invalid ordinary question", () =>
  materialConflictFlow("valid-mixed"));
test("a valid material conflict survives a repair that silently drops it", () => materialConflictFlow("repair-drop"));
test("ruling on an unrelated conflict leaves a malformed conflict pending until its own card is repaired", () =>
  materialConflictFlow("unrelated"));
test("a legacy material conflict needs an occurrence-specific adjudication in A", () => materialConflictFlow("legacy"));
test("a material conflict with an invalid card body needs an occurrence-specific adjudication in A", () =>
  materialConflictFlow("body"));
test("a parse-rejected receipt with a material conflict still blocks old confirmation", () =>
  materialConflictFlow("parse"));
test("a valid conflict key with an invalid body blocks old confirmation and gets a recovery card", () =>
  materialConflictFlow("valid-key-body"));
test("a resolved recovery card reopens after verified materials drift and requires fresh confirmation", () =>
  materialConflictFlow("recovery-drift"));

async function materialConflictFlow(
  scenario:
    | "full"
    | "mixed"
    | "valid-mixed"
    | "repair-drop"
    | "unrelated"
    | "legacy"
    | "body"
    | "parse"
    | "valid-key-body"
    | "recovery-drift",
) {
  const id = `CONFLICT-${scenario}`;
  const next = { ...item, id, rootId: id, description: "PRD 原要求：显示所有头像。" };
  const priorConfig = readFileSync(configPath);
  const priorPi = readFileSync(pi, "utf8");
  const conflictPi = priorPi.replace("!=='requirements'", `!==${JSON.stringify(next.description)}`);
  const priorAgreement = existsSync(join(home, "agreement.json"))
    ? readFileSync(join(home, "agreement.json"))
    : undefined;
  const priorDevelopmentContext = existsSync(developmentContext) ? readFileSync(developmentContext) : undefined;
  const priorItem = existsSync(itemPath) ? readFileSync(itemPath) : undefined;
  const priorItemLaunchLog = existsSync(itemLaunchLog) ? readFileSync(itemLaunchLog) : undefined;
  const priorDevelopmentEdit = existsSync(developmentEdit) ? readFileSync(developmentEdit) : undefined;
  const priorDevelopmentRefAction = existsSync(developmentRefAction) ? readFileSync(developmentRefAction) : undefined;
  const priorAlignment = existsSync(alignmentOutput) ? readFileSync(alignmentOutput) : undefined;
  const priorDevelopment = existsSync(developmentOutput) ? readFileSync(developmentOutput) : undefined;
  const priorPiLog = existsSync(piLog) ? readFileSync(piLog) : undefined;
  const priorLaunchLog = existsSync(launchLog) ? readFileSync(launchLog) : undefined;
  const priorCmuxState = existsSync(cmuxState) ? readFileSync(cmuxState) : undefined;
  const conflict = {
    ask: [
      {
        key: "issue-material-conflict:acceptance",
        title: "工单、PRD 和设计稿的验收要求不一致",
        text: "工单要求显示头像；PRD 要求显示所有头像；设计稿只显示预览头像。请决定本次采用哪项。",
        options: ["按工单", "按 PRD", "按设计稿", "继续讨论"],
      },
      {
        key: "issue-material-conflict:scope",
        title: "工单和设计稿的范围不一致",
        text: "工单要求头像预览；设计稿包含购买入口。请决定本次范围。",
        options: ["只做头像预览", "包含购买入口", "继续讨论"],
      },
      {
        key: "issue-confirm",
        title: "过早的完整约定",
        text: "范围：头像预览\n验收项：按工单要求显示头像\n待验项：无",
        options: ["确认整份约定", "继续讨论"],
      },
    ],
  };
  try {
    rmSync(piLog, { force: true });
    rmSync(launchLog, { force: true });
    rmSync(cmuxState, { force: true });
    rmSync(itemLaunchLog, { force: true });
    rmSync(developmentEdit, { force: true });
    rmSync(developmentRefAction, { force: true });
    writeFileSync(
      pi,
      conflictPi.replaceAll(
        "process.argv.includes('/ship-logic')",
        "(process.argv.includes('/ship-logic') || process.argv.includes('/ship-frontend'))",
      ),
    );
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const repairLauncher = join(home, "conflict-repair-launcher.mjs");
    if (scenario === "valid-mixed" || scenario === "repair-drop") {
      writeFileSync(
        repairLauncher,
        readFileSync(launcher, "utf8").replace(
          "{stdio:terminal || (phase==='development'",
          "{stdio:process.argv.includes('只修正回执，不执行其他工作。')?['inherit','inherit','inherit']:terminal || (phase==='development'",
        ),
        { mode: 0o700 },
      );
    }
    writeFileSync(
      configPath,
      JSON.stringify({
        ...config,
        ...(scenario === "valid-mixed" || scenario === "repair-drop" ? { developmentLauncher: repairLauncher } : {}),
        frontendSkill: "/ship-frontend",
        designReferences: { ...config.designReferences, [id]: `design://${id}` },
        designVerifier: [process.execPath, "-e", "process.stdout.write('fixture-revision')", "--"],
      }),
    );
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
        ask: [
          {
            key: "issue-confirm",
            title: "冲突前确认",
            text: "范围：头像预览\n验收项：按工单要求显示头像\n待验项：无",
            options: ["确认整份约定", "继续讨论"],
          },
        ],
      })}\n\`\`\``,
    );
    await source.event({
      id: `pre-conflict-agreement-${scenario}`,
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, title: next.title, excluded: [], unassigned: [] }),
    });
    let preConflictConfirmation;
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (entry: { title: string; state: string }) => entry.title === "冲突前确认" && entry.state === "open",
      );
      if (card && worker.entries().length === 0) {
        preConflictConfirmation = card;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(preConflictConfirmation);
    preConflictConfirmation = await chooseDesign(preConflictConfirmation, true);
    rmSync(launchLog, { force: true });
    rmSync(piLog, { force: true });
    const digest = createHash("sha256").update(id).digest("hex");
    const agreementsDir = join(repo, ".git", "issue-tracker-workspaces", "agreements");
    const preConflictAgreements = readdirSync(agreementsDir).filter((name: string) => name.startsWith(`${digest}.`));
    const missingKey = { ...conflict.ask[0], key: "issue-material-conflict:" };
    const emitConflictTurn = async (eventId: string, ask: typeof conflict.ask, extra: Record<string, unknown> = {}) => {
      writeFileSync(
        alignmentOutput,
        `发现资料分歧\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask, ...extra })}\n\`\`\`\n`,
      );
      await source.event({
        id: `${scenario}-${eventId}`,
        type: "issue.ready",
        subject: id,
        summary: "ready",
        detail: JSON.stringify({ id, title: next.title, excluded: [], unassigned: [] }),
      });
      await drain();
    };
    if (
      scenario === "legacy" ||
      scenario === "body" ||
      scenario === "parse" ||
      scenario === "valid-key-body" ||
      scenario === "valid-mixed" ||
      scenario === "repair-drop" ||
      scenario === "recovery-drift"
    ) {
      const cardState = async (): Promise<
        { id: number; title: string; text: string; state: string; options: string[] }[]
      > => (await owner.state()).cards;
      const open = async (title: string) =>
        (await cardState()).find((card) => card.title === title && card.state === "open");
      const draft = {
        ...conflict.ask[2],
        title: `确认新约定 ${scenario}`,
        text: "范围：头像预览\n验收项：在头像预览中按工单显示头像\n待验项：无",
      };
      const writeDraft = () =>
        writeFileSync(
          alignmentOutput,
          `确认约定\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [draft] })}\n\`\`\`\n`,
        );
      if (scenario === "legacy") {
        const conflictsDir = join(repo, ".git", "issue-tracker-workspaces", "material-conflicts");
        mkdirSync(conflictsDir, { recursive: true });
        writeFileSync(
          join(conflictsDir, `${digest}.json`),
          JSON.stringify([{ kind: "missing-conflict-key" }, { kind: "missing-conflict-key" }]),
        );
        await emitConflictTurn("legacy", [draft]);
      } else if (scenario === "body") {
        const invalidBody = { ...missingKey, title: "冲".repeat(201) };
        const identity = createHash("sha256")
          .update(JSON.stringify([invalidBody.title, invalidBody.text, invalidBody.options]))
          .digest("hex");
        const conflictsDir = join(repo, ".git", "issue-tracker-workspaces", "material-conflicts");
        mkdirSync(conflictsDir, { recursive: true });
        writeFileSync(
          join(conflictsDir, `${digest}.json`),
          JSON.stringify([{ kind: "missing-conflict-key", identity: `missing-material-conflict:${identity}` }]),
        );
        await emitConflictTurn("body", [invalidBody]);
      } else if (scenario === "valid-key-body" || scenario === "recovery-drift") {
        const entry = scenario === "valid-key-body" ? conflict.ask[0] : missingKey;
        await emitConflictTurn("invalid-body", [{ ...entry, title: "冲".repeat(201) }]);
      } else if (scenario === "valid-mixed" || scenario === "repair-drop") {
        const ordinary = { ...conflict.ask[0], key: "ordinary", title: "普通问题修正后仍可发出" };
        const invalid = { ...ordinary, key: `ordinary:${"坏".repeat(101)}`, title: "超长普通问题编号" };
        const repairOutput = `修正回执\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [ordinary, draft] })}\n\`\`\``;
        writeFileSync(
          pi,
          readFileSync(pi, "utf8").replace(
            "if(!process.argv.includes('rpc'))",
            `if(process.argv.includes('只修正回执，不执行其他工作。')) {
              ${scenario === "repair-drop" ? `console.log(${JSON.stringify(repairOutput)}); process.exit(0);` : "process.exit(9);"}
            } if(!process.argv.includes('rpc'))`,
          ),
        );
        await emitConflictTurn("invalid-ordinary", [conflict.ask[0], invalid, draft]);
        assert.equal(Boolean(await open(ordinary.title)), scenario === "repair-drop");
        assert.ok(!(await open(invalid.title)));
        assert.ok(!(await open(conflict.ask[0].title)), "a discarded receipt cannot issue a ruling card");
        if (scenario === "valid-mixed") assert.ok(await open("请核对需求对齐会话"));
      } else {
        await emitConflictTurn("parse", [missingKey, draft], { unauthorized: true });
        assert.ok((await cardState()).some((card) => card.title === "请核对需求对齐会话"));
        assert.ok(!(await open(draft.title)));
      }
      writeDraft();
      await owner.answer(preConflictConfirmation.id, { choice: 0 });
      await drain();
      assert.doesNotMatch(readFileSync(launchLog, "utf8"), /development/);
      await emitConflictTurn("sibling", [conflict.ask[1], draft]);
      assert.ok(!(await open(draft.title)), "the unresolved occurrence must block a new confirmation");
      const sibling = await open(conflict.ask[1].title);
      assert.ok(sibling);
      writeDraft();
      await owner.answer(sibling.id, { choice: 0 });
      await drain();
      assert.ok(!(await open(draft.title)), "a sibling ruling must leave the occurrence pending");
      const exactReplacement = scenario === "parse" || scenario === "valid-mixed" || scenario === "repair-drop";
      if (exactReplacement) {
        await emitConflictTurn("exact-replacement", [conflict.ask[0], draft]);
      }
      writeFileSync(
        pi,
        readFileSync(pi, "utf8").replace(
          "if(!process.argv.includes('rpc'))",
          `if(process.argv.includes('--no-session') && process.argv.includes('-p')) {
          console.log(JSON.parse(readFileSync(3, 'utf8')).digest);
          process.exit(0);
        } if(!process.argv.includes('rpc'))`,
        ),
      );
      const adjudications = exactReplacement
        ? [await open(conflict.ask[0].title)].filter((card) => card !== undefined)
        : (await cardState()).filter(
            (card) => card.state === "open" && card.title.startsWith("请裁定未能发卡的资料分歧"),
          );
      assert.equal(adjudications.length, scenario === "legacy" ? 2 : 1);
      for (const [index, card] of adjudications.entries()) {
        writeDraft();
        await owner.answer(card.id, { choice: 0 });
        await drain();
        assert.equal(Boolean(await open(draft.title)), index === adjudications.length - 1);
        assert.doesNotMatch(readFileSync(launchLog, "utf8"), /development/);
      }
      const newDraft = await open(draft.title);
      assert.ok(newDraft);
      const confirmation = await chooseDesign(newDraft, false);
      assert.match((await cardState()).find((card) => card.id === confirmation.id)?.text ?? "", /已确认的裁定/);
      assert.doesNotMatch(readFileSync(launchLog, "utf8"), /development/);
      if (scenario === "valid-mixed" || scenario === "repair-drop") {
        await owner.answer(confirmation.id, { choice: 0 });
        await drain();
        assert.equal(
          readFileSync(launchLog, "utf8")
            .split("\n")
            .filter((line) => line === "development").length,
          1,
        );
      }
      if (scenario === "recovery-drift") {
        writeFileSync(
          configPath,
          JSON.stringify({
            ...JSON.parse(readFileSync(configPath, "utf8")),
            designVerifier: [process.execPath, "-e", "process.stdout.write('changed-revision')", "--"],
          }),
        );
        await emitConflictTurn("drift", [conflict.ask[1], draft]);
        const reopenedSibling = await open(conflict.ask[1].title);
        assert.ok(reopenedSibling);
        assert.notEqual(reopenedSibling.id, sibling.id);
        const reopened = (await cardState()).find(
          (card) => card.state === "open" && card.title === adjudications[0].title,
        );
        assert.ok(reopened, "verified drift must reopen the same recovery occurrence");
        assert.notEqual(reopened.id, adjudications[0].id);
        writeDraft();
        await owner.answer(confirmation.id, { choice: 0 });
        await drain();
        assert.doesNotMatch(readFileSync(launchLog, "utf8"), /development/);
        assert.ok(!(await open(draft.title)));
        await owner.answer(reopened.id, { choice: 0 });
        await drain();
        assert.ok(!(await open(draft.title)), "both drifted rulings need fresh answers");
        await owner.answer(reopenedSibling.id, { choice: 0 });
        await drain();
        const fresh = await open(draft.title);
        assert.ok(fresh);
        assert.notEqual(fresh.id, newDraft.id);
        const freshConfirmation = await chooseDesign(fresh, false);
        assert.doesNotMatch(readFileSync(launchLog, "utf8"), /development/);
        await owner.answer(freshConfirmation.id, { choice: 0 });
        await drain();
        assert.equal(
          readFileSync(launchLog, "utf8")
            .split("\n")
            .filter((line) => line === "development").length,
          1,
        );
      }
      return;
    }
    if (scenario === "mixed") {
      await emitConflictTurn("mixed-first-conflict", [
        missingKey,
        { ...conflict.ask[0], key: `ordinary:${"坏".repeat(101)}`, title: "超长普通问题编号" },
      ]);
      const cards = (await owner.state()).cards;
      assert.ok(cards.some((card: { title: string }) => card.title === "请核对需求对齐会话"));
      assert.ok(!cards.some((card: { title: string }) => card.title === "超长普通问题编号"));
      await owner.answer(preConflictConfirmation.id, { choice: 0 });
      await drain();
      assert.doesNotMatch(readFileSync(launchLog, "utf8"), /development/);
      await emitConflictTurn("premature-after-fallback", [conflict.ask[2]]);
      assert.ok(!(await owner.state()).cards.some((card: { title: string }) => card.title === conflict.ask[2].title));
      return;
    }
    await emitConflictTurn("malformed-only", [missingKey]);
    const recovery = (await owner.state()).cards.find(
      (card: { title: string; state: string }) => card.title === "请补全资料分歧编号" && card.state === "open",
    );
    assert.ok(recovery);
    assert.ok(
      (await owner.state()).cards.some(
        (card: { id: number; state: string }) => card.id === preConflictConfirmation.id && card.state === "open",
      ),
    );
    await owner.answer(preConflictConfirmation.id, { choice: 0 });
    await drain();
    assert.doesNotMatch(readFileSync(launchLog, "utf8"), /development/);
    await emitConflictTurn("premature-after-malformed", [conflict.ask[2]]);
    assert.ok(!(await owner.state()).cards.some((card: { title: string }) => card.title === conflict.ask[2].title));
    const originalSessionArgs = JSON.parse(readFileSync(piLog, "utf8").trim().split("\n")[0]);
    await owner.answer(recovery.id, { choice: 0 });
    await drain();
    const recoveredSessionArgs = JSON.parse(readFileSync(piLog, "utf8").trim().split("\n").at(-1)!);
    assert.equal(
      recoveredSessionArgs[recoveredSessionArgs.indexOf("--session-id") + 1],
      originalSessionArgs[originalSessionArgs.indexOf("--session-id") + 1],
    );
    assert.equal(readFileSync(launchLog, "utf8").trim().split("\n").length, 3);
    if (scenario === "unrelated") {
      writeFileSync(
        pi,
        readFileSync(pi, "utf8").replace(
          "if(!process.argv.includes('rpc'))",
          `if(process.argv.includes('--no-session') && process.argv.includes('-p')) {
          console.log(JSON.parse(readFileSync(3, 'utf8')).digest);
          process.exit(0);
        } if(!process.argv.includes('rpc'))`,
        ),
      );
      const open = async (title: string) =>
        (await owner.state()).cards.find(
          (card: { title: string; state: string }) => card.title === title && card.state === "open",
        );
      const answerAndDraft = async (card: number) => {
        const ask = [
          {
            ...conflict.ask[2],
            title: "确认新约定",
            text: "范围：头像预览\n验收项：在头像预览中按工单显示头像\n待验项：无",
          },
        ];
        writeFileSync(alignmentOutput, `确认约定\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask })}\n\`\`\`\n`);
        await owner.answer(card, { choice: 0 });
        await drain();
      };
      await emitConflictTurn("unrelated-sibling", [conflict.ask[1]]);
      const sibling = await open(conflict.ask[1].title);
      assert.ok(sibling);
      await answerAndDraft(sibling.id);
      assert.ok(!(await open("确认新约定")), "the sibling ruling must leave confirmation blocked");
      await emitConflictTurn("repair-original", [{ ...conflict.ask[0], text: ` ${conflict.ask[0].text} ` }]);
      const replacement = await open(conflict.ask[0].title);
      assert.ok(replacement);
      assert.ok(!(await open("确认新约定")));
      await answerAndDraft(replacement.id);
      assert.ok(await open("确认新约定"), "ruling on the repaired question permits a new confirmation");
      assert.doesNotMatch(readFileSync(launchLog, "utf8"), /development/);
      return;
    }
    const malformed = { ...missingKey, key: `issue-material-conflict:${"坏".repeat(101)}` };
    await emitConflictTurn("invalid-unrelated-key", [
      malformed,
      { ...conflict.ask[0], key: `ordinary:${"坏".repeat(101)}`, title: "超长普通问题编号" },
    ]);
    const invalidReceiptCards = (await owner.state()).cards;
    assert.ok(invalidReceiptCards.some((card: { title: string }) => card.title === "请核对需求对齐会话"));
    assert.ok(!invalidReceiptCards.some((card: { title: string }) => card.title === "超长普通问题编号"));
    rmSync(launchLog, { force: true });
    rmSync(piLog, { force: true });
    await emitConflictTurn("material-conflict", [malformed, ...conflict.ask]);
    const cardsAfterConflict = (await owner.state()).cards;
    const conflictCard = cardsAfterConflict.find(
      (card: { title: string; state: string }) => card.title === conflict.ask[0].title && card.state === "open",
    );
    assert.ok(!cardsAfterConflict.some((card: { title: string }) => card.title === "过早的完整约定"));
    assert.deepEqual(
      readdirSync(agreementsDir).filter((name: string) => name.startsWith(`${digest}.`)),
      preConflictAgreements,
    );
    assert.ok(conflictCard);
    assert.deepEqual(conflictCard.options, conflict.ask[0].options);
    const scopeConflict = cardsAfterConflict.find(
      (card: { title: string; state: string }) => card.title === conflict.ask[1].title && card.state === "open",
    );
    assert.ok(scopeConflict);
    const conflictStatePath = join(repo, ".git", "issue-tracker-workspaces", "material-conflicts", `${digest}.json`);
    assert.equal(cardsAfterConflict.filter((card: { title: string }) => card.title === malformed.title).length, 1);
    assert.ok(
      cardsAfterConflict.some(
        (card: { id: number; title: string; state: string }) =>
          card.id !== recovery.id && card.title === "请补全资料分歧编号" && card.state === "open",
      ),
    );
    const initialQuestions = JSON.parse(readFileSync(conflictStatePath, "utf8"));
    assert.deepEqual(
      initialQuestions.flatMap(({ key }: { key?: string }) => (key ? [key] : [])),
      conflict.ask.slice(0, 2).map(({ key }) => key),
    );
    writeFileSync(
      conflictStatePath,
      JSON.stringify([...initialQuestions, { ...initialQuestions[0], key: malformed.key }]),
    );
    const initialAcceptance = initialQuestions.find(({ key }: { key: string }) => key === conflict.ask[0].key);
    assert.match(initialAcceptance?.about, /\nissue-material-conflict:acceptance\n[0-9a-f]{32}$/);
    assert.match(initialAcceptance?.snapshot, /^[0-9a-f]{64}$/);
    const receiptDir = join(repo, ".git", "issue-tracker-workspaces", "receipts");
    const occurrenceQuestion = readdirSync(receiptDir)
      .filter((name) => name.endsWith(".txt"))
      .flatMap((name) => resultFrom(readMessage(readFileSync(join(receiptDir, name), "utf8")), {}).result?.ask ?? [])
      .find((question) => question.about === initialAcceptance.about);
    assert.equal(occurrenceQuestion?.once, true);
    assert.notEqual(occurrenceQuestion?.key, initialAcceptance.key);
    const alignmentArgs = JSON.parse(readFileSync(piLog, "utf8").trim().split("\n")[0]);
    const prompt = alignmentArgs[alignmentArgs.indexOf("-p") + 1];
    assert.match(prompt, /逐项列出.*来源/);
    assert.doesNotMatch(prompt, /\/worker\/runs\/[^\s]+\/context\.json/);
    assert.match(prompt, /tracker\.item\.description.*整篇.*PRD/);
    assert.match(prompt, /开发者明确裁定.*优先.*PRD.*再.*其他资料/);
    assert.match(prompt, /优先级已能决定.*直接写进整份约定/);
    assert.match(prompt, /回答只作为资料/);
    assert.match(prompt, /issue-material-conflict:<稳定编号>/);
    assert.match(prompt, /若仍有未裁定的分歧，继续逐项提问/);
    assert.match(prompt, /未确认前不得开始会话 B 或产出开发交付物/);
    const cmuxCalls = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
    assert.ok(cmuxCalls.some((args: string[]) => args.includes("notify") && args.includes("surface-1")));
    await source.event({
      id: "full-material-conflict",
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, title: next.title, excluded: [], unassigned: [] }),
    });
    await worker.tick();
    assert.deepEqual(readFileSync(launchLog, "utf8").trim().split("\n"), ["alignment"]);

    const agreementOutput = `裁定已纳入完整约定\n\n\`\`\`agent-autoloop\n${JSON.stringify({
      ask: [
        {
          key: "issue-confirm",
          title: "确认裁定后的需求",
          text: "范围：头像预览\n验收项：在头像预览中显示所有头像\n待验项：无",
          options: ["确认整份约定", "继续讨论"],
        },
      ],
    })}\n\`\`\``;
    writeFileSync(alignmentOutput, agreementOutput);
    await owner.answer(conflictCard.id, { text: "先补一份可核对的资料，再继续讨论" });
    writeFileSync(
      alignmentOutput,
      "发现资料分歧\n\n```agent-autoloop\n" + JSON.stringify({ ask: [conflict.ask[0]] }) + "\n```\n",
    );
    await source.event({
      id: "material-conflict-followup",
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, title: next.title, excluded: [], unassigned: [] }),
    });
    let repeatedConflict;
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      repeatedConflict = (await owner.state()).cards.find(
        (card: { title: string; state: string; id: number }) =>
          card.title === conflict.ask[0].title && card.state === "open" && card.id !== conflictCard.id,
      );
      if (repeatedConflict && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(
      repeatedConflict,
      "continuing discussion must permit a new answerable card for the same unresolved conflict",
    );
    assert.equal(
      (await owner.state()).cards.filter(
        (card: { title: string; state: string }) => card.title === conflict.ask[0].title && card.state === "open",
      ).length,
      1,
    );
    const repeatedQuestions = JSON.parse(readFileSync(conflictStatePath, "utf8"));
    const repeatedAcceptance = repeatedQuestions.find(({ key }: { key: string }) => key === conflict.ask[0].key);
    assert.match(repeatedAcceptance?.about, /\nissue-material-conflict:acceptance\n[0-9a-f]{32}$/);
    assert.equal(repeatedAcceptance.once, true);
    assert.notEqual(repeatedAcceptance.about, initialAcceptance.about);
    await owner.answer(repeatedConflict.id, { choice: 1 });
    writeFileSync(alignmentOutput, agreementOutput);
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      if (worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    let stateAfterOneRuling = await owner.state();
    assert.ok(!stateAfterOneRuling.cards.some((card: { title: string }) => card.title === "确认裁定后的需求"));
    assert.ok(
      stateAfterOneRuling.cards.some(
        (card: { id: number; state: string }) => card.id === scopeConflict.id && card.state === "open",
      ),
    );
    assert.deepEqual(readFileSync(launchLog, "utf8").trim().split("\n"), ["alignment", "alignment", "alignment"]);
    assert.deepEqual(
      readdirSync(agreementsDir).filter((name: string) => name.startsWith(`${digest}.`)),
      preConflictAgreements,
    );
    const savedRuling = JSON.parse(readFileSync(conflictStatePath, "utf8")).find(
      (entry: { kind?: string }) => entry.kind === "ruling",
    );
    assert.equal(savedRuling?.card, repeatedConflict.id);
    assert.equal(savedRuling?.snapshot, initialAcceptance.snapshot);
    assert.equal(savedRuling?.comparison, conflict.ask[0].text);
    assert.equal(savedRuling?.choice, "按 PRD");
    await owner.answer(scopeConflict.id, { choice: 0 });
    const rejectedDraft = async (inputCard?: number) => {
      const previousCards = new Set((await owner.state()).cards.map((card: { id: number }) => card.id));
      if (inputCard) await owner.answer(inputCard, { choice: 0 });
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if (!worker.entries().length) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const newCards = (await owner.state()).cards.filter((card: { id: number }) => !previousCards.has(card.id));
      assert.ok(!newCards.some((card: { title: string }) => card.title === "确认裁定后的需求"));
      const retry = newCards.find((card: { title: string }) => card.title === "请核对约定和裁定");
      assert.ok(retry);
      return retry.id;
    };
    writeFileSync(
      pi,
      readFileSync(pi, "utf8").replace(
        "if(!process.argv.includes('rpc'))",
        `if(process.argv.includes('--no-session') && process.argv.includes('-p')) {
          const input = JSON.parse(readFileSync(3, 'utf8'));
          if (input.draft.includes('购买入口')) console.log('不一致');
          process.exit(0);
        } if(!process.argv.includes('rpc'))`,
      ),
    );
    writeFileSync(alignmentOutput, agreementOutput.replace("范围：头像预览", "范围：头像预览和购买入口"));
    const inconsistent = await rejectedDraft();
    writeFileSync(alignmentOutput, agreementOutput);
    const missingVerdict = await rejectedDraft(inconsistent);
    writeFileSync(alignmentOutput, agreementOutput.replace("范围：头像预览", `范围：${"头像".repeat(2050)}`));
    await owner.answer(missingVerdict, { choice: 0 });
    let shortening;
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      shortening = (await owner.state()).cards.find(
        (card: { title: string; state: string }) => card.title === "请精简需求约定" && card.state === "open",
      );
      if (shortening && !worker.entries().length) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(shortening);
    const checkedDraft = join(home, "ruling-checked-draft.txt");
    writeFileSync(alignmentOutput, agreementOutput.replace("待验项：无", `待验项：${"真机验证".repeat(980)}`));
    writeFileSync(
      pi,
      conflictPi
        .replaceAll(
          "process.argv.includes('/ship-logic')",
          "(process.argv.includes('/ship-logic') || process.argv.includes('/ship-frontend'))",
        )
        .replace(
          "if(!process.argv.includes('rpc'))",
          `if(process.argv.includes('--no-session') && process.argv.includes('-p')) {
          const input = JSON.parse(readFileSync(3, 'utf8'));
          if (input.prd?.text !== 'PRD 原要求：显示所有头像。' || !input.rulings[0].comparison.includes('PRD 要求显示所有头像')) process.exit(20);
          if (!input.draft.includes('头像预览') || input.rulings.length !== 2) process.exit(19);
          writeFileSync(${JSON.stringify(checkedDraft)}, input.draft);
          console.log(input.digest);
          process.exit(0);
        } if(!process.argv.includes('rpc'))`,
        ),
    );
    let agreement;
    await owner.answer(shortening.id, { choice: 0 });
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      agreement = (await owner.state()).cards.find(
        (card: { title: string; state: string }) => card.title === "确认裁定后的需求" && card.state === "open",
      );
      if (agreement && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(
      agreement,
      JSON.stringify(
        (await owner.state()).cards
          .filter((card: { state: string }) => card.state === "open")
          .map((card: { title: string; text: string }) => card.title),
      ),
    );
    const fullProposalPath = agreement.text.match(/完整约定文件：([^\n]+)/)?.[1];
    assert.ok(fullProposalPath);
    const fullProposal = readFileSync(fullProposalPath, "utf8");
    assert.equal(
      fullProposal,
      `${readFileSync(checkedDraft, "utf8")}\n`,
      "verify the agreement that is actually published",
    );
    rmSync(checkedDraft);
    assert.match(fullProposal, /工单、PRD 和设计稿的验收要求不一致：按 PRD/);
    assert.match(fullProposal, /工单和设计稿的范围不一致：只做头像预览/);
    assert.deepEqual(agreement.options, ["有设计稿", "没有设计稿", "继续讨论"]);
    const materials = JSON.parse(
      readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
    );
    assert.equal(materials.tracker.item.titleDocumentUrl, next.titleDocumentUrl);
    assert.deepEqual(materials.unresolvedMaterialConflicts, []);
    const alignmentLaunches = Array<string>(10).fill("alignment");
    assert.deepEqual(readFileSync(launchLog, "utf8").trim().split("\n"), alignmentLaunches);
    const recoverDisplay = async (card: { id: number }) => {
      const waitForOpen = async (title: string) => {
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          const found = (await owner.state()).cards.find(
            (candidate: { title: string; state: string }) => candidate.title === title && candidate.state === "open",
          );
          if (found && !worker.entries().length) return found;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.fail(`Missing card: ${title}`);
      };
      await owner.answer(card.id, { choice: 0 });
      const retry = await waitForOpen("请重新确认完整约定");
      assert.deepEqual(readFileSync(launchLog, "utf8").trim().split("\n"), alignmentLaunches);
      await owner.answer(retry.id, { choice: 0 });
      const fresh = await waitForOpen("确认裁定后的需求");
      assert.notEqual(fresh.id, card.id);
      assert.deepEqual(fresh.options, ["有设计稿", "没有设计稿", "继续讨论"]);
      alignmentLaunches.push("alignment", "alignment");
      return fresh;
    };
    rmSync(fullProposalPath);
    agreement = await recoverDisplay(agreement);
    let confirmation = await chooseDesign(agreement, false);
    const alteredPath = confirmation.text.match(/完整约定文件：([^\n]+)/)?.[1];
    assert.ok(alteredPath);
    writeFileSync(alteredPath, "与完整约定不一致\n");
    agreement = await recoverDisplay(confirmation);
    confirmation = await chooseDesign(agreement, false);
    assert.ok(confirmation);
    assert.deepEqual(confirmation.options, ["确认逻辑开发", "继续讨论"]);
    const fullConfirmationPath = confirmation.text.match(/完整约定文件：([^\n]+)/)?.[1];
    assert.ok(fullConfirmationPath);
    assert.equal(readFileSync(fullConfirmationPath, "utf8"), fullProposal);
    assert.deepEqual(readFileSync(launchLog, "utf8").trim().split("\n"), alignmentLaunches);
    await owner.answer(confirmation.id, { choice: 0 });
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      if (readFileSync(launchLog, "utf8").includes("development") && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const launches = readFileSync(launchLog, "utf8").trim().split("\n");
    assert.deepEqual(launches, [...alignmentLaunches, "development"]);
    assert.equal(JSON.parse(readFileSync(join(home, "agreement.json"), "utf8")).text, fullProposal.trimEnd());
    assert.ok(existsSync(join(repo, ".git", "issue-tracker-workspaces", "agreements")));
    const updatedConfig = JSON.parse(readFileSync(configPath, "utf8"));
    updatedConfig.designVerifier[2] = "process.stdout.write('changed-revision')";
    writeFileSync(configPath, JSON.stringify(updatedConfig));
    const stateDir = join(repo, ".git", "issue-tracker-workspaces");
    const active = JSON.parse(readFileSync(join(stateDir, `${digest}.development-current.json`), "utf8"));
    const savedAlignment = JSON.parse(readFileSync(join(stateDir, `${digest}.alignment.json`), "utf8"));
    const reopen = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../examples/recipes/issue-tracker/open-session.ts", import.meta.url)),
        configPath,
        "/fake/adapter",
        stateDir,
        id,
        active.entry.session,
        updatedConfig.alignmentSessionDir,
        "development",
        active.route.hash,
        active.token,
        active.entry.window,
        active.entry.workspace,
      ],
      { cwd: savedAlignment.path, encoding: "utf8" },
    );
    assert.notEqual(reopen.status, 0);
    assert.match(reopen.stderr, /需求资料已变化/);
    assert.equal(
      readFileSync(launchLog, "utf8")
        .trim()
        .split("\n")
        .filter((line) => line === "development").length,
      1,
    );
    const beforeDrift = new Set((await owner.state()).cards.map((card: { id: number }) => card.id));
    // Simulate the resumed Pi repeating its previous draft from session history.
    await source.event({
      id: "design-only-conflict-drift",
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, title: next.title, excluded: [], unassigned: [] }),
    });
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      if (!worker.entries().length) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(
      !(await owner.state()).cards.some(
        (card: { id: number; title: string }) => !beforeDrift.has(card.id) && card.title === "确认裁定后的需求",
      ),
    );
    const changedMaterials = JSON.parse(
      readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
    );
    assert.deepEqual(changedMaterials.tracker, materials.tracker);
    assert.deepEqual(changedMaterials.materialRulings, []);
    assert.deepEqual(
      changedMaterials.unresolvedMaterialConflicts.sort(),
      conflict.ask
        .slice(0, 2)
        .map(({ key }) => key)
        .sort(),
    );
    assert.equal(changedMaterials.designEvidence.revision, "changed-revision");
    const aSessions = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((args: string[]) => args.includes("--session-id") && args.some((arg) => arg.includes("整篇正文")))
      .map((args) => args[args.indexOf("--session-id") + 1]);
    assert.equal(new Set(aSessions).size, 1);
  } finally {
    if (priorAlignment === undefined) rmSync(alignmentOutput, { force: true });
    else writeFileSync(alignmentOutput, priorAlignment);
    if (priorDevelopment === undefined) rmSync(developmentOutput, { force: true });
    else writeFileSync(developmentOutput, priorDevelopment);
    if (priorPiLog === undefined) rmSync(piLog, { force: true });
    else writeFileSync(piLog, priorPiLog);
    if (priorLaunchLog === undefined) rmSync(launchLog, { force: true });
    else writeFileSync(launchLog, priorLaunchLog);
    if (priorCmuxState === undefined) rmSync(cmuxState, { force: true });
    else writeFileSync(cmuxState, priorCmuxState);
    if (priorItem === undefined) rmSync(itemPath, { force: true });
    else writeFileSync(itemPath, priorItem);
    if (priorItemLaunchLog === undefined) rmSync(itemLaunchLog, { force: true });
    else writeFileSync(itemLaunchLog, priorItemLaunchLog);
    if (priorDevelopmentEdit === undefined) rmSync(developmentEdit, { force: true });
    else writeFileSync(developmentEdit, priorDevelopmentEdit);
    if (priorDevelopmentRefAction === undefined) rmSync(developmentRefAction, { force: true });
    else writeFileSync(developmentRefAction, priorDevelopmentRefAction);
    if (priorAgreement === undefined) rmSync(join(home, "agreement.json"), { force: true });
    else writeFileSync(join(home, "agreement.json"), priorAgreement);
    if (priorDevelopmentContext === undefined) rmSync(developmentContext, { force: true });
    else writeFileSync(developmentContext, priorDevelopmentContext);
    writeFileSync(pi, priorPi);
    writeFileSync(configPath, priorConfig);
  }
}

for (const long of [false, true])
  test(
    long
      ? "frontend design details that exceed the card limit ask for a shorter agreement"
      : "trusted frontend confirmation selects its skill and cannot create a commit",
    async () => {
      const id = long ? "FRONT-LONG" : "FRONT-1";
      const next = { ...item, id, rootId: id };
      const title = long ? "确认较长的前端需求" : "确认前端需求";
      const originalPi = readFileSync(pi, "utf8");
      const originalLog = existsSync(piLog) ? readFileSync(piLog) : Buffer.from("");
      writeFileSync(
        pi,
        originalPi.replaceAll(
          "process.argv.includes('/ship-logic')",
          "process.argv.some(arg => arg.startsWith('/ship-logic'))",
        ),
      );
      writeFileSync(itemPath, JSON.stringify(next));
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      writeFileSync(
        configPath,
        JSON.stringify({
          ...config,
          frontendSkill: "/ship-logic-frontend",
          designReferences: { [next.id]: `design://${next.id}` },
          designVerifier: [process.execPath, "-e", "process.stdout.write('fixture-revision')", "--"],
        }),
      );
      writeFileSync(
        alignmentOutput,
        `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: `范围：头像\n验收项：${long ? "像".repeat(3970) : "显示头像"}\n待验项：无`, options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
      );
      writeFileSync(developmentOutput, "已完成开发");
      writeFileSync(developmentEdit, "frontend edit");
      await source.event({
        id: `frontend-one-${id}`,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
      });
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        if ((await owner.state()).cards.some((c: { title: string }) => c.title === title)) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const card = (await owner.state()).cards.find((c: { title: string }) => c.title === title);
      assert.deepEqual(card.options, ["有设计稿", "没有设计稿", "继续讨论"]);
      const worktree = join(home, `hasaki-worktree-${id}-avatar`);
      const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      await owner.answer(card.id, { choice: 0 });
      let confirmation;
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        confirmation = (await owner.state()).cards.find(
          (c: { id: number; title: string; state: string }) =>
            c.title === (long ? "请精简需求约定" : title) && c.state === "open" && c.id !== card.id,
        );
        if (confirmation && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(confirmation);
      if (long) {
        assert.deepEqual(confirmation.options, ["继续对齐", "稍后处理"]);
        assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
        assert.equal(readFileSync(join(worktree, "file"), "utf8").trim(), "base");
      } else {
        assert.deepEqual(confirmation.options, ["确认前端设计开发", "继续讨论"]);
        assert.match(confirmation.text, /design:\/\/FRONT-1/);
        assert.match(confirmation.text, /fixture-revision/);
        await owner.answer(confirmation.id, { choice: 0 });
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          if (readFileSync(launchLog, "utf8").includes("development") && worker.entries().length === 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const calls = readFileSync(piLog, "utf8")
          .trim()
          .split("\n")
          .map((line: string) => JSON.parse(line));
        assert.ok(calls.some((call: string[]) => call.includes("/ship-logic-frontend")));
        assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
        assert.equal(readFileSync(join(worktree, "file"), "utf8"), "frontend edit");
        assert.ok((await owner.state()).cards.some((c: { title: string }) => c.title === "开发结果待验证"));
        assert.ok(
          (await owner.state()).cards.some(
            (c: { id: number; text: string }) => c.id > confirmation.id && c.text.includes("还缺截图验收"),
          ),
        );
      }
      rmSync(alignmentOutput);
      rmSync(developmentOutput);
      rmSync(developmentEdit);
      writeFileSync(configPath, JSON.stringify(config));
      writeFileSync(pi, originalPi);
      writeFileSync(piLog, originalLog);
    },
  );

test("an unchanged design answer reaches final confirmation even when the terminal is unavailable", async () => {
  const id = "OFFLINE-DESIGN-1";
  const title = "确认离线工单";
  const originalItem = readFileSync(itemPath);
  try {
    writeFileSync(itemPath, JSON.stringify({ ...item, id, rootId: id }));
    const product = "产品方案：点击头像即可预览，不改变头像。\n产品验收：关闭预览后仍在原页面。\n交付内容：预览截图。";
    const ask = [
      {
        key: "issue-confirm",
        title,
        text: `范围：头像\n验收项：显示头像\n待验项：无\n${product}`,
        options: ["确认整份约定", "继续讨论"],
      },
    ];
    writeFileSync(alignmentOutput, `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask })}\n\`\`\``);
    await source.event({
      id,
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, title: item.title, excluded: [], unassigned: [] }),
    });
    let design;
    for (let i = 0; i < 250; i++) {
      await worker.tick();
      design = (await owner.state()).cards.find((c: { title: string }) => c.title === title);
      if (design && !worker.entries().length) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(design);
    writeFileSync(`${cmuxState}.offline`, "");
    const confirmation = await chooseDesign(design);
    assert.equal(confirmation.text, `范围：头像\n验收项：显示头像\n待验项：无\n${product}`);
    assert.equal(confirmation.options[0], "确认逻辑开发");
    await owner.resolve(confirmation.id, "fixture complete");
  } finally {
    rmSync(`${cmuxState}.offline`, { force: true });
    rmSync(alignmentOutput, { force: true });
    writeFileSync(itemPath, originalItem);
  }
});

test("design choice pauses when frontend skill is missing", async () => {
  const next = { ...item, id: "MISSING-FRONT-1", rootId: "MISSING-FRONT-1" };
  const originalLog = existsSync(piLog) ? readFileSync(piLog) : Buffer.from("");
  const before = existsSync(launchLog) ? readFileSync(launchLog, "utf8") : "";
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认缺少配置的需求", text: "范围：头像\n验收项：显示头像\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
    );
    await source.event({
      id: "missing-frontend",
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
    });
    let card;
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      card = (await owner.state()).cards.find(
        (entry: { title: string; state: string }) => entry.title === "确认缺少配置的需求" && entry.state === "open",
      );
      if (card && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(card);
    assert.deepEqual(card.options, ["有设计稿", "没有设计稿", "继续讨论"]);
    await owner.answer(card.id, { choice: 0 });
    let recovery;
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      recovery = (await owner.state()).cards.find(
        (entry: { title: string; state: string }) => entry.title === "请核对工作项和访问权限" && entry.state === "open",
      );
      if (recovery && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(recovery);
    assert.match(recovery.text, /frontendSkill/);
    assert.equal(readFileSync(launchLog, "utf8").slice(before.length).includes("development"), false);
    const digest = createHash("sha256").update(next.id).digest("hex");
    const directory = join(repo, ".git", "issue-tracker-workspaces", "agreements");
    const choice = readdirSync(directory).find(
      (name) => name.startsWith(`${digest}.`) && name.endsWith(".design.json"),
    );
    assert.ok(choice);
    assert.deepEqual(JSON.parse(readFileSync(join(directory, choice), "utf8")), { mode: "frontend" });
    const routes = join(repo, ".git", "issue-tracker-workspaces", "agreement-routes");
    const routeName = readdirSync(routes).find((name) => {
      const route = JSON.parse(readFileSync(join(routes, name), "utf8"));
      return route.title === card.title && route.kind === "design";
    });
    assert.ok(routeName);
    const route = JSON.parse(readFileSync(join(routes, routeName), "utf8"));
    const context = join(home, "design-downgrade-context.json");
    writeFileSync(
      context,
      JSON.stringify({
        events: [],
        answers: [
          {
            card: card.id,
            title: card.title,
            options: card.options,
            choice: 1,
            about: `${route.reference}\nissue-route:${routeName.replace(/\.json$/, "")}`,
          },
        ],
      }),
    );
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const replay = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context },
      encoding: "utf8",
    });
    assert.match(replay.stderr, /Design choice changed/);
    assert.equal(readFileSync(launchLog, "utf8").slice(before.length).includes("development"), false);
    assert.deepEqual(JSON.parse(readFileSync(join(directory, choice), "utf8")), { mode: "frontend" });
    const legacyOptions = ["确认整份约定", "继续讨论"];
    const legacyAgreement = {
      title: card.title,
      text: "范围：头像\n验收项：显示头像\n待验项：无",
      options: legacyOptions,
      materialSnapshot: createHash("sha256").update(JSON.stringify(route.materials)).digest("hex"),
    };
    const legacyDesignHash = createHash("sha256")
      .update(JSON.stringify({ title: card.title, text: legacyAgreement.text, options: card.options }))
      .digest("hex");
    writeFileSync(join(directory, `${digest}.${legacyDesignHash}.design.json`), JSON.stringify({ mode: "frontend" }));
    const legacyHash = createHash("sha256").update(JSON.stringify(legacyAgreement)).digest("hex");
    const legacyToken = "a".repeat(64);
    writeFileSync(join(directory, `${digest}.${legacyHash}.json`), JSON.stringify(legacyAgreement));
    writeFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.agreement-current.json`), legacyHash);
    writeFileSync(
      join(routes, `${legacyToken}.json`),
      JSON.stringify({
        ...route,
        kind: "agreement",
        hash: legacyHash,
        options: legacyOptions,
        session: alignmentSession(`development:${next.id}:${legacyHash}`),
      }),
    );
    writeFileSync(
      context,
      JSON.stringify({
        events: [],
        answers: [
          {
            card: 100000,
            title: card.title,
            options: legacyOptions,
            choice: 0,
            about: `${route.reference}\nissue-route:${legacyToken}`,
          },
        ],
      }),
    );
    const legacy = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context },
      encoding: "utf8",
    });
    assert.match(legacy.stderr, /Design choice/, legacy.stdout);
    assert.equal(readFileSync(launchLog, "utf8").slice(before.length).includes("development"), false);
    await owner.resolve(recovery.id, "测试结束");
  } finally {
    rmSync(alignmentOutput, { force: true });
    writeFileSync(piLog, originalLog);
  }
});

async function screenshotIdentity(scenario: "missing-reader" | "material-change" | "realign") {
  const missingReader = scenario === "missing-reader";
  const id = missingReader ? "SHOT-NO-READER" : scenario === "realign" ? "SHOT-REALIGN" : "SHOT-IDENTITY";
  const title = `确认截图需求 ${id}`;
  const next = {
    ...item,
    id,
    rootId: id,
    description: scenario === "realign" ? "requirements: /realign" : item.description,
  };
  const originalPi = readFileSync(pi, "utf8");
  const logs = [piLog, launchLog, cmuxState].map((path) => ({
    path,
    content: existsSync(path) ? readFileSync(path) : undefined,
  }));
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  try {
    writeFileSync(
      pi,
      originalPi
        .replace(
          ".tracker.item.description!=='requirements'",
          ".tracker.item.description.startsWith('requirements')===false",
        )
        .replaceAll("process.argv.includes('/ship-logic')", "process.argv.some(arg => arg.startsWith('/ship-logic'))"),
    );
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(configPath, JSON.stringify({ ...config, frontendSkill: "/ship-logic-frontend" }));
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：头像\n验收项：显示头像\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
    );
    writeFileSync(developmentEdit, "frontend screenshot edit");
    writeFileSync(
      developmentOutput,
      `请验收截图\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-screenshot", title: "验收截图", text: "请查看截图", options: ["通过", "修改"], about: "screenshot.png" }] })}\n\`\`\``,
    );
    await source.event({
      id: `screenshot-${id}`,
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
    });
    const waitCard = async (title: string) => {
      for (let i = 0; i < 200; i++) {
        await worker.tick();
        const [open] = hub.all<{ id: number }>("SELECT id FROM cards WHERE lane=? AND title=? AND state='open'", [
          id,
          title,
        ]);
        const card = open && (await owner.state()).cards.find((entry: { id: number }) => entry.id === open.id);
        if (card && worker.entries().length === 0) return card;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`missing card ${title}`);
    };
    const agreement = await waitCard(title);
    const worktree = join(home, `hasaki-worktree-${id}-avatar`);
    writeFileSync(join(worktree, "screenshot.png"), Buffer.from("89504e470d0a1a0a", "hex"));
    const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    await approveAgreement(agreement, true);
    const invalidImage = await waitCard("请核对工作项和访问权限");
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    writeFileSync(
      join(worktree, "screenshot.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    if (missingReader)
      writeFileSync(
        configPath,
        JSON.stringify({ ...config, frontendSkill: "/ship-logic-frontend", screenshotReader: undefined }),
      );
    await owner.answer(invalidImage.id, scenario === "realign" ? { choice: 0, text: "/realign" } : { choice: 0 });
    if (missingReader) {
      await waitCard("请核对工作项和访问权限");
      assert.equal(
        (await owner.state()).cards.some((entry: { title: string }) => entry.title === "验收截图"),
        false,
      );
      return;
    }
    const screenshot = await waitCard("验收截图");
    if (scenario === "realign") {
      hub.answer(screenshot.id, { choice: 1, text: "/realign", by: "链接" });
      const redo = await waitCard("验收截图");
      await owner.answer(redo.id, { choice: 1, text: "/realign later" });
      const current = await waitCard("验收截图");
      const launches = readFileSync(launchLog, "utf8");
      writeFileSync(join(worktree, "file"), "uncommitted edits after the screenshot");
      await owner.answer(current.id, { choice: 1, text: "/realign" });
      await drain(() => answerRuns(current.id).some((run) => run.state === "done"));
      assert.equal(readFileSync(launchLog, "utf8"), `${launches}alignment\n`);
      const args = JSON.parse(readFileSync(piLog, "utf8").trim().split("\n").at(-1)!);
      assert.equal(args[args.indexOf("--session-id") + 1], alignmentSession(id));
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "uncommitted edits after the screenshot");
      assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
      const proposal = await waitCard(title);
      assert.deepEqual(proposal.options, ["有设计稿", "没有设计稿", "继续讨论"]);
      await owner.resolve(proposal.id, "测试结束");
      return;
    }
    const digest = createHash("sha256").update(next.id).digest("hex");
    const current = join(repo, ".git", "issue-tracker-workspaces", `${digest}.agreement-current.json`);
    const oldIdentity = readFileSync(current, "utf8");
    writeFileSync(itemPath, JSON.stringify({ ...next, description: "requirements: new interaction" }));
    await source.event({
      id: "screenshot-new-material",
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    await approveAgreement(await waitCard(title), true);
    let fresh;
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      fresh = (await owner.state()).cards.find(
        (entry: { id: number; title: string; state: string }) =>
          entry.id !== screenshot.id && entry.title === "验收截图" && entry.state === "open",
      );
      if (fresh && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(fresh);
    assert.notEqual(readFileSync(current, "utf8"), oldIdentity);
    const binding = join(repo, ".git", "issue-tracker-workspaces", `${digest}.development-current.json`);
    const currentBinding = readFileSync(binding, "utf8");
    const launches = readFileSync(launchLog, "utf8");
    writeFileSync(developmentOutput, "已完成开发");
    await owner.answer(screenshot.id, { choice: 0 });
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      if (
        (await owner.state()).runs.some((run: { events: { summary: string }[] }) =>
          run.events.some((event) => event.summary === "验收截图"),
        ) &&
        worker.entries().length === 0
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(readFileSync(binding, "utf8"), currentBinding);
    assert.equal(readFileSync(launchLog, "utf8"), launches);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
  } finally {
    writeFileSync(pi, originalPi);
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, developmentOutput, developmentEdit, cmuxState, piLog, launchLog])
      rmSync(path, { force: true });
    for (const log of logs) if (log.content) writeFileSync(log.path, log.content);
  }
}

test("missing screenshot reader cannot publish", () => screenshotIdentity("missing-reader"));
test("old screenshot cannot approve identical agreement after material changes", () =>
  screenshotIdentity("material-change"));
test("only the owner's exact /realign on a current screenshot returns to the original A with edits intact", () =>
  screenshotIdentity("realign"));

async function screenshotRecovery(
  installState:
    | "handoff"
    | "card-first-handoff"
    | "redo-handoff"
    | "rewind-drift"
    | "foreign-lock"
    | "attempted"
    | "attempted-split"
    | "stopped-partial"
    | "hidden-ita"
    | "hidden-gitlink"
    | "ambiguous"
    | "writeback"
    | "installed-writeback"
    | "installed-staged-writeback"
    | "legacy-material"
    | "legacy-partial"
    | "legacy-index"
    | "design-partial"
    | "late-new"
    | "late-recovery"
    | "late-ambiguous"
    | undefined,
) {
  const id =
    installState === "redo-handoff"
      ? "SHOT-REDO-HANDOFF"
      : installState === "handoff" || installState === "card-first-handoff"
        ? installState === "handoff"
          ? "SHOT-HANDOFF"
          : "SHOT-CARD-FIRST"
        : installState === "hidden-ita"
          ? "SHOT-17"
          : installState === "hidden-gitlink"
            ? "SHOT-18"
            : installState === "rewind-drift"
              ? "SHOT-16"
              : installState === "foreign-lock"
                ? "SHOT-15"
                : installState === "stopped-partial"
                  ? "SHOT-14"
                  : installState === "legacy-index"
                    ? "SHOT-13"
                    : installState === "late-ambiguous"
                      ? "SHOT-10"
                      : installState === "late-new"
                        ? "SHOT-8"
                        : installState === "late-recovery"
                          ? "SHOT-9"
                          : installState === "design-partial"
                            ? "SHOT-7"
                            : installState === "legacy-partial"
                              ? "SHOT-6"
                              : installState === "legacy-material"
                                ? "SHOT-5"
                                : installState === "installed-staged-writeback"
                                  ? "SHOT-12"
                                  : installState === "installed-writeback"
                                    ? "SHOT-11"
                                    : installState === "writeback"
                                      ? "SHOT-4"
                                      : installState === "ambiguous"
                                        ? "SHOT-3"
                                        : installState
                                          ? installState === "attempted-split"
                                            ? "SHOT-19"
                                            : "SHOT-1"
                                          : "SHOT-2";
  const title = `确认截图需求 ${id}`;
  const next = { ...item, id, rootId: id };
  const originalPi = readFileSync(pi, "utf8");
  const logs = [piLog, launchLog, cmuxState].map((path) => ({
    path,
    content: existsSync(path) ? readFileSync(path) : undefined,
  }));
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  let foreignRecovery: number | undefined;
  const itemLaunchOffset = existsSync(itemLaunchLog) ? readFileSync(itemLaunchLog).length : 0;
  const interactiveHandoff =
    installState === "handoff" || installState === "card-first-handoff" || installState === "redo-handoff";
  const terminalDir = interactiveHandoff ? mkdtempSync(join(process.cwd(), ".screenshot-terminal-")) : "";
  let proxy: ReturnType<typeof createHttpsServer> | undefined;
  let cardFirstAnswered = false;
  const observedDecisions: { id: number; state: string; choice: number }[] = [];
  const terminalPosts: string[] = [];
  if (interactiveHandoff) {
    mkdirSync(terminalDir, { recursive: true });
    const cert = join(terminalDir, "cert.pem"),
      key = join(terminalDir, "key.pem");
    assert.equal(
      spawnSync(
        "/usr/bin/openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-keyout",
          key,
          "-out",
          cert,
          "-days",
          "1",
          "-subj",
          "/CN=localhost",
          "-addext",
          "subjectAltName=IP:127.0.0.1",
        ],
        { stdio: "ignore" },
      ).status,
      0,
    );
    assert.ok(address && typeof address !== "string");
    const hubPort = address.port;
    proxy = createHttpsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (incoming, outgoing) => {
      if (cardFirstAnswered && incoming.method === "POST") terminalPosts.push(incoming.url ?? "");
      const upstream = request(
        {
          hostname: "127.0.0.1",
          port: hubPort,
          method: incoming.method,
          path: incoming.url,
          headers: incoming.headers,
        },
        (response) => {
          if (cardFirstAnswered && incoming.url?.endsWith("/why")) {
            let body = "";
            response.on("data", (chunk) => (body += chunk));
            response.on("end", () => {
              for (const fact of JSON.parse(body))
                for (const change of fact.changes)
                  if (change.table === "cards" && change.row) observedDecisions.push(change.row);
            });
          }
          outgoing.writeHead(response.statusCode ?? 500, response.headers);
          response.pipe(outgoing);
        },
      );
      incoming.pipe(upstream);
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const proxyAddress = proxy.address();
    assert.ok(proxyAddress && typeof proxyAddress !== "string");
    const ownerConfig = join(terminalDir, "owner.json"),
      ownerKeyPath = join(terminalDir, "owner.key");
    writeFileSync(ownerKeyPath, ownerKey, { mode: 0o600 });
    writeFileSync(
      ownerConfig,
      JSON.stringify({
        hubUrl: `https://127.0.0.1:${proxyAddress.port}`,
        ownerKeyFile: ownerKeyPath,
        screenshotReader: screenshotReader.reader,
        designVerifier: [process.execPath, "-e", "process.stdout.write('fixture-revision')", "--"],
      }),
      { mode: 0o600 },
    );
    const driver = join(terminalDir, "driver.py"),
      output = join(terminalDir, "terminal.log"),
      go = join(terminalDir, "go");
    writeFileSync(
      driver,
      `import os,pty,sys,fcntl,termios,select\nm,s=pty.openpty()\npid=os.fork()\nif pid==0:\n os.setsid(); fcntl.ioctl(s,termios.TIOCSCTTY,0); os.dup2(s,0); os.dup2(s,1); os.dup2(s,2); os.close(m); os.close(s); os.environ['ISSUE_TRACKER_OWNER_CONFIRM_CONFIG']=sys.argv[2]; os.environ['NODE_EXTRA_CA_CERTS']=sys.argv[3]; os.execl('/bin/sh','sh','-c','exec '+sys.argv[1])\nos.close(s); sent=False; seen=b''\nwhile True:\n r,_,_=select.select([m],[],[],0.05)\n if r:\n  try: data=os.read(m,4096)\n  except OSError: break\n  if not data: break\n  seen+=data\n  with open(sys.argv[4],'ab') as f: f.write(data)\n if not sent and b'/approve' in seen and os.path.exists(sys.argv[5]):\n  command=open(sys.argv[5]).read() or '/approve'; os.unlink(sys.argv[5]); os.write(m,(command+'\\n').encode()); open(sys.argv[5]+'.sent','w').close(); sent=True\nos.waitpid(pid,0); open(sys.argv[5]+'.done','w').close()\n`,
    );
    writeFileSync(`${cmuxState}.pty-fixture`, JSON.stringify({ driver, config: ownerConfig, cert, output, go }));
    writeFileSync(`${cmuxState}.pty-development`, "");
    config.interactiveDevelopment = true;
    writeFileSync(`${cmuxState}.async-fixture`, "");
  }
  try {
    if (installState === "writeback") {
      await source.event({ id: "other-recovery", type: "issue.ready", subject: "SHOT-OTHER", summary: "ready" });
      const job = hub.claimNext("receiver", "other-recovery", Date.now());
      assert.ok(job);
      assert.equal(job.context.events[0].subject, "SHOT-OTHER");
      hub.finish(job.run, job.token, {
        outcome: "done",
        ask: [{ title: "请核对工作项和访问权限", text: "另一事项等待恢复", options: ["已恢复，继续", "稍后再说"] }],
      });
      const cards = hub.all<{ id: number }>("SELECT id FROM cards WHERE run_id=?", [job.run]);
      assert.equal(cards.length, 1);
      foreignRecovery = cards[0].id;
    }
    writeFileSync(
      pi,
      originalPi.replaceAll(
        "process.argv.includes('/ship-logic')",
        "process.argv.some(arg => arg.startsWith('/ship-logic'))",
      ),
    );
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(configPath, JSON.stringify({ ...config, frontendSkill: "/ship-logic-frontend" }));
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：头像\n验收项：显示头像\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
    );
    writeFileSync(developmentEdit, "frontend screenshot edit");
    writeFileSync(
      developmentOutput,
      `请验收截图\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-screenshot", title: "验收截图", text: "请查看截图", options: ["通过", "修改"], about: "screenshot.png" }] })}\n\`\`\``,
    );
    await source.event({
      id: `screenshot-${id}`,
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
    });
    const waitCard = async (title: string) => {
      for (let i = 0; i < 200; i++) {
        await worker.tick();
        const card = (await owner.state()).cards.find(
          (entry: { title: string; state: string }) => entry.title === title && entry.state === "open",
        );
        if (card && worker.entries().length === 0) return card;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`missing card ${title}`);
    };
    const agreement = await waitCard(title);
    const worktree = join(home, `hasaki-worktree-${id}-avatar`);
    writeFileSync(join(worktree, "screenshot.png"), Buffer.from("89504e470d0a1a0a", "hex"));
    const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    await approveAgreement(agreement, true);
    const invalidImage = await waitCard("请核对工作项和访问权限");
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    writeFileSync(
      join(worktree, "screenshot.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    await owner.answer(invalidImage.id, { choice: 0 });
    const screenshot = await waitCard("验收截图");
    if (interactiveHandoff) {
      const state = join(repo, ".git", "issue-tracker-workspaces");
      const launches = readdirSync(state).filter((name) => name.endsWith(".development-launch.json"));
      const matching = launches
        .map((name) => join(state, name))
        .filter((path) => JSON.parse(readFileSync(path, "utf8")).identity.itemId === id);
      const launch = matching.find((path) => existsSync(`${path}.owner-card`));
      assert.ok(launch);
      const ownerCard = JSON.parse(readFileSync(`${launch}.owner-card`, "utf8"));
      assert.equal(
        ownerCard.run,
        hub.all<{ run_id: number }>("SELECT run_id FROM cards WHERE id=?", [screenshot.id])[0].run_id,
      );
      const savedCard = hub.all<{ about: string; title: string; options: string }>(
        "SELECT about, title, options FROM cards WHERE id=?",
        [screenshot.id],
      )[0];
      assert.equal(ownerCard.about, savedCard.about);
      const output = join(terminalDir, "terminal.log");
      for (let i = 0; i < 300; i++) {
        if (existsSync(output) && readFileSync(output, "utf8").includes("输入 /approve")) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const terminal = readFileSync(output, "utf8");
      assert.ok(
        terminal.replace(/\r/g, "").includes(screenshot.text),
        `B must display the exact screenshot card text: ${JSON.stringify({ terminal, card: screenshot.text })}`,
      );
      assert.match(terminal, /输入 \/approve/);
      let winningCardId = screenshot.id;
      if (installState === "redo-handoff") {
        const revised = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/wHwAEAQH/cetH5QAAAABJRU5ErkJggg==",
          "base64",
        );
        const oldImage = readFileSync(join(worktree, "screenshot.png"));
        assert.notDeepEqual(revised, oldImage);
        writeFileSync(`${cmuxState}.redo-image`, revised);
        const cardsBeforeRedo = hub.all<{ id: number }>("SELECT id FROM cards WHERE title=? ORDER BY id", ["验收截图"]);
        const cmuxBeforeRedo = JSON.parse(readFileSync(cmuxState, "utf8"));
        assert.equal(cmuxBeforeRedo.ptySurface, true);
        const callsBeforeRedo: string[][] = cmuxBeforeRedo.calls;
        const originalRespawn = callsBeforeRedo.find(
          (args) => args.includes("respawn-pane") && args.includes("surface-2"),
        );
        assert.ok(originalRespawn);
        writeFileSync(join(terminalDir, "go"), "/redo");
        for (let i = 0; i < 300; i++) {
          if (
            !(await owner.state()).cards.some(
              (card: { id: number; state: string }) => card.id === screenshot.id && card.state === "open",
            )
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(hub.all<{ choice: number }>("SELECT choice FROM cards WHERE id=?", [screenshot.id])[0].choice, 1);
        assert.equal((await owner.answer(screenshot.id, { choice: 0 })).changed, false);
        assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
        assert.deepEqual(
          hub.all<{ id: number }>("SELECT id FROM cards WHERE title=? ORDER BY id", ["验收截图"]),
          cardsBeforeRedo,
        );
        const second = await waitCard("验收截图");
        winningCardId = second.id;
        const redoCalls: string[][] = JSON.parse(readFileSync(cmuxState, "utf8")).calls.slice(callsBeforeRedo.length);
        assert.equal(redoCalls.filter((args) => args.includes("new-surface")).length, 0);
        const respawns = redoCalls.filter((args) => args.includes("respawn-pane"));
        assert.equal(respawns.length, 1);
        for (const flag of ["--window", "--workspace", "--surface"]) {
          assert.equal(respawns[0][respawns[0].indexOf(flag) + 1], originalRespawn[originalRespawn.indexOf(flag) + 1]);
        }
        assert.equal(respawns[0][respawns[0].indexOf("--surface") + 1], "surface-2");
        assert.notEqual(second.id, screenshot.id, readFileSync(output, "utf8"));
        assert.match(second.text, new RegExp(createHash("sha256").update(revised).digest("hex")));
        assert.equal((await owner.answer(screenshot.id, { choice: 0 })).changed, false);
        assert.deepEqual(readFileSync(join(worktree, "screenshot.png")), revised);
        assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
        const sessions = readFileSync(piLog, "utf8")
          .trim()
          .split("\n")
          .map((line: string) => JSON.parse(line))
          .filter((args: string[]) => args.includes("/ship-logic-frontend"));
        assert.ok(sessions.length >= 2);
        const sessionId = sessions.at(-1)[sessions.at(-1).indexOf("--session-id") + 1];
        assert.ok(sessions.at(-1).includes("--session-id") && sessions.at(-2).includes("--session-id"));
        assert.ok(typeof sessionId === "string" && sessionId.length > 0 && !sessionId.startsWith("--"));
        assert.equal(sessionId, sessions.at(-2)[sessions.at(-2).indexOf("--session-id") + 1]);
        rmSync(`${cmuxState}.redo-image`);
        for (let i = 0; i < 300; i++) {
          if ((readFileSync(output, "utf8").match(/输入 \/approve/g) ?? []).length >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok((readFileSync(output, "utf8").match(/输入 \/approve/g) ?? []).length >= 2);
      }
      writeFileSync(developmentOutput, "已完成开发");
      rmSync(checkLog, { force: true });
      if (installState === "card-first-handoff") {
        assert.equal((await owner.answer(screenshot.id, { choice: 0 })).changed, true);
        assert.equal(hub.all<{ choice: number }>("SELECT choice FROM cards WHERE id=?", [screenshot.id])[0].choice, 0);
        cardFirstAnswered = true;
      }
      if (installState !== "card-first-handoff") writeFileSync(join(terminalDir, "go"), "");
      if (installState === "card-first-handoff") {
        // This checks adoption and exit, not consumption of a later terminal command.
        for (let i = 0; i < 300 && !existsSync(join(terminalDir, "go.done")); i++)
          await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(existsSync(join(terminalDir, "go.done")), "terminal must exit after observing the card decision");
        assert.ok(
          observedDecisions.some((card) => card.id === screenshot.id && card.state !== "open" && card.choice === 0),
        );
        assert.deepEqual(terminalPosts, []);
      }
      for (let i = 0; i < 400; i++) {
        await worker.tick();
        if (
          existsSync(progressLog) &&
          readFileSync(progressLog, "utf8").includes(`本地提交：`) &&
          worker.entries().length === 0
        ) {
          const writes = readFileSync(progressLog, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
            .filter((entry) => entry.data.target.id === id && entry.data.activity.content.startsWith("本地提交："));
          if (writes.length) break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal((await owner.answer(winningCardId, { choice: 0 })).changed, false);
      await drain();
      const itemRuns = (await owner.state()).runs.filter((run: { events: { subject: string }[] }) =>
        run.events.some((event) => event.subject === id),
      );
      assert.ok(itemRuns.length > 0);
      assert.deepEqual(
        itemRuns.filter((run: { state: string }) => !["done", "nothing", "cancelled"].includes(run.state)),
        [],
        "the item has no work left at the hub after replay",
      );
      const developmentLaunches = readFileSync(itemLaunchLog)
        .subarray(itemLaunchOffset)
        .toString("utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.phase === "development");
      assert.deepEqual(
        developmentLaunches.map((entry) => entry.cwd),
        Array(installState === "redo-handoff" ? 4 : 3).fill(realpathSync(worktree)),
      );
      const writes = readFileSync(progressLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.data.target.id === id && entry.data.activity.content.startsWith("本地提交："));
      assert.equal(writes.length, 1, readFileSync(output, "utf8"));
      const after = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      assert.equal(
        execFileSync("git", ["rev-list", "--count", `${before}..${after}`], { cwd: worktree, encoding: "utf8" }).trim(),
        "1",
      );
      assert.equal(readFileSync(checkLog, "utf8"), "passed");
      assert.ok(writes[0].data.activity.content.startsWith(`本地提交：${after}\n`));
      if (installState === "card-first-handoff")
        assert.equal(hub.all<{ choice: number }>("SELECT choice FROM cards WHERE id=?", [screenshot.id])[0].choice, 0);
      return;
    }
    const revisionFile = join(home, `design-revision-${id}`);
    if (installState === "design-partial" || installState === "writeback" || installState === "installed-writeback") {
      writeFileSync(revisionFile, "fixture-revision");
      const currentConfig = JSON.parse(readFileSync(configPath, "utf8"));
      currentConfig.designVerifier = [
        process.execPath,
        "-e",
        `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(revisionFile)}))`,
        "--",
      ];
      writeFileSync(configPath, JSON.stringify(currentConfig));
    }
    const activities = () =>
      readFileSync(progressLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.data.target.id === id);
    const assertAgreementOnly = () => {
      const writes = activities();
      assert.equal(writes.length, 1);
      assert.match(writes[0].data.activity.content, /^需求已确认/);
    };
    assertAgreementOnly();
    assert.match(screenshot.text, /截图/);
    assert.match(screenshot.text, /(?:\/|file:).*\.png/);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    const calls = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
    assert.ok(calls.some((args: string[]) => args.includes("notify") && args.includes("surface-2")));
    await owner.answer(screenshot.id, { choice: 1 });
    const second = await waitCard("验收截图");
    assert.notEqual(second.id, screenshot.id);
    assertAgreementOnly();
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    const sessions = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line: string) => JSON.parse(line))
      .filter((args: string[]) => args.includes("/ship-logic-frontend"));
    const latestSession = sessions.at(-1);
    const previousSession = sessions.at(-2);
    assert.ok(latestSession && previousSession, `expected two frontend launches after card ${screenshot.id}`);
    assert.equal(
      latestSession[latestSession.indexOf("--session-id") + 1],
      previousSession[previousSession.indexOf("--session-id") + 1],
    );
    writeFileSync(join(worktree, "file"), "changed after screenshot");
    await owner.answer(second.id, { choice: 0 });
    const replacement = await waitCard("验收截图");
    assert.notEqual(replacement.id, second.id);
    assertAgreementOnly();
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    writeFileSync(developmentOutput, "已完成开发");
    if (installState === "hidden-ita" || installState === "hidden-gitlink") {
      const git = (...args: string[]) => execFileSync(realGit, args, { cwd: worktree, encoding: "utf8" }).trim();
      if (installState === "hidden-ita") git("add", "-N", "screenshot.png");
      else {
        git("config", "diff.ignoreSubmodules", "all");
        git("update-index", "--add", "--cacheinfo", `160000,${before},hidden-submodule`);
      }
      const indexPath = git("rev-parse", "--path-format=absolute", "--git-path", "index");
      const index = readFileSync(indexPath);
      await owner.answer(replacement.id, { choice: 0 });
      await waitCard("请核对工作项和访问权限");
      assert.equal(git("rev-parse", "HEAD"), before);
      assert.deepEqual(readFileSync(indexPath), index);
      assertAgreementOnly();
      return;
    }
    if (installState === "late-new" || installState === "late-recovery" || installState === "late-ambiguous") {
      const localGit = (...args: string[]) => execFileSync(realGit, args, { cwd: worktree, encoding: "utf8" }).trim();
      const stateDir = join(repo, ".git", "issue-tracker-workspaces");
      const intents = join(stateDir, "commit-intents");
      let trigger = replacement;
      if (installState !== "late-new") {
        writeFileSync(checkAction, JSON.stringify({ path: trackerDown, value: "down" }));
        await owner.answer(replacement.id, { choice: 0 });
        trigger = await waitCard("请核对工作项和访问权限");
        rmSync(trackerDown);
        rmSync(checkAction, { force: true });
        if (installState === "late-ambiguous") {
          const pending = readdirSync(intents)
            .map((name) => JSON.parse(readFileSync(join(intents, name), "utf8")))
            .find((intent) => intent.itemId === id);
          assert.ok(pending);
          localGit("update-ref", pending.ref, pending.commit, pending.head);
          localGit("update-ref", pending.ref, pending.head, pending.commit);
        }
      }
      const counter = join(home, `late-design-count-${id}`);
      writeFileSync(counter, "0");
      const currentConfig = JSON.parse(readFileSync(configPath, "utf8"));
      const intentState = join(home, `late-design-intent-${id}`);
      currentConfig.designVerifier = [
        process.execPath,
        "-e",
        `const fs=require('node:fs'); const p=${JSON.stringify(counter)}; const n=Number(fs.readFileSync(p))+1; fs.writeFileSync(p,String(n)); if(n===3) { const d=${JSON.stringify(intents)}; const f=fs.readdirSync(d).map(x=>JSON.parse(fs.readFileSync(d+'/'+x))).find(x=>x.itemId===${JSON.stringify(id)}); fs.writeFileSync(${JSON.stringify(intentState)},f.installState); } process.stdout.write(n >= 3 ? 'fixture-revision-2' : 'fixture-revision')`,
        "--",
      ];
      writeFileSync(configPath, JSON.stringify(currentConfig));
      const index = localGit("write-tree");
      const calls = readFileSync(piLog, "utf8")
        .trim()
        .split("\n")
        .map((line: string) => JSON.parse(line));
      const alignment = calls.find((args: string[]) => args.includes(`${id} · 需求对齐`));
      await owner.answer(trigger.id, { choice: 0 });
      const blocked = await waitCard("请核对工作项和访问权限");
      assert.match(blocked.text, installState === "late-ambiguous" ? /无法确认先前的提交是否曾经安装/ : /设计/);
      assert.equal(readFileSync(counter, "utf8"), "3");
      assert.equal(readFileSync(intentState, "utf8"), "unattempted");
      assert.equal(localGit("rev-parse", "HEAD"), before);
      assert.equal(localGit("write-tree"), index);
      assertAgreementOnly();
      const pending = readdirSync(intents).some(
        (name) => JSON.parse(readFileSync(join(intents, name), "utf8")).itemId === id,
      );
      if (installState === "late-ambiguous") {
        assert.ok(pending);
        return;
      }
      assert.ok(!pending);
      writeFileSync(
        developmentOutput,
        `请验收截图\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-screenshot", title: "验收截图", text: "请查看截图", options: ["通过", "修改"], about: "screenshot.png" }] })}\n\`\`\``,
      );
      await owner.answer(blocked.id, { choice: 0 });
      const renewed = await waitCard(title);
      const resumed = readFileSync(piLog, "utf8")
        .trim()
        .split("\n")
        .map((line: string) => JSON.parse(line))
        .at(-1);
      assert.equal(resumed[resumed.indexOf("--session-id") + 1], alignment[alignment.indexOf("--session-id") + 1]);
      const confirmation = await approveAgreement(renewed, true, undefined, "fixture-revision-2");
      assert.match(confirmation.text, /fixture-revision-2/);
      const fresh = await waitCard("验收截图");
      assert.notEqual(fresh.id, replacement.id);
      assert.equal(localGit("rev-parse", "HEAD"), before);
      assert.equal(localGit("write-tree"), index);
      const writes = activities();
      assert.equal(writes.length, 2);
      assert.match(writes[1].data.activity.content, /设计版本变化：fixture-revision → fixture-revision-2/);
      assert.notEqual(writes[0].metadata.idempotencyKey, writes[1].metadata.idempotencyKey);
      return;
    }
    writeFileSync(checkAction, JSON.stringify({ path: trackerDown, value: "down" }));
    await owner.answer(replacement.id, { choice: 0 });
    const outage = await waitCard("请核对工作项和访问权限");
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    rmSync(trackerDown);
    rmSync(checkAction, { force: true });
    const intentDir = join(repo, ".git", "issue-tracker-workspaces", "commit-intents");
    const pendingPath = readdirSync(intentDir)
      .map((name) => join(intentDir, name))
      .find((path) => JSON.parse(readFileSync(path, "utf8")).itemId === next.id);
    assert.ok(pendingPath);
    const pending = JSON.parse(readFileSync(pendingPath, "utf8"));
    assertAgreementOnly();
    assert.equal(pending.installed, undefined);
    if (installState === "attempted-split") {
      assert.equal(pending.installState, "unattempted");
      const attempted = JSON.stringify({ ...pending, installState: "attempted" });
      writeFileSync(pendingPath, attempted);
      const child = { ...item, id: `${id}-split`, rootId: id, parentId: id, ownerId: null, type: "TASK" };
      writeFileSync(itemPath, JSON.stringify({ ...next, treeVersion: 2, children: [child] }));
      writeFileSync(join(worktree, "file"), "changed after screenshot approval");
      const git = (...args: string[]) => execFileSync(realGit, args, { cwd: worktree, encoding: "utf8" }).trim();
      const indexPath = git("rev-parse", "--path-format=absolute", "--git-path", "index");
      const index = readFileSync(indexPath);
      await owner.answer(outage.id, { choice: 0 });
      const blocked = await waitCard("请核对工作项和访问权限");
      assert.notEqual(blocked.id, outage.id);
      assert.ok(existsSync(pendingPath), "split recovery must retain the attempted journal");
      assert.equal(readFileSync(pendingPath, "utf8"), attempted);
      assert.equal(git("rev-parse", pending.ref), before);
      assert.deepEqual(readFileSync(indexPath), index);
      assertAgreementOnly();
      await owner.resolve(blocked.id, "测试结束");
      return;
    }
    if (installState === "foreign-lock") {
      const localGit = (...args: string[]) => execFileSync(realGit, args, { cwd: worktree, encoding: "utf8" }).trim();
      const index = localGit("rev-parse", "--path-format=absolute", "--git-path", "index");
      writeFileSync(lockMarker, `${index}.lock`);
      await owner.answer(outage.id, { choice: 0 });
      const blocked = await waitCard("请核对工作项和访问权限");
      assert.equal(localGit("rev-parse", pending.ref), before);
      assert.equal(readFileSync(`${index}.lock`, "utf8"), "foreign");
      assert.equal(JSON.parse(readFileSync(pendingPath, "utf8")).installState, "unattempted");
      rmSync(`${index}.lock`);
      await owner.answer(blocked.id, { choice: 0 });
      for (let i = 0; i < 250; i++) {
        await worker.tick();
        if (activities().length === 2 && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(localGit("rev-parse", pending.ref), pending.commit);
      assert.equal(activities().length, 2);
      return;
    }
    if (
      installState === "rewind-drift" ||
      installState === "stopped-partial" ||
      installState === "writeback" ||
      installState === "installed-writeback" ||
      installState === "installed-staged-writeback" ||
      installState === "legacy-partial" ||
      installState === "legacy-index" ||
      installState === "design-partial"
    ) {
      const localGit = (...args: string[]) => execFileSync(realGit, args, { cwd: worktree, encoding: "utf8" }).trim();
      const commit = pending.commit;
      writeFileSync(recoveryMarker, "1");
      await owner.answer(outage.id, { choice: 0 });
      const partial = await waitCard("请核对工作项和访问权限");
      assert.notEqual(partial.id, outage.id);
      assert.equal(localGit("rev-parse", "HEAD"), commit);
      assert.equal(localGit("write-tree"), localGit("rev-parse", `${before}^{tree}`));
      assert.equal(JSON.parse(readFileSync(pendingPath, "utf8")).installed, undefined);
      assertAgreementOnly();
      if (installState === "rewind-drift") {
        const journal = readFileSync(pendingPath, "utf8");
        const index = localGit("write-tree");
        writeFileSync(rewindMarker, JSON.stringify(pending));
        await owner.answer(partial.id, { choice: 0 });
        await waitCard("请核对工作项和访问权限");
        assert.equal(existsSync(rewindMarker), false);
        assert.equal(localGit("rev-parse", pending.ref), pending.head);
        assert.equal(localGit("write-tree"), index);
        assert.equal(readFileSync(pendingPath, "utf8"), journal);
        assertAgreementOnly();
        return;
      }
      if (installState === "stopped-partial") {
        const stateDir = join(repo, ".git", "issue-tracker-workspaces");
        const marker = join(stateDir, `${createHash("sha256").update(id).digest("hex")}.stopped.json`);
        const stopped = JSON.stringify({ id, title, verified: true });
        writeFileSync(marker, stopped);
        const progress = readFileSync(progressLog, "utf8");
        const launches = readFileSync(launchLog, "utf8");
        const journal = readFileSync(pendingPath, "utf8");
        const reflog = localGit("reflog", "show", "--format=%H", pending.ref);
        await owner.answer(partial.id, { choice: 0 });
        const job = hub.claimNext("receiver", `stopped-probe-${id}`, Date.now());
        assert.ok(job);
        const context = join(home, `stopped-probe-${id}.json`);
        writeFileSync(context, JSON.stringify(job.context));
        const receiver = join(
          dirname(fileURLToPath(import.meta.url)),
          "../examples/recipes/issue-tracker/receive-run.ts",
        );
        const index = localGit("rev-parse", "--path-format=absolute", "--git-path", "index");
        const preimage = readFileSync(index);
        const cmuxBefore = readFileSync(cmuxState, "utf8");
        const ownerPath = join(
          stateDir,
          `owner-${createHash("sha256").update(pending.ref.slice("refs/heads/feature/jy/".length)).digest("hex")}`,
        );
        const ownerBefore = readFileSync(ownerPath, "utf8");
        for (const scenario of ["owner", "digest", "lock"]) {
          if (scenario === "owner") writeFileSync(ownerPath, "foreign");
          else if (scenario === "digest") localGit("update-index", "--index-version", "4");
          else writeFileSync(`${index}.lock`, "foreign");
          const refused = spawnSync(process.execPath, [receiver], {
            cwd: repo,
            env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context, AGENT_AUTOLOOP_RUN: String(job.run) },
            encoding: "utf8",
          });
          assert.match(refused.stdout, /工作项已停止/);
          assert.doesNotMatch(refused.stdout, /请核对工作项和访问权限/);
          const receipt = resultFrom(readMessage(refused.stdout), {});
          assert.equal(receipt.problem, undefined);
          assert.deepEqual(receipt.result.ask ?? [], []);
          assert.deepEqual(receipt.result.notice ?? [], []);
          assert.equal(readFileSync(cmuxState, "utf8"), cmuxBefore);
          assert.equal(readFileSync(progressLog, "utf8"), progress);
          assert.equal(readFileSync(pendingPath, "utf8"), journal);
          if (scenario === "owner") writeFileSync(ownerPath, ownerBefore);
          if (scenario === "lock") {
            assert.equal(readFileSync(`${index}.lock`, "utf8"), "foreign");
            rmSync(`${index}.lock`);
          }
          writeFileSync(index, preimage);
        }
        const repaired = spawnSync(process.execPath, [receiver], {
          cwd: repo,
          env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context, AGENT_AUTOLOOP_RUN: String(job.run) },
          encoding: "utf8",
        });
        assert.equal(repaired.status, 0, repaired.stderr);
        hub.finish(job.run, job.token, { outcome: "done" });
        assert.equal(localGit("write-tree"), localGit("rev-parse", `${commit}^{tree}`));
        assert.equal(localGit("rev-parse", pending.ref), commit);
        assert.equal(localGit("reflog", "show", "--format=%H", pending.ref), reflog);
        assert.equal(readFileSync(marker, "utf8"), stopped);
        assert.equal(readFileSync(pendingPath, "utf8"), journal);
        assert.equal(readFileSync(progressLog, "utf8"), progress);
        assert.equal(readFileSync(launchLog, "utf8"), launches);
        return;
      }
      if (installState === "installed-writeback" || installState === "installed-staged-writeback") {
        localGit("read-tree", commit);
        writeFileSync(revisionFile, "fixture-revision-2");
        if (installState === "installed-writeback") {
          const updatedItem = JSON.parse(readFileSync(itemPath, "utf8"));
          writeFileSync(itemPath, JSON.stringify({ ...updatedItem, description: "安装后新增的实质需求" }));
        }
        const installedIndex = localGit("write-tree");
        const installedRef = localGit("rev-parse", "HEAD");
        const installedObjects = localGit(
          "cat-file",
          "--batch-all-objects",
          "--batch-check=%(objectname) %(objecttype)",
        );
        const journal = JSON.parse(readFileSync(pendingPath, "utf8"));
        assert.equal(journal.installed, undefined);
        assert.deepEqual(
          proveLocalCommitInstall({
            cwd: worktree,
            stateDirectory: join(repo, ".git", "issue-tracker-workspaces"),
            intent: journal,
          }),
          { kind: "installed" },
        );
        const progressBefore = readFileSync(progressLog, "utf8");
        const launches = readFileSync(launchLog, "utf8");
        if (installState === "installed-staged-writeback") writeFileSync(join(home, "lose-progress"), "commit");
        await owner.answer(partial.id, { choice: 0 });
        const deadline = Date.now() + 15_000;
        let lastRuns: unknown;
        while (Date.now() < deadline) {
          await worker.tick();
          lastRuns = (await owner.state()).runs.slice(0, 3);
          if (
            activities()[1]?.data.activity.content.startsWith(`本地提交：${commit}\n`) &&
            worker.entries().length === 0
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const writes = activities();
        assert.equal(
          writes.length,
          2,
          `expected one commit writeback for card ${partial.id}: ${JSON.stringify(lastRuns)}`,
        );
        assert.equal(writes[1].data.target.id, id);
        assert.match(writes[1].data.activity.content, new RegExp(`^本地提交：${commit}\n`));
        assert.ok(readFileSync(progressLog, "utf8").startsWith(progressBefore));
        assert.equal(localGit("rev-parse", "HEAD"), installedRef);
        assert.equal(localGit("write-tree"), installedIndex);
        assert.equal(
          localGit("cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)"),
          installedObjects,
          "replaying installed writeback must not create Git objects",
        );
        assert.equal(JSON.parse(readFileSync(pendingPath, "utf8")).installed, commit);
        assert.equal(readFileSync(launchLog, "utf8"), launches);
        if (installState === "installed-staged-writeback") {
          const committed = activities()[1];
          const committedContent = committed.data.activity.content;
          const ledgerPath = join(home, "progress-ledger.json");
          assert.match(committedContent, new RegExp(`^本地提交：${commit}\\n`));
          writeFileSync(join(worktree, "file"), "staged edit after installed checkpoint");
          localGit("add", "file");
          const stagedIndex = localGit("write-tree");
          const stagedIndexPath = execFileSync(
            realGit,
            ["rev-parse", "--path-format=absolute", "--git-path", "index"],
            {
              cwd: worktree,
              encoding: "utf8",
            },
          ).trim();
          const stagedIndexBytes = readFileSync(stagedIndexPath);
          const installedBranch = localGit("rev-parse", pending.ref);
          const stagedLaunches = readFileSync(launchLog, "utf8");
          const retry = await waitCard("请核对工作项和访问权限");
          await owner.answer(retry.id, { choice: 0 });
          for (let i = 0; i < 250; i++) {
            await worker.tick();
            if (activities().length === 3 && worker.entries().length === 0) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          const writes = activities();
          assert.equal(writes.length, 3);
          assert.deepEqual(writes[2], committed);
          assert.notEqual(writes[0].metadata.idempotencyKey, committed.metadata.idempotencyKey);
          assert.deepEqual(
            Object.values<{ data: { target: { id: string } } }>(JSON.parse(readFileSync(ledgerPath, "utf8"))).filter(
              (entry) => entry.data.target.id === id,
            ),
            writes.slice(0, 2),
          );
          assert.deepEqual(readFileSync(stagedIndexPath), stagedIndexBytes);
          assert.equal(localGit("write-tree"), stagedIndex);
          assert.equal(localGit("rev-parse", "HEAD"), installedRef);
          assert.equal(localGit("rev-parse", pending.ref), installedBranch);
          assert.equal(readFileSync(launchLog, "utf8"), stagedLaunches);
        }
        return;
      }
      if (installState === "design-partial") {
        const intentBefore = readFileSync(pendingPath, "utf8");
        const index = localGit("write-tree");
        const work = readFileSync(join(worktree, "file"));
        const launches = readFileSync(launchLog, "utf8");
        writeFileSync(revisionFile, "fixture-revision-2");
        await owner.answer(partial.id, { choice: 0 });
        const blocked = await waitCard("请核对工作项和访问权限");
        assert.match(blocked.text, /分支.*索引/);
        assert.match(blocked.text, /重新.*确认.*截图/);
        assert.equal(localGit("rev-parse", "HEAD"), commit);
        assert.equal(localGit("write-tree"), index);
        assert.deepEqual(readFileSync(join(worktree, "file")), work);
        assert.equal(readFileSync(pendingPath, "utf8"), intentBefore);
        assert.equal(readFileSync(launchLog, "utf8"), launches);
        assertAgreementOnly();
        const reconcile = join(
          dirname(fileURLToPath(import.meta.url)),
          "../examples/recipes/issue-tracker/reconcile-commit.ts",
        );
        const key = pendingPath
          .split("/")
          .at(-1)!
          .replace(/\.json$/, "");
        const invoke = () => spawnSync(process.execPath, [reconcile, key], { cwd: repo, encoding: "utf8" });
        assert.notEqual(invoke().status, 0, "advanced branch cannot be reconciled");
        localGit("update-ref", pending.ref, pending.head, pending.commit);
        localGit("read-tree", pending.commit);
        assert.notEqual(invoke().status, 0, "unexpected index cannot be reconciled");
        localGit("read-tree", pending.head);
        writeFileSync(pendingPath, JSON.stringify({ ...JSON.parse(intentBefore), installed: pending.commit }));
        assert.notEqual(invoke().status, 0, "installed intent cannot be reconciled");
        writeFileSync(pendingPath, intentBefore);
        const result = invoke();
        assert.equal(result.status, 0, result.stderr);
        assert.equal(
          readFileSync(join(intentDir, "..", "commit-intents-invalidated", `${key}.json`), "utf8"),
          intentBefore,
        );
        assert.equal(localGit("rev-parse", "HEAD"), before);
        assert.equal(localGit("write-tree"), index);
        assert.deepEqual(readFileSync(join(worktree, "file")), work);
        writeFileSync(
          developmentOutput,
          `请验收截图\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-screenshot", title: "验收截图", text: "请查看截图", options: ["通过", "修改"], about: "screenshot.png" }] })}\n\`\`\``,
        );
        const alignment = readFileSync(piLog, "utf8")
          .trim()
          .split("\n")
          .map((line: string) => JSON.parse(line))
          .find((args: string[]) => args.includes(`${id} · 需求对齐`));
        await owner.answer(blocked.id, { choice: 0 });
        const renewed = await waitCard(title);
        const resumed = readFileSync(piLog, "utf8")
          .trim()
          .split("\n")
          .map((line: string) => JSON.parse(line))
          .at(-1);
        assert.equal(resumed[resumed.indexOf("--session-id") + 1], alignment[alignment.indexOf("--session-id") + 1]);
        await approveAgreement(renewed, true, undefined, "fixture-revision-2");
        const fresh = await waitCard("验收截图");
        assert.notEqual(fresh.id, replacement.id);
        const writes = activities();
        assert.equal(writes.length, 2);
        assert.match(writes[1].data.activity.content, /设计版本变化：fixture-revision → fixture-revision-2/);
        assert.notEqual(writes[0].metadata.idempotencyKey, writes[1].metadata.idempotencyKey);
        return;
      }
      if (installState === "legacy-index") {
        const journal = JSON.parse(readFileSync(pendingPath, "utf8"));
        delete journal.indexDigest;
        writeFileSync(pendingPath, JSON.stringify(journal));
        const index = localGit("write-tree");
        await owner.answer(partial.id, { choice: 0 });
        await waitCard("请核对工作项和访问权限");
        assert.equal(localGit("rev-parse", "HEAD"), commit);
        assert.equal(localGit("write-tree"), index);
        assert.equal(readFileSync(pendingPath, "utf8"), JSON.stringify(journal));
        assertAgreementOnly();
        return;
      }
      if (installState === "legacy-partial") {
        makeLegacyApproval(id, true);
        const index = localGit("write-tree");
        const launches = readFileSync(launchLog, "utf8");
        await owner.answer(partial.id, { choice: 0 });
        const blocked = await waitCard("请核对工作项和访问权限");
        assert.notEqual(blocked.id, partial.id);
        assert.equal(localGit("rev-parse", "HEAD"), commit);
        assert.equal(localGit("write-tree"), index);
        assert.equal(readFileSync(launchLog, "utf8"), launches);
        assertAgreementOnly();
        assert.equal(JSON.parse(readFileSync(pendingPath, "utf8")).installed, undefined);
        return;
      }
      writeFileSync(join(home, "lose-progress"), "commit");
      await owner.answer(partial.id, { choice: 0 });
      const retry = await waitCard("请核对工作项和访问权限");
      assert.notEqual(retry.id, partial.id);
      assert.equal(localGit("rev-parse", "HEAD"), commit);
      assert.equal(localGit("write-tree"), localGit("rev-parse", `${commit}^{tree}`));
      assert.equal(JSON.parse(readFileSync(pendingPath, "utf8")).installed, commit);
      assert.equal(activities().length, 2);
      assert.ok(activities()[1].data.activity.content.startsWith(`本地提交：${commit}\n`));
      writeFileSync(join(worktree, "file"), "later edit after screenshot approval");
      localGit("add", "file");
      const index = localGit("write-tree");
      const launches = readFileSync(launchLog, "utf8");
      writeFileSync(revisionFile, "fixture-revision-2");
      await owner.answer(retry.id, { choice: 0 });
      for (let i = 0; i < 250; i++) {
        await worker.tick();
        if (activities().length === 3 && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const writes = activities();
      assert.equal(writes.length, 3);
      assert.deepEqual(writes[1], writes[2]);
      assert.equal(localGit("rev-parse", "HEAD"), commit);
      assert.equal(localGit("write-tree"), index);
      assert.equal(readFileSync(launchLog, "utf8"), launches);
      return;
    }
    if (installState === "legacy-material") makeLegacyApproval(id, true);
    writeFileSync(
      pendingPath,
      JSON.stringify({
        ...JSON.parse(readFileSync(pendingPath, "utf8")),
        installState:
          installState === "ambiguous" ? "attempted" : installState === "legacy-material" ? undefined : installState,
      }),
    );
    if (installState === "ambiguous") {
      execFileSync(realGit, ["update-ref", pending.ref, pending.commit, pending.head], { cwd: worktree });
      execFileSync(realGit, ["update-ref", pending.ref, pending.head, pending.commit], { cwd: worktree });
    }
    writeFileSync(join(worktree, "file"), "changed after interrupted intent");
    writeFileSync(
      developmentOutput,
      `请验收截图\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-screenshot", title: "验收截图", text: "请查看截图", options: ["通过", "修改"], about: "screenshot.png" }] })}\n\`\`\``,
    );
    const launchesBeforeRecovery = readFileSync(launchLog, "utf8");
    const alignmentCalls = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line: string) => JSON.parse(line));
    const originalAlignment = alignmentCalls.find((args: string[]) => args.includes(`${id} · 需求对齐`));
    const routesDir = join(repo, ".git", "issue-tracker-workspaces", "agreement-routes");
    const routesBeforeRecovery = readdirSync(routesDir).filter((name) => {
      const route = JSON.parse(readFileSync(join(routesDir, name), "utf8"));
      return route.itemId === id && route.kind === "screenshot";
    }).length;
    await owner.answer(outage.id, { choice: 0 });
    if (installState === "legacy-material") {
      const blocked = await waitCard("请核对工作项和访问权限");
      assert.equal(readFileSync(launchLog, "utf8"), launchesBeforeRecovery);
      assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "changed after interrupted intent");
      await owner.answer(blocked.id, { choice: 0 });
      await waitCard(title);
      assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "changed after interrupted intent");
      const newLaunches = readFileSync(launchLog, "utf8").slice(launchesBeforeRecovery.length);
      assert.match(newLaunches, /alignment/);
      assert.doesNotMatch(newLaunches, /development/);
      const calls = readFileSync(piLog, "utf8")
        .trim()
        .split("\n")
        .map((line: string) => JSON.parse(line));
      const resumedAlignment = calls.at(-1);
      assert.equal(
        resumedAlignment[resumedAlignment.indexOf("--session-id") + 1],
        originalAlignment[originalAlignment.indexOf("--session-id") + 1],
      );
      assert.equal(
        readdirSync(routesDir).filter((name) => {
          const route = JSON.parse(readFileSync(join(routesDir, name), "utf8"));
          return route.itemId === id && route.kind === "screenshot";
        }).length,
        routesBeforeRecovery,
      );
      return;
    }
    if (installState === "ambiguous") {
      const blocked = await waitCard("请核对工作项和访问权限");
      assert.match(blocked.text, /无法确认先前的提交是否曾经安装/);
      assert.ok(existsSync(pendingPath));
      assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
      await owner.resolve(blocked.id, "测试结束");
      return;
    }
    const fresh = await waitCard("验收截图");
    assert.notEqual(fresh.id, replacement.id);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    writeFileSync(developmentOutput, `${"长".repeat(600)}已完成开发`);
    writeFileSync(recoveryMarker, "1");
    await owner.answer(fresh.id, { choice: 0 });
    const recovery = await waitCard("请核对工作项和访问权限");
    assert.notEqual(recovery.id, outage.id);
    const interruptedCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    assert.notEqual(interruptedCommit, before);
    const originalFile = readFileSync(join(worktree, "file"));
    writeFileSync(join(worktree, "file"), "changed after installed commit");
    await owner.answer(recovery.id, { choice: 0 });
    const blocked = await waitCard("请核对工作项和访问权限");
    assert.notEqual(blocked.id, recovery.id);
    assert.match(blocked.text, /无法确认先前的提交是否曾经安装/);
    assert.equal(
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(),
      interruptedCommit,
    );
    const intents = join(repo, ".git", "issue-tracker-workspaces", "commit-intents");
    assert.ok(
      readdirSync(intents).some(
        (name) => JSON.parse(readFileSync(join(intents, name), "utf8")).commit === interruptedCommit,
      ),
    );
    writeFileSync(join(worktree, "file"), originalFile);
    await owner.answer(blocked.id, { choice: 0 });
    for (let i = 0; i < 250; i++) {
      await worker.tick();
      if (
        execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim() !== before &&
        worker.entries().length === 0
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(),
      interruptedCommit,
      "recovery must retain the already installed commit",
    );
    const stateDir = join(repo, ".git", "issue-tracker-workspaces");
    const digest = createHash("sha256").update(next.id).digest("hex");
    const current = JSON.parse(readFileSync(join(stateDir, `${digest}.development-current.json`), "utf8"));
    const binding = JSON.parse(
      readFileSync(join(stateDir, "agreements", `${digest}.${current.route.hash}.binding.json`), "utf8"),
    );
    assert.equal(binding.mode, "frontend");
    assert.equal(binding.skill, "/ship-logic-frontend");
    assert.equal(current.entry.session, sessions.at(-1)[sessions.at(-1).indexOf("--session-id") + 1]);
    const receipts = join(stateDir, "receipts");
    assert.ok(
      readdirSync(receipts).some((name) => {
        const text = readFileSync(join(receipts, name), "utf8");
        return text.includes(interruptedCommit) && text.includes("检查通过");
      }),
    );
  } finally {
    if (interactiveHandoff) {
      rmSync(`${cmuxState}.redo-image`, { force: true });
      if (existsSync(`${cmuxState}.pty-pid`)) {
        try {
          process.kill(-Number(readFileSync(`${cmuxState}.pty-pid`, "utf8")), "SIGKILL");
        } catch {}
      }
      proxy?.closeAllConnections();
      proxy?.close();
      for (const suffix of [".async-fixture", ".pty-fixture", ".pty-development", ".pty-pid"])
        rmSync(`${cmuxState}${suffix}`, { force: true });
      rmSync(terminalDir, { recursive: true, force: true });
      delete config.interactiveDevelopment;
    }
    if (foreignRecovery !== undefined) await owner.resolve(foreignRecovery, "测试结束");
    rmSync(checkAction, { force: true });
    rmSync(trackerDown, { force: true });
    rmSync(recoveryMarker, { force: true });
    rmSync(join(home, "lose-progress"), { force: true });
    rmSync(alignmentOutput, { force: true });
    rmSync(developmentOutput, { force: true });
    rmSync(developmentEdit, { force: true });
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(pi, originalPi);
    for (const { path, content } of logs) {
      if (content) writeFileSync(path, content);
      else rmSync(path, { force: true });
    }
  }
}

test(
  "interactive frontend publishes screenshot to the originating development terminal",
  { skip: process.platform !== "darwin" },
  () => screenshotRecovery("handoff"),
);

test(
  "card-first screenshot approval is observed by the originating terminal",
  { skip: process.platform !== "darwin" },
  () => screenshotRecovery("card-first-handoff"),
);

test(
  "interactive frontend redo consumes the old screenshot and approves the revised screenshot",
  { skip: process.platform !== "darwin" },
  () => screenshotRecovery("redo-handoff"),
);

for (const installState of ["late-new", "late-recovery", "late-ambiguous"] as const)
  test(`late design drift permits fresh approval (${installState})`, () => screenshotRecovery(installState));

test("frontend split recovery preserves an attempted intent with stale screenshot evidence", () =>
  screenshotRecovery("attempted-split"));

test("receiver rejects a rewind after classifying partial repair", () => screenshotRecovery("rewind-drift"));

test("foreign index lock permits a later receiver retry", () => screenshotRecovery("foreign-lock"));

test("snapshot validation rejects hidden intent-to-add staging", () => screenshotRecovery("hidden-ita"));
test("snapshot validation rejects staged gitlinks", () => screenshotRecovery("hidden-gitlink"));

test("stopped partial installation repairs the exact preimage without publishing", () =>
  screenshotRecovery("stopped-partial"));

for (const installState of ["attempted", undefined, "ambiguous"] as const)
  test(`frontend screenshots wait for the human before committing (${installState ?? "legacy"})`, () =>
    screenshotRecovery(installState));

test("snapshot-less frontend recovery returns to alignment before launching development", () =>
  screenshotRecovery("legacy-material"));

test("partial installation without the recorded index preimage remains blocked", () =>
  screenshotRecovery("legacy-index"));

test("snapshot-less partial installation waits for material provenance", () => screenshotRecovery("legacy-partial"));

test("design revision drift during partial installation holds Git state and asks for recovery", () =>
  screenshotRecovery("design-partial"));

test("frontend progress waits for exact screenshot approval and local installation, then replays only writeback", () =>
  screenshotRecovery("writeback"));

test("fully installed markerless recovery skips stale design checks and retries only tracker writeback", () =>
  screenshotRecovery("installed-writeback"));

test("installed checkpoint preserves staged edits across lost commit ACK receiver retry", () =>
  screenshotRecovery("installed-staged-writeback"));
test("distinct accepted agreements retry only their exact pending progress checkpoints before rejecting development", (t) => {
  const fixtureHome = join(home, "distinct-accepted-agreements");
  mkdirSync(fixtureHome, { recursive: true });
  t.after(() => rmSync(fixtureHome, { recursive: true, force: true }));
  const fixtureRepo = join(fixtureHome, "repo");
  execFileSync("git", ["clone", "--quiet", repo, fixtureRepo]);
  execFileSync("git", ["checkout", "-b", "test-distinct-agreements"], { cwd: fixtureRepo });
  const fixtureItemPath = join(fixtureHome, "item.json");
  const fixtureProgressLog = join(fixtureHome, "progress.log");
  const fixtureLedger = join(fixtureHome, "progress-ledger.json");
  const fixtureLaunchLog = join(fixtureHome, "launch.log");
  const fixtureLauncher = join(fixtureHome, "launcher.mjs");
  writeFileSync(
    fixtureLauncher,
    `#!${process.execPath}\nimport {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(fixtureLaunchLog)}, process.argv[2]+'\\n');\n`,
    { mode: 0o700 },
  );
  const fixtureConfig = join(fixtureHome, "receiver.json");
  writeFileSync(
    fixtureConfig,
    JSON.stringify({
      ...JSON.parse(readFileSync(configPath, "utf8")),
      repo: fixtureRepo,
      developmentLauncher: fixtureLauncher,
    }),
  );
  const next = { ...item, id: "ABC-211", rootId: "ABC-211" };
  const stateDir = join(fixtureRepo, ".git", "issue-tracker-workspaces");
  const digest = createHash("sha256").update(next.id).digest("hex");
  const materials = { id: next.id, treeVersion: 1, description: next.description };
  const materialSnapshot = createHash("sha256").update(JSON.stringify(materials)).digest("hex");
  const dispatch = resumeDispatch(
    {
      events: [
        {
          id: "two-accepted-agreements",
          source: "issue-tracker",
          type: "issue.ready",
          detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
        },
      ],
      answers: [],
    },
    join(stateDir, "dispatches"),
  );
  const agreementDir = join(stateDir, "agreements");
  const routesDir = join(stateDir, "agreement-routes");
  mkdirSync(agreementDir, { recursive: true });
  mkdirSync(routesDir, { recursive: true });
  const answers = ["A", "B"].map((label, index) => {
    const agreement = {
      title: `确认${label}方案`,
      text: `范围：${label}\n验收项：${label} 验收\n待验项：无`,
      materialSnapshot,
    };
    const hash = createHash("sha256").update(JSON.stringify(agreement)).digest("hex");
    writeFileSync(join(agreementDir, `${digest}.${hash}.json`), JSON.stringify(agreement));
    const token = createHash("sha256").update(`route-${label}`).digest("hex");
    writeFileSync(
      join(routesDir, `${token}.json`),
      JSON.stringify({
        kind: "agreement",
        hash,
        reference: dispatch.reference,
        itemId: next.id,
        session: alignmentSession(`development:${next.id}:${hash}`),
        title: agreement.title,
        options: [`确认${label}方案`, "继续讨论"],
        materials,
        baseAgreement: null,
      }),
    );
    return {
      card: 210 + index,
      title: agreement.title,
      options: [`确认${label}方案`, "继续讨论"],
      choice: 0,
      about: `${dispatch.reference}\nissue-route:${token}`,
    };
  });
  const contextPath = join(fixtureHome, "context.json");
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const occurrences = ["card:210", "card:211", "card:unrelated"];
  const confirmed = occurrences.map((occurrence) => ({
    occurrence,
    text: `范围：新${occurrence}\n验收项：新${occurrence}\n待验项：无`,
  }));
  const checkpointPath = (occurrence: string) => {
    const occurrenceHash = createHash("sha256").update(occurrence).digest("hex");
    const progressHash = createHash("sha256")
      .update(JSON.stringify([next.id, `realignment:${occurrenceHash}`]))
      .digest("hex");
    return join(stateDir, "progress", `${progressHash}.json`);
  };
  const seedPendingCheckpoint = (entry: (typeof confirmed)[number]) => {
    let attempted = { id: "", key: "", content: "" };
    assert.throws(
      () =>
        publishRealignmentProgress(
          stateDir,
          next.id,
          entry.occurrence,
          "范围：旧\n验收项：旧\n待验项：无",
          entry.text,
          undefined,
          undefined,
          (request) => {
            attempted = request;
            throw new Error("fake Tracker recorded write but lost ACK");
          },
        ),
      /lost ACK/,
    );
    assert.ok(attempted);
    const saved = JSON.parse(readFileSync(checkpointPath(entry.occurrence), "utf8"));
    assert.deepEqual(saved, { request: attempted, acknowledged: false, checkpointKind: "realignment" });
    return { ...saved, request: attempted };
  };
  const [pendingA, pendingB, unrelatedBefore] = confirmed.map(seedPendingCheckpoint);
  writeFileSync(fixtureItemPath, JSON.stringify(next));
  writeFileSync(contextPath, JSON.stringify({ ...dispatch.context, answers, timers: [] }));
  const launcherSelfCheck = spawnSync(fixtureLauncher, ["development"], {
    env: { PATH: process.env.PATH, SHELL: "/bin/sh" },
    encoding: "utf8",
  });
  assert.equal(launcherSelfCheck.status, 0, launcherSelfCheck.stderr);
  assert.equal(readFileSync(fixtureLaunchLog, "utf8"), "development\n");
  const child = spawnSync(process.execPath, [receiver], {
    cwd: fixtureRepo,
    env: {
      ...process.env,
      AGENT_AUTOLOOP_CONTEXT: contextPath,
      AGENT_AUTOLOOP_RUN: "921100",
      ISSUE_TRACKER_RECEIVER_CONFIG: fixtureConfig,
      FAKE_ITEM: fixtureItemPath,
      FAKE_PROGRESS_LOG: fixtureProgressLog,
      FAKE_PROGRESS_LEDGER: fixtureLedger,
    },
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
  assert.match(
    child.stderr,
    /Multiple development agreements/,
    "both authenticated routes must reach ambiguity rejection",
  );
  assert.equal(
    readFileSync(fixtureLaunchLog, "utf8"),
    "development\n",
    "ambiguous agreements must not launch agent B after the sanitized launcher self-check",
  );
  const writes = readFileSync(fixtureProgressLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const { metadata, data } = JSON.parse(line);
      return { id: data.target.id, key: metadata.idempotencyKey, content: data.activity.content };
    });
  assert.deepEqual(writes, [pendingA.request, pendingB.request]);
  for (const [entry, expected] of [
    [confirmed[0], pendingA],
    [confirmed[1], pendingB],
  ] as const) {
    assert.equal(writes.filter((write: { key: string }) => write.key === expected.request.key).length, 1);
    assert.deepEqual(JSON.parse(readFileSync(checkpointPath(entry.occurrence), "utf8")), {
      ...expected,
      acknowledged: true,
    });
  }
  assert.equal(readFileSync(checkpointPath("card:unrelated"), "utf8"), JSON.stringify(unrelatedBefore));
});

// Failure mode: the original A terminal loses the full agreement or workspace, answers a competing card, starts B twice, or fails to reopen A after the owner chooses further discussion.
for (const cardFirst of [false, true, "realign"] as const)
  test(
    `original A terminal and ${cardFirst === "realign" ? "reopen" : cardFirst ? "card-first" : "terminal-first"} confirmation`,
    { skip: process.platform !== "darwin", timeout: 60_000 },
    async (t) => {
      const dir = mkdtempSync(join(process.cwd(), ".owner-handoff-test-"));
      const cert = join(dir, "cert.pem");
      const certKey = join(dir, "cert-key.pem");
      assert.equal(
        spawnSync(
          "/usr/bin/openssl",
          [
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            certKey,
            "-out",
            cert,
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
          ],
          { stdio: "ignore" },
        ).status,
        0,
      );
      const proxy = createHttpsServer(
        { key: readFileSync(certKey), cert: readFileSync(cert) },
        (incoming, outgoing) => {
          const upstream = request(
            {
              hostname: "127.0.0.1",
              port: address.port,
              method: incoming.method,
              path: incoming.url,
              headers: incoming.headers,
            },
            (response) => {
              outgoing.writeHead(response.statusCode ?? 500, response.headers);
              response.pipe(outgoing);
            },
          );
          incoming.pipe(upstream);
        },
      );
      proxy.listen(0, "127.0.0.1");
      await once(proxy, "listening");
      const proxyAddress = proxy.address();
      assert.ok(proxyAddress && typeof proxyAddress !== "string");
      const keyPath = join(dir, "key");
      const ownerConfig = join(dir, "config.json");
      writeFileSync(keyPath, ownerKey, { mode: 0o600 });
      writeFileSync(
        ownerConfig,
        JSON.stringify({ hubUrl: `https://127.0.0.1:${proxyAddress.port}`, ownerKeyFile: keyPath }),
        { mode: 0o600 },
      );
      const output = join(dir, "terminal.log");
      const go = join(dir, "go");
      const driver = join(dir, "driver.py");
      writeFileSync(
        driver,
        `import os,pty,sys,fcntl,termios,select,time\nm,s=pty.openpty()\npid=os.fork()\nif pid==0:\n os.setsid(); fcntl.ioctl(s,termios.TIOCSCTTY,0); os.dup2(s,0); os.dup2(s,1); os.dup2(s,2); os.close(m); os.close(s); os.environ['ISSUE_TRACKER_OWNER_CONFIRM_CONFIG']=sys.argv[2]; os.environ['NODE_EXTRA_CA_CERTS']=sys.argv[3]; os.execl('/bin/sh','sh','-c','exec '+sys.argv[1])\nos.close(s); sent=False\nwhile True:\n r,_,_=select.select([m],[],[],0.05)\n if r:\n  try: data=os.read(m,4096)\n  except OSError: break\n  if not data: break\n  with open(sys.argv[4],'ab') as f: f.write(data)\n if not sent and os.path.exists(sys.argv[5]): os.write(m,(b'/realign\\n' if os.path.exists(sys.argv[5]+'.realign') else b'/confirm\\n')); open(sys.argv[5]+'.sent','w').close(); sent=True\nos.waitpid(pid,0)\n`,
      );
      const previousConfig = readFileSync(configPath, "utf8");
      const previousItem = readFileSync(itemPath, "utf8");
      const fixture = `${cmuxState}.pty-fixture`;
      const asyncFixture = `${cmuxState}.async-fixture`;
      writeFileSync(fixture, JSON.stringify({ driver, config: ownerConfig, cert, output, go }));
      writeFileSync(asyncFixture, "");
      writeFileSync(
        configPath,
        JSON.stringify({ ...JSON.parse(previousConfig), interactiveAlignment: true, interactiveDevelopment: true }),
      );
      t.after(() => {
        if (existsSync(`${cmuxState}.pty-pid`)) {
          try {
            process.kill(-Number(readFileSync(`${cmuxState}.pty-pid`, "utf8")), "SIGKILL");
          } catch {}
        }
        proxy.closeAllConnections();
        proxy.close();
        writeFileSync(configPath, previousConfig);
        writeFileSync(itemPath, previousItem);
        for (const path of [
          fixture,
          asyncFixture,
          `${cmuxState}.pty-pid`,
          alignmentOutput,
          developmentOutput,
          developmentEdit,
        ])
          rmSync(path, { force: true });
        rmSync(dir, { recursive: true, force: true });
      });
      const competingTitle = `另一张卡 ${cardFirst}`;
      const competingId = `owner-handoff-competing-${cardFirst}`;
      hub.ingest("issue-tracker", { id: competingId, type: "issue.ready", subject: competingId }, Date.now());
      const competingRun = hub.claimNext("receiver", "competing-fixture", Date.now());
      assert.ok(competingRun);
      hub.finish(
        competingRun.run,
        competingRun.token,
        {
          outcome: "done",
          summary: "competing",
          ask: [{ title: competingTitle, text: "不应被确认", options: ["确认逻辑开发", "继续讨论"] }],
        },
        Date.now(),
      );
      const competing = (await owner.state()).cards.find((card: { title: string }) => card.title === competingTitle);
      assert.ok(competing);
      const next = { ...item, id: `OWNER-HANDOFF-${cardFirst}`, rootId: `OWNER-HANDOFF-${cardFirst}` };
      writeFileSync(itemPath, JSON.stringify(next));
      const title = "终端确认原始约定";
      writeFileSync(
        alignmentOutput,
        `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：头像预览\n验收项：程序显示 verified edit\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
      );
      await source.event({
        id: `owner-handoff-${cardFirst}`,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
      });
      let design;
      for (let i = 0; i < 300; i++) {
        await worker.tick();
        design = (await owner.state()).cards.find(
          (card: { title: string; state: string }) => card.title === title && card.state === "open",
        );
        if (design && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(design, "first receiver run must publish the design choice");
      const originalTerminal = readFileSync(`${cmuxState}.pty-pid`, "utf8");
      const originalWorkspace = JSON.parse(readFileSync(cmuxState, "utf8")).workspaces[0].id;
      const callOffset = JSON.parse(readFileSync(cmuxState, "utf8")).calls.length;
      const confirmation = await chooseDesign(design);
      assert.equal(readFileSync(`${cmuxState}.pty-pid`, "utf8"), originalTerminal);
      for (let i = 0; i < 300; i++) {
        if (existsSync(output) && readFileSync(output, "utf8").includes("输入 /confirm")) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const terminalText = readFileSync(output, "utf8").replace(/\r/g, "");
      assert.ok(
        terminalText.includes("范围：头像预览\n验收项：程序显示 verified edit\n待验项：无"),
        "A must show the complete agreement before confirmation",
      );
      assert.match(terminalText, /输入 \/confirm/, "original A terminal must be ready for confirmation");
      writeFileSync(developmentEdit, "verified edit");
      writeFileSync(developmentOutput, "已完成开发");
      const worktree = join(home, `hasaki-worktree-${next.id}-avatar`);
      const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      if (cardFirst === true) assert.equal((await owner.answer(confirmation.id, { choice: 0 })).changed, true);
      if (cardFirst === "realign") writeFileSync(`${go}.realign`, "");
      writeFileSync(go, "");
      for (let i = 0; i < 300 && !existsSync(`${go}.sent`); i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      assert.ok(existsSync(`${go}.sent`), "the terminal must send /confirm");
      if (cardFirst === "realign") {
        for (let i = 0; i < 300; i++) {
          if (
            (await owner.state()).cards.find((card: { id: number }) => card.id === confirmation.id)?.state === "decided"
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal((await owner.answer(confirmation.id, { choice: 0 })).changed, false);
        const beforeLaunches = readFileSync(itemLaunchLog, "utf8").trim().split("\n").length;
        const beforeCalls = readFileSync(piLog, "utf8").trim().split("\n").length;
        for (let i = 0; i < 300; i++) {
          await worker.tick();
          if (
            readFileSync(itemLaunchLog, "utf8").trim().split("\n").length > beforeLaunches &&
            worker.entries().length === 0
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const launches = readFileSync(itemLaunchLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.ok(launches.slice(beforeLaunches).some((entry) => entry.phase === "alignment"));
        assert.ok(!launches.slice(beforeLaunches).some((entry) => entry.phase === "development"));
        const resumedCalls: string[][] = readFileSync(piLog, "utf8")
          .trim()
          .split("\n")
          .slice(beforeCalls)
          .map((line) => JSON.parse(line));
        assert.ok(resumedCalls.some((args) => args[args.indexOf("--session-id") + 1] === alignmentSession(next.id)));
        assert.equal((await owner.answer(confirmation.id, { choice: 0 })).changed, false);
        return;
      }
      for (let i = 0; i < 400; i++) {
        await worker.tick();
        const calls = existsSync(piLog)
          ? readFileSync(piLog, "utf8")
              .split("\n")
              .filter((line) => line.includes(next.id) && line.includes("/ship-logic"))
          : [];
        if (calls.length && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const confirmationRun = hub.all<{ run_id: number }>("SELECT run_id FROM cards WHERE id=?", [confirmation.id])[0];
      assert.ok(confirmationRun);
      const facts = await owner.why(confirmationRun.run_id);
      assert.ok(
        facts.some((fact: { changes: { table: string; row: { id?: number; state?: string; choice?: number } }[] }) =>
          fact.changes.some(
            (change) =>
              change.table === "cards" &&
              change.row?.id === confirmation.id &&
              change.row.state === "decided" &&
              change.row.choice === 0,
          ),
        ),
      );
      assert.equal((await owner.state()).cards.find((card: { id: number }) => card.id === competing.id)?.state, "open");
      assert.equal((await owner.answer(confirmation.id, { choice: 0 })).changed, false);
      for (let i = 0; i < 5; i++) await worker.tick();
      const starts = readFileSync(piLog, "utf8")
        .split("\n")
        .filter((line) => line.includes(next.id) && line.includes("/ship-logic"));
      assert.equal(starts.length, 1);
      const calls: string[][] = JSON.parse(readFileSync(cmuxState, "utf8")).calls.slice(callOffset);
      const bSurface = calls.find((args) => args.includes("new-surface") && args.includes("--focus"));
      assert.ok(bSurface);
      assert.equal(bSurface[bSurface.indexOf("--workspace") + 1], originalWorkspace);
      assert.ok(
        calls.some(
          (args) => args.includes("rename-tab") && args.includes("B · 开发") && args.includes(originalWorkspace),
        ),
      );
      const launches = readFileSync(itemLaunchLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const worktreeRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
        cwd: worktree,
        encoding: "utf8",
      }).trim();
      assert.ok(launches.some((entry) => entry.phase === "development" && entry.cwd === worktreeRoot));
      const writes = readFileSync(progressLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.data.target.id === next.id && entry.data.activity.content.includes("需求已确认"));
      assert.equal(writes.length, 1);
      const commitWrites = readFileSync(progressLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.data.target.id === next.id && entry.data.activity.content.startsWith("本地提交："));
      assert.equal(commitWrites.length, 1);
      const after = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      assert.notEqual(after, before);
      assert.equal(
        execFileSync("git", ["rev-list", "--count", `${before}..${after}`], { cwd: worktree, encoding: "utf8" }).trim(),
        "1",
      );
      assert.equal(readFileSync(acceptanceOutput, "utf8").trim(), "verified edit");
    },
  );

test("confirmation of the complete agreement starts an independent development session", async (t) => {
  const config = readFileSync(configPath, "utf8");
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(config), interactiveDevelopment: true }));
  const asynchronous = `${cmuxState}.async-fixture`;
  writeFileSync(asynchronous, "");
  t.after(() => {
    writeFileSync(configPath, config);
    rmSync(asynchronous, { force: true });
  });
  const next = { ...item, id: "ABC-2", rootId: "ABC-2" };
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
      ask: [
        {
          key: "issue-confirm",
          title: "确认整份需求",
          text: "范围：头像预览\n验收项：显示头像\n待验项：真机",
          options: ["确认整份约定", "继续讨论"],
        },
      ],
    })}\n\`\`\``,
  );
  await source.event({
    id: "two",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
  });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if ((await owner.state()).cards.some((c: { title: string }) => c.title === "确认整份需求")) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const card = (await owner.state()).cards.find((c: { title: string }) => c.title === "确认整份需求");
  assert.ok(card);
  await approveAgreement(card);
  const calls = (): string[][] =>
    readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line: string) => JSON.parse(line))
      .filter((args: string[]) => args[args.indexOf("--name") + 1]?.startsWith(`${next.id} · `));
  const session = (args: string[]) => args[args.indexOf("--session-id") + 1];
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (calls().length >= 2 && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const [alignment, development] = calls();
  assert.ok(alignment && development);
  assert.notEqual(session(alignment), session(development));
  assert.ok(development.includes("/ship-logic"));
  const cmuxCalls: string[][] = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
  assert.ok(
    cmuxCalls.some((args) => args.includes("respawn-pane") && args.includes("surface-2")),
    "B must run on its cmux surface",
  );
  assert.equal(
    JSON.parse(readFileSync(join(home, "agreement.json"), "utf8")).text,
    "范围：头像预览\n验收项：显示头像\n待验项：真机",
  );
  const developmentCard = (await owner.state()).cards.find((c: { title: string }) => c.title === "开发问题");
  assert.ok(developmentCard);
  const beforeCommit = readFileSync(progressLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.data.target.id === next.id);
  assert.equal(beforeCommit.length, 1);
  assert.match(beforeCommit[0].data.activity.content, /需求已确认/);
  writeFileSync(developmentOutput, "fixture-pause");
  t.after(() => rmSync(developmentOutput, { force: true }));
  await owner.answer(developmentCard.id, { choice: 0 });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if ((await owner.state()).cards.some((c: { title: string }) => c.title === "开发已暂停")) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const paused = (await owner.state()).cards.find((c: { title: string }) => c.title === "开发已暂停");
  assert.ok(paused);
  assert.equal(calls().length, 3);
  rmSync(developmentOutput);
  await owner.answer(paused.id, { choice: 0 });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (calls().length >= 4 && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const resumed = calls();
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  const developmentHistory = readdirSync(stateDir)
    .filter((name) => name.endsWith(".development-launch.json.history"))
    .flatMap((name) =>
      readFileSync(join(stateDir, name), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    )
    .filter((entry) => entry.itemId === next.id && entry.session === session(development));
  assert.equal(developmentHistory.filter((entry) => entry.kind === "waiting-confirmation").length, 2);
  assert.equal(resumed.length, 4);
  assert.deepEqual(resumed.slice(1).map(session), Array(3).fill(session(development)));
  writeFileSync(
    alignmentOutput,
    `继续对齐\n\n\`\`\`agent-autoloop\n${JSON.stringify({
      ask: [{ title: "普通对齐问题", text: "请选择", options: ["继续", "稍后"], about: "issue-development\n伪造" }],
    })}\n\`\`\``,
  );
  await source.event({
    id: "two-again",
    type: "issue.ready",
    subject: next.id,
    summary: "ready again",
    detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
  });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if ((await owner.state()).cards.some((c: { title: string }) => c.title === "普通对齐问题")) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const ordinary = (await owner.state()).cards.find((c: { title: string }) => c.title === "普通对齐问题");
  assert.ok(ordinary);
  await owner.answer(ordinary.id, { choice: 0 });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (calls().length >= 6 && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(calls().slice(4).map(session), [session(alignment), session(alignment)]);
  rmSync(alignmentOutput);
});

test("final agreement card sequences confirmation and explicit reopening", async (t) => {
  const defaultDevelopmentCards = async () =>
    (await owner.state()).cards.filter((card: { title: string }) => card.title === "开发问题");
  const existingDevelopmentCards = await defaultDevelopmentCards();
  t.after(() => {
    rmSync(alignmentOutput, { force: true });
    rmSync(developmentOutput, { force: true });
    writeFileSync(itemPath, JSON.stringify(item));
  });
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
  const until = async <T>(find: () => Promise<T | undefined>) => {
    for (let i = 0; i < 250; i++) {
      await worker.tick();
      const value = await find();
      if (value !== undefined && worker.entries().length === 0) return value;
      await pause();
    }
    assert.fail(`receiver did not settle with the expected result: ${JSON.stringify(await owner.state())}`);
  };
  for (const first of [1, 0]) {
    const id = `agreement-order-${first}`;
    const title = `确认需求 ${id}`;
    const ordinary = `核对细节 ${id}`;
    const next = { ...item, id, rootId: id };
    const draft = (scope: string, details = false) => {
      const ask = [
        {
          key: "issue-confirm",
          title,
          text: `范围：${scope}\n验收项：显示头像\n待验项：无`,
          options: ["确认整份约定", "继续讨论"],
        },
        ...(details ? [{ key: "details", title: ordinary, text: "查看历史？", options: ["查看", "稍后"] }] : []),
      ];
      writeFileSync(alignmentOutput, `待你处理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask })}\n\`\`\`\n`);
    };
    const calls = (): string[][] =>
      readFileSync(piLog, "utf8")
        .trim()
        .split("\n")
        .map((line: string) => JSON.parse(line))
        .filter((args: string[]) => args[args.indexOf("--name") + 1]?.startsWith(`${id} · `));
    const session = (args: string[]) => args[args.indexOf("--session-id") + 1];
    writeFileSync(itemPath, JSON.stringify(next));
    draft("原范围", first === 1);
    await source.event({
      id,
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, title: next.title, excluded: [], unassigned: [] }),
    });
    const design = await until(async () =>
      (await owner.state()).cards.find((c: { title: string }) => c.title === title),
    );
    const card = await chooseDesign(design);
    const oldState = () =>
      owner
        .state()
        .then((state) => [...state.cards, ...state.recentCards].find((c: { id: number }) => c.id === card.id));
    const original = calls();
    assert.equal(original.length, 1);
    if (first === 1) {
      const question = (await owner.state()).cards.find((c: { title: string }) => c.title === ordinary);
      assert.ok(question);
      writeFileSync(alignmentOutput, "完成：已查看历史\n");
      await owner.answer(question.id, { choice: 0 });
      await until(async () => (calls().length === 2 ? true : undefined));
      assert.equal((await oldState()).state, "open");
      assert.equal(session(calls()[1]), session(original[0]));
    }
    const before = calls().length;
    draft("新范围");
    writeFileSync(
      developmentOutput,
      `需要确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: `开发问题 ${id}`, text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\`\n`,
    );
    assert.deepEqual(await owner.answer(card.id, { choice: first }), { changed: true, state: "decided" });
    assert.deepEqual(await owner.answer(card.id, { choice: 1 - first }), { changed: false, state: "decided" });
    assert.deepEqual(await owner.answer(card.id, { choice: first }), { changed: false, state: "decided" });
    if (first === 1) {
      const freshDesign = await until(async () =>
        (await owner.state()).cards.find(
          (c: { id: number; title: string; state: string }) =>
            c.id !== card.id && c.title === title && c.state === "open",
        ),
      );
      assert.equal(calls().length, before + 1);
      assert.equal(session(calls().at(-1) ?? []), session(original[0]));
      const fresh = await chooseDesign(freshDesign);
      assert.notEqual(fresh.id, card.id);
      assert.match(fresh.text, /新范围/);
      assert.match((await oldState()).text, /原范围/);
      assert.equal((await oldState()).choice, 1);
      assert.deepEqual(await owner.answer(card.id, { choice: 0 }), { changed: false, state: "done" });
      await owner.answer(fresh.id, { choice: 0 });
    }
    await until(async () => (calls().some((args) => args.includes("/ship-logic")) ? true : undefined));
    assert.equal(calls().filter((args) => args.includes("/ship-logic")).length, 1);
    assert.equal(calls().length, before + (first === 1 ? 2 : 1));
    assert.equal((await oldState()).choice, first);
    assert.match(
      JSON.parse(readFileSync(join(home, "agreement.json"), "utf8")).text,
      first === 1 ? /新范围/ : /原范围/,
    );
  }
  assert.deepEqual(await defaultDevelopmentCards(), existingDevelopmentCards);
});

test("a hub restart preserves the winning agreement decision and wakes it once", () => {
  const restartHome = join(home, "agreement-restart");
  mkdirSync(restartHome);
  const inHub = (script: string, card?: string) =>
    execFileSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--input-type=module",
        "-e",
        `
        import assert from 'node:assert/strict';
        import * as hub from ${JSON.stringify(new URL("../host/runtime.ts", import.meta.url).href)};
        ${script}
      `,
        ...(card ? [card] : []),
      ],
      { env: { ...process.env, AGENT_AUTOLOOP_HOME: restartHome }, encoding: "utf8" },
    ).trim();
  const card = inHub(`
    hub.ingest('issue-tracker', {id: 'restart', type: 'issue.ready', subject: 'restart', summary: 'ready'});
    const job = hub.claimNext('receiver', 'alignment');
    assert.ok(job);
    hub.finish(job.run, job.token, {
      outcome: 'done', session: 'original-alignment',
      ask: [{title: '确认重启前的需求约定', text: '范围：头像', options: ['确认整份约定', '继续讨论']}],
    });
    const [card] = hub.stateOf().cards;
    assert.deepEqual(hub.answer(card.id, {choice: 1}), {changed: true, state: 'decided'});
    console.log(card.id);
  `);
  inHub(
    `
    const id = Number(process.argv[1]);
    assert.deepEqual(hub.answer(id, {choice: 0}), {changed: false, state: 'decided'});
    const job = hub.claimNext('receiver', 'reopened');
    assert.ok(job);
    assert.equal(job.session, 'original-alignment');
    assert.deepEqual(job.context.answers.map(({card, choice}) => ({card, choice})), [{card: id, choice: 1}]);
    hub.finish(job.run, job.token, {outcome: 'done'});
  `,
    card,
  );
  inHub(
    `
    const id = Number(process.argv[1]);
    assert.equal(hub.answer(id, {choice: 1}).changed, false);
    assert.equal(hub.claimNext('receiver', 'after-consumption'), null);
  `,
    card,
  );
});

// Failure mode: a checked local commit loses product evidence or publishes files outside the evidence directory.
// A private worker umask must not leave the separate check account with unreadable snapshot files.
async function checkedLocalCommit(
  interactive: boolean,
  t: import("node:test").TestContext,
  wrongResult = false,
  discuss = false,
  revise = false,
) {
  const id = revise
    ? "ABC-revise"
    : discuss
      ? "ABC-discuss"
      : wrongResult
        ? "ABC-interactive-wrong-result"
        : interactive
          ? "ABC-interactive-commit"
          : "ABC-3";
  const title = revise
    ? "确认修改反馈用例"
    : discuss
      ? "确认讨论反馈用例"
      : wrongResult
        ? "确认错误结果用例"
        : interactive
          ? "确认终端开发需求"
          : "确认第三份需求";
  t.after(() => {
    rmSync(alignmentOutput, { force: true });
    rmSync(developmentOutput, { force: true });
    rmSync(developmentEdit, { force: true });
  });
  const next = { ...item, id, rootId: id };
  if (revise) {
    const config = readFileSync(configPath, "utf8");
    const productEvidenceInbox = join(realpathSync(home), `evidence-${id}`);
    mkdirSync(productEvidenceInbox, { mode: 0o700 });
    writeFileSync(configPath, JSON.stringify({ ...JSON.parse(config), productEvidenceInbox }));
    t.after(() => writeFileSync(configPath, config));
  }
  if (interactive) {
    const config = readFileSync(configPath, "utf8");
    const developmentCheckRoot = join(realpathSync(home), `checks-${id}`);
    mkdirSync(developmentCheckRoot, { mode: 0o700 });
    const productEvidenceInbox = join(realpathSync(home), `evidence-${id}`);
    mkdirSync(productEvidenceInbox, { mode: 0o700 });
    writeFileSync(
      configPath,
      JSON.stringify({
        ...JSON.parse(config),
        interactiveDevelopment: true,
        developmentCheckRoot,
        productEvidenceInbox,
      }),
    );
    t.after(() => assert.deepEqual(readdirSync(developmentCheckRoot), []));
    const asynchronous = `${cmuxState}.async-fixture`;
    writeFileSync(asynchronous, "");
    t.after(() => {
      writeFileSync(configPath, config);
      rmSync(asynchronous, { force: true });
    });
  }
  rmSync(checkLog, { force: true });
  rmSync(acceptanceOutput, { force: true });
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
      ask: [
        {
          key: "issue-confirm",
          title,
          text: `范围：头像\n验收项：程序显示${revise ? "本轮约定的内容" : " verified edit"}\n待验项：无`,
          options: ["确认整份约定", "继续讨论"],
        },
      ],
    })}\n\`\`\``,
  );
  writeFileSync(developmentOutput, `${"长".repeat(600)}已完成开发`);
  const event = {
    id: revise
      ? "revision-delivery"
      : discuss
        ? "discussion-delivery"
        : wrongResult
          ? "interactive-wrong-result"
          : interactive
            ? "interactive-commit"
            : "three",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, title: next.title, excluded: [], unassigned: [] }),
  };
  const original = await source.event(event);
  assert.equal(original.duplicate, false);
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if ((await owner.state()).cards.some((c: { title: string }) => c.title === title)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const card = (await owner.state()).cards.find((c: { title: string }) => c.title === title);
  assert.ok(card);
  const itemWrites = () =>
    existsSync(progressLog)
      ? readFileSync(progressLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.data.target.id === next.id)
      : [];
  assert.equal(itemWrites().length, 0);
  const worktree = join(home, `hasaki-worktree-${id}-avatar`);
  const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  writeFileSync(developmentEdit, wrongResult ? "wrong edit" : "verified edit");
  const piLaunches = () => readFileSync(piLog, "utf8").trim().split("\n");
  const launchesBefore = piLaunches().length;
  const confirmation = await approveAgreement(card);
  const submissionsBefore = resultSubmissions;
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (resultSubmissions > submissionsBefore && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(resultSubmissions, submissionsBefore + 1);
  assert.equal(worker.entries().length, 0);
  const after = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  if (interactive) {
    const development = piLaunches()
      .slice(launchesBefore)
      .map((line) => JSON.parse(line))
      .filter((args: string[]) => args.includes("/ship-logic"));
    assert.equal(development.length, 1);
    assert.ok(development[0].some((arg: string) => arg.endsWith("/alignment-lifecycle.ts")));
  }
  assert.ok(
    readFileSync(launchLog, "utf8").trim().split("\n").includes("check"),
    "the check must use the restricted launcher",
  );
  assert.equal(readFileSync(acceptanceOutput, "utf8"), wrongResult ? "wrong edit\n" : "verified edit\n");
  if (interactive) {
    const archive = join(home, "product-evidence", id);
    if (wrongResult) assert.ok(!existsSync(archive));
    else {
      assert.deepEqual(readdirSync(join(archive, after)), ["操作说明.txt"]);
      assert.equal(readFileSync(join(archive, after, "操作说明.txt"), "utf8"), "打开菜单");
    }
  }
  if (wrongResult) {
    assert.equal(after, before, "wrong program output must prevent a local commit");
    assert.equal(itemWrites().length, 1, "only confirmation should be written back");
    assert.match(itemWrites()[0].data.activity.content, /需求已确认/);
    assert.equal(existsSync(checkLog), false);
    return;
  }
  assert.ok(existsSync(checkLog), "the trusted check must run before committing");
  assert.notEqual(after, before);
  const writes = itemWrites();
  assert.equal(writes.length, 2);
  assert.notEqual(writes[0].metadata.idempotencyKey, writes[1].metadata.idempotencyKey);
  assert.match(writes[0].data.activity.content, /需求已确认/);
  assert.match(writes[1].data.activity.content, new RegExp(after));
  assert.match(writes[1].data.activity.content, /已验证：开发检查通过/);
  assert.match(writes[1].data.activity.content, /待验项：无/);
  assert.equal(JSON.parse(readFileSync(itemPath, "utf8")).status, "TODO");
  assert.ok(
    (await owner.state()).runs.some((run: { summary?: string }) =>
      run.summary?.includes(`检查通过，本地提交 ${after}`),
    ),
  );
  const deliveryRun = (await owner.state()).runs.find((run: { summary?: string }) =>
    run.summary?.includes(`检查通过，本地提交 ${after}`),
  );
  assert.ok(deliveryRun);
  const stateDirectory = join(repo, ".git", "issue-tracker-workspaces");
  const proofPath = join(stateDirectory, "deliveries", `${deliveryRun.id}.json`);
  const proof = JSON.parse(readFileSync(proofPath, "utf8"));
  const turnKey = JSON.parse(readFileSync(join(stateDirectory, "turns", `${deliveryRun.id}.json`), "utf8")).key;
  assert.deepEqual(proof, { itemId: id, commit: after, intentKey: turnKey, turnKey });
  assert.equal(statSync(proofPath).mode & 0o777, 0o600);
  const receiptDir = join(stateDirectory, "receipts");
  assert.ok(
    readdirSync(receiptDir).some((name) => {
      const text = readFileSync(join(receiptDir, name), "utf8");
      return text.includes(after) && text.includes("检查通过");
    }),
    "normal completion must report the receiver check and local commit",
  );
  assert.equal(
    execFileSync("git", ["rev-list", "--count", `${before}..HEAD`], { cwd: worktree, encoding: "utf8" }).trim(),
    "1",
  );
  assert.equal(execFileSync("git", ["show", "HEAD:file"], { cwd: worktree, encoding: "utf8" }), "verified edit");
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }), "");
  const calls: string[][] = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
  const bSurface = calls.find((args) => args.includes("new-surface") && args.includes("--focus"));
  assert.ok(bSurface);
  assert.ok(bSurface.includes("false"));
  const bCommand = bSurface[bSurface.indexOf("--command") + 1];
  assert.match(bCommand, /open-session\.ts/);
  assert.match(bCommand, /development/);
  assert.match(bCommand, /workspace-1/);
  assert.ok(calls.some((args) => args.includes("rename-tab") && args.includes("B · 开发")));
  assert.ok(calls.some((args) => args.includes("rename-workspace") && args.some((arg) => arg.includes("已完成"))));
  assert.match(readFileSync(desktopLog, "utf8"), /本地提交完成/);
  const launchesAfter = piLaunches().length;
  const replay = await source.event(event);
  assert.deepEqual(replay, { ...original, duplicate: true });
  await worker.tick();
  assert.equal(worker.entries().length, 0);
  assert.equal((await owner.state()).totals.queued, 0);
  assert.equal(piLaunches().length, launchesAfter);
  assert.equal(itemWrites().length, 2);
  assert.equal(resultSubmissions, submissionsBefore + 1);
  assert.equal(answerRuns(confirmation.id).length, 1);
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), after);
  assert.equal(
    execFileSync("git", ["branch", "--list", `feature/jy/${id}-avatar`], {
      cwd: join(home, "remote.git"),
      encoding: "utf8",
    }).trim(),
    "",
  );
  if (discuss) {
    const text = "为什么这里会换行？不要修改任何文件";
    const feedbackId = (key: string) => (revise ? `${id}-${key}` : key);
    const feedback = {
      id: feedbackId("feedback-first"),
      type: "issue.feedback",
      subject: id,
      summary: "本人提交了交付反馈",
      detail: JSON.stringify({ itemId: id, commit: after, kind: "discuss", text, id: feedbackId("feedback-first") }),
    };
    const current = JSON.parse(
      readFileSync(
        join(
          repo,
          ".git",
          "issue-tracker-workspaces",
          `${createHash("sha256").update(id).digest("hex")}.development-current.json`,
        ),
        "utf8",
      ),
    );
    const sessionFile = join(home, `fixture_${current.entry.session}.jsonl`);
    writeFileSync(
      sessionFile,
      `${JSON.stringify({ type: "session", id: current.entry.session, cwd: worktree })}\n${JSON.stringify({ type: "message", message: { role: "assistant", content: [] } })}\n`,
    );
    const excludePath = join(home, "feedback-excludes");
    writeFileSync(excludePath, "node_modules/\n");
    git("config", "core.excludesFile", excludePath);
    t.after(() => git("config", "--unset", "core.excludesFile"));
    mkdirSync(join(worktree, "node_modules"));
    writeFileSync(join(worktree, "node_modules", "installed.txt"), "dependency");
    writeFileSync(developmentOutput, "这里换行是因为容器宽度不足。");
    const accepted = await source.event(feedback);
    assert.deepEqual(accepted.routed, ["Receive"]);
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      if (
        (await owner.state()).runs.some((run: { summary?: string }) =>
          run.summary?.includes("这里换行是因为容器宽度不足"),
        ) &&
        worker.entries().length === 0
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(
      (await owner.state()).runs.some((run: { summary?: string }) =>
        run.summary?.includes("这里换行是因为容器宽度不足"),
      ),
    );
    const discussionRun = (await owner.state()).runs.find((run: { summary?: string }) =>
      run.summary?.includes("这里换行是因为容器宽度不足"),
    );
    assert.ok(discussionRun);
    assert.equal(existsSync(join(stateDirectory, "deliveries", `${discussionRun.id}.json`)), false);
    assert.equal(JSON.parse(readFileSync(developmentContext, "utf8")).text, text);
    assert.ok(!readFileSync(join(home, "development-args.json"), "utf8").includes(text));
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), after);
    assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }), "");
    assert.equal(itemWrites().length, 2);
    assert.equal((await source.event(feedback)).duplicate, true);
    const replayContext = join(home, "feedback-replay.json");
    writeFileSync(
      replayContext,
      JSON.stringify({ events: [{ ...feedback, source: "issue-tracker" }], answers: [], timers: [] }),
    );
    const beforeReplay = readFileSync(piLog, "utf8");
    const replayReceiver = spawnSync(
      process.execPath,
      [join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts")],
      {
        cwd: repo,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: replayContext, AGENT_AUTOLOOP_RUN: "99999999" },
        encoding: "utf8",
      },
    );
    assert.equal(replayReceiver.status, 0, replayReceiver.stderr);
    assert.match(replayReceiver.stdout, /这里换行是因为容器宽度不足/);
    assert.equal(readFileSync(piLog, "utf8"), beforeReplay, "replaying the receiver must not launch the agent again");
    const stateDir = join(repo, ".git", "issue-tracker-workspaces");
    const statusFor = (key: string) =>
      join(
        stateDir,
        "feedback",
        `${createHash("sha256")
          .update(JSON.stringify(["issue-tracker", key]))
          .digest("hex")}.status.json`,
      );
    const submit = async (key: string, body: Record<string, unknown> = {}) => {
      key = feedbackId(key);
      await source.event({
        ...feedback,
        id: key,
        detail: JSON.stringify({ itemId: id, commit: after, kind: "discuss", text, id: key, ...body }),
      });
      for (let i = 0; i < 200; i++) {
        await worker.tick();
        if (existsSync(statusFor(key)) && worker.entries().length === 0)
          return JSON.parse(readFileSync(statusFor(key), "utf8"));
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`feedback ${key} was not processed`);
    };
    writeFileSync(developmentOutput, "第二次讨论回复");
    const second = await submit("feedback-second");
    assert.match(second.summary, /第二次讨论回复/);
    assert.equal(second.text, "第二次讨论回复");
    assert.equal(second.commit, after);
    if (revise) {
      writeFileSync(developmentEdit, "revised edit");
      writeFileSync(developmentOutput, "已完成修改");
      const revised = await submit("feedback-revise", { kind: "revise", text: "把按钮移到下一行" });
      const revisedCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      assert.notEqual(revisedCommit, after, revised.summary);
      assert.equal(execFileSync("git", ["show", "HEAD:file"], { cwd: worktree, encoding: "utf8" }), "revised edit");
      const git = (...args: string[]) => execFileSync("git", args, { cwd: worktree, encoding: "utf8" }).trim();
      assert.equal(git("rev-parse", "HEAD^"), after);
      assert.equal(git("branch", "--show-current"), `feature/jy/${id}-avatar`);
      assert.equal(revised.deliveredCommit, revisedCommit);
      const revisedRun = (await owner.state()).runs.find((run: { summary?: string }) =>
        run.summary?.includes(`检查通过，本地提交 ${revisedCommit}`),
      );
      assert.ok(revisedRun);
      const revisionProof = JSON.parse(
        readFileSync(join(stateDirectory, "deliveries", `${revisedRun.id}.json`), "utf8"),
      );
      const revisionTurn = JSON.parse(readFileSync(join(stateDirectory, "turns", `${revisedRun.id}.json`), "utf8")).key;
      const revisionKey = createHash("sha256")
        .update(JSON.stringify(["issue-tracker", feedbackId("feedback-revise")]))
        .digest("hex");
      assert.deepEqual(revisionProof, {
        itemId: id,
        commit: revisedCommit,
        intentKey: revisionKey,
        turnKey: revisionTurn,
      });
      const archive = (commit: string) => join(home, "product-evidence", id, commit);
      assert.equal(readFileSync(join(archive(after), "操作说明.txt"), "utf8"), "verified edit");
      assert.equal(readFileSync(join(archive(after), "仅初版.txt"), "utf8"), "旧版证据");
      assert.deepEqual(readdirSync(archive(revisedCommit)), ["操作说明.txt"]);
      assert.equal(readFileSync(join(archive(revisedCommit), "操作说明.txt"), "utf8"), "revised edit");
      assert.equal(readFileSync(acceptanceOutput, "utf8"), "revised edit\n");
      assert.deepEqual(JSON.parse(readFileSync(developmentContext, "utf8")).feedback, {
        commit: after,
        text: "把按钮移到下一行",
      });
      const revisedArgs: string[] = JSON.parse(readFileSync(join(home, "development-args.json"), "utf8"));
      assert.equal(revisedArgs[revisedArgs.indexOf("--session") + 1], sessionFile);
      assert.ok(!revisedArgs.some((arg) => arg.includes("把按钮移到下一行")));
      writeFileSync(developmentOutput, "新版讨论回复");
      const discussion = await submit("feedback-new-discussion", { commit: revisedCommit });
      assert.match(discussion.summary, /新版讨论回复/);
      const stale = await submit("feedback-stale", { kind: "revise" });
      assert.match(stale.summary, /原工作树或提交无法核实/);
      assert.equal(git("rev-parse", "HEAD"), revisedCommit);
      writeFileSync(checkAction, JSON.stringify({ fail: true }));
      t.after(() => rmSync(checkAction, { force: true }));
      writeFileSync(developmentEdit, "second revised edit");
      writeFileSync(developmentOutput, "已完成第二次修改");
      const retryKey = "feedback-failed-check";
      const failed = await submit(retryKey, { commit: revisedCommit, kind: "revise", text: "再改一次" });
      assert.equal(failed.deliveredCommit, undefined);
      assert.deepEqual(readdirSync(join(home, "product-evidence", id)).sort(), [after, revisedCommit].sort());
      assert.equal(git("rev-parse", "HEAD"), revisedCommit);
      const retry = (await owner.state()).cards.find((c: { title: string }) => c.title === "开发检查失败");
      assert.ok(retry);
      rmSync(checkAction);
      await owner.answer(retry.id, { choice: 0 });
      const staleId = feedbackId("feedback-stale-with-retry");
      await source.event({
        ...feedback,
        id: staleId,
        detail: JSON.stringify({ itemId: id, commit: after, kind: "revise", text: "旧版修改", id: staleId }),
      });
      for (let i = 0; i < 200; i++) {
        await worker.tick();
        if (git("rev-parse", "HEAD") !== revisedCommit && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const secondCommit = git("rev-parse", "HEAD");
      assert.notEqual(secondCommit, revisedCommit, readFileSync(statusFor(feedbackId(retryKey)), "utf8"));
      assert.equal(git("rev-parse", "HEAD^"), revisedCommit);
      assert.equal(git("show", "HEAD:file"), "second revised edit");
      const oldFeedback = {
        ...feedback,
        id: feedbackId("feedback-revise"),
        source: "issue-tracker",
        detail: JSON.stringify({
          itemId: id,
          commit: after,
          kind: "revise",
          text: "把按钮移到下一行",
          id: feedbackId("feedback-revise"),
        }),
      };
      const replayPath = join(home, "revision-replay.json");
      writeFileSync(replayPath, JSON.stringify({ events: [oldFeedback], answers: [], timers: [] }));
      const launches = piLaunches().length;
      const replayed = spawnSync(
        process.execPath,
        [fileURLToPath(new URL("../examples/recipes/issue-tracker/receive-run.ts", import.meta.url))],
        {
          cwd: repo,
          encoding: "utf8",
          env: { ...process.env, AGENT_AUTOLOOP_RUN: "90001", AGENT_AUTOLOOP_CONTEXT: replayPath },
        },
      );
      assert.equal(replayed.status, 0, replayed.stderr);
      assert.match(replayed.stdout, new RegExp(revisedCommit));
      assert.equal(existsSync(join(stateDirectory, "deliveries", "90001.json")), false);
      assert.equal(git("rev-parse", "HEAD"), secondCommit);
      assert.equal(piLaunches().length, launches);
      assert.deepEqual(
        itemWrites()
          .slice(1)
          .map((entry) => entry.data.activity.content.match(/本地提交：([a-f0-9]+)/)?.[1]),
        [after, revisedCommit, secondCommit],
      );
      rmSync(developmentEdit);
      writeFileSync(
        developmentOutput,
        `范围需要重新确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({
          ask: [
            {
              key: "issue-realign-revision",
              title: "范围变化",
              text: "需要确认新的交互。",
              options: ["继续", "稍后"],
            },
          ],
        })}\n\`\`\``,
      );
      const realignmentKey = feedbackId("feedback-realign");
      await source.event({
        ...feedback,
        id: realignmentKey,
        detail: JSON.stringify({
          itemId: id,
          commit: secondCommit,
          kind: "revise",
          text: "改成侧边栏交互",
          id: realignmentKey,
        }),
      });
      const cachedJob = hub.claimNext("receiver", "revision-merged-into-cached-turn", Date.now());
      assert.ok(cachedJob);
      assert.ok(cachedJob.context.events.some((event) => event.id === realignmentKey));
      const cachedKey = createHash("sha256").update(`issue-receiver-run:${cachedJob.run}`).digest("hex");
      const cachedPath = join(receiptDir, `${cachedKey}.txt`);
      writeFileSync(cachedPath, "此前的回执");
      writeFileSync(`${cachedPath}.inputs`, JSON.stringify({ events: [], answers: [], timers: [] }));
      writeFileSync(replayPath, JSON.stringify(cachedJob.context));
      const cachedRun = spawnSync(
        process.execPath,
        [fileURLToPath(new URL("../examples/recipes/issue-tracker/receive-run.ts", import.meta.url))],
        {
          cwd: repo,
          encoding: "utf8",
          env: { ...process.env, AGENT_AUTOLOOP_RUN: String(cachedJob.run), AGENT_AUTOLOOP_CONTEXT: replayPath },
        },
      );
      const queuedRevision = resultFrom(readMessage(cachedRun.stdout), {});
      assert.equal(queuedRevision.problem, undefined, cachedRun.stderr);
      assert.equal(queuedRevision.result.summary, "此前的回执");
      assert.equal(queuedRevision.result.later?.length, 1);
      assert.ok(!existsSync(statusFor(realignmentKey)));
      hub.finish(cachedJob.run, cachedJob.token, queuedRevision.result, Date.now());
      let realignment;
      for (let i = 0; i < 200; i++) {
        await worker.tick();
        if (existsSync(statusFor(realignmentKey)) && worker.entries().length === 0) {
          realignment = JSON.parse(readFileSync(statusFor(realignmentKey), "utf8"));
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(realignment);
      assert.match(realignment.summary, /重新确认修改范围/);
      const realignCard = (await owner.state()).cards.find((c: { title: string }) => c.title === "请重新确认修改范围");
      assert.ok(realignCard);
      const alignmentSessions = () =>
        piLaunches()
          .map((line) => JSON.parse(line) as string[])
          .filter((args) => args.includes("--session-id") && args.some((arg) => arg.includes("整篇正文")))
          .map((args) => args[args.indexOf("--session-id") + 1]);
      assert.equal(alignmentSessions().at(-1), alignmentSession(id));
      const revisedTitle = "确认侧边栏交互";
      const revisedText = "范围：头像和侧边栏交互";
      writeFileSync(
        alignmentOutput,
        `范围已重新整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
          ask: [
            {
              key: "issue-confirm",
              title: revisedTitle,
              text: `${revisedText}\n验收项：程序显示本轮约定的内容\n待验项：无`,
              options: ["确认整份约定", "继续讨论"],
            },
          ],
        })}\n\`\`\``,
      );
      const alignmentTranscript = join(home, `fixture_${alignmentSession(id)}.jsonl`);
      writeFileSync(
        alignmentTranscript,
        `${JSON.stringify({ type: "session", id: alignmentSession(id), cwd: worktree })}\n${JSON.stringify({ type: "message", message: { role: "assistant", content: [] } })}\n`,
      );
      await owner.answer(realignCard.id, { choice: 0 });
      let revisedAgreement;
      for (let i = 0; i < 200; i++) {
        await worker.tick();
        revisedAgreement = (await owner.state()).cards.find((c: { title: string }) => c.title === revisedTitle);
        if (revisedAgreement && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(revisedAgreement, readFileSync(statusFor(realignmentKey), "utf8"));
      const reopened = piLaunches()
        .map((line) => JSON.parse(line) as string[])
        .findLast((args) => args.some((arg) => arg.includes("整篇正文")));
      assert.ok(reopened);
      assert.equal(reopened[reopened.indexOf("--session") + 1], alignmentTranscript);
      assert.equal(git("rev-parse", "HEAD"), secondCommit);
      writeFileSync(developmentEdit, "realigned edit");
      writeFileSync(developmentOutput, "已按新约定完成修改");
      await approveAgreement(revisedAgreement);
      for (let i = 0; i < 200; i++) {
        await worker.tick();
        if (git("rev-parse", "HEAD") !== secondCommit && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.notEqual(git("rev-parse", "HEAD"), secondCommit, readFileSync(statusFor(realignmentKey), "utf8"));
      assert.equal(git("rev-parse", "HEAD^"), secondCommit);
      assert.equal(git("show", "HEAD:file"), "realigned edit");
      const deferredTimer = queuedRevision.result.later?.[0];
      assert.ok(deferredTimer);
      writeFileSync(replayPath, JSON.stringify({ events: [], answers: [], timers: [deferredTimer] }));
      const timerReplay = spawnSync(
        process.execPath,
        [fileURLToPath(new URL("../examples/recipes/issue-tracker/receive-run.ts", import.meta.url))],
        {
          cwd: repo,
          encoding: "utf8",
          env: { ...process.env, AGENT_AUTOLOOP_RUN: "90002", AGENT_AUTOLOOP_CONTEXT: replayPath },
        },
      );
      assert.equal(timerReplay.status, 0, timerReplay.stderr);
      assert.match(timerReplay.stdout, /重新确认修改范围/);
      assert.equal(existsSync(join(stateDirectory, "deliveries", "90002.json")), false);
      assert.match(JSON.parse(readFileSync(join(home, "agreement.json"), "utf8")).text, /头像和侧边栏交互/);
      return;
    }
    const invalidRevision = await submit("feedback-invalid-revision", { kind: "revise", text: "" });
    assert.equal(invalidRevision.kind, "revise");
    assert.match(invalidRevision.summary, /待你处理/);
    writeFileSync(join(worktree, "file"), "unchecked change");
    const dirty = await submit("feedback-dirty");
    assert.match(dirty.summary, /工作树有未核对的文件/);
    writeFileSync(join(worktree, "file"), "verified edit");
    const slot = terminalSlot(stateDir, current.entry.session);
    writeFileSync(join(home, "live-feedback-terminal"), "{}");
    symlinkSync(join(home, "live-feedback-terminal"), slot);
    try {
      const busy = await submit("feedback-live");
      assert.match(busy.summary, /原会话仍在终端中/);
    } finally {
      rmSync(slot, { force: true });
    }
    rmSync(sessionFile);
    const missing = await submit("feedback-missing");
    assert.match(missing.summary, /原开发会话缺失/);
    writeFileSync(
      sessionFile,
      `${JSON.stringify({ type: "session", id: current.entry.session, cwd: worktree })}\n${JSON.stringify({ type: "message" })}\n`,
    );
    const fence = stopFencePath(stateDir, id);
    writeFileSync(join(home, "feedback-stop-trigger"), fence);
    const stoppedDuringDiscussion = await submit("feedback-stop-during");
    assert.match(stoppedDuringDiscussion.summary, /工作项或交付记录发生变化/);
    assert.equal(stoppedDuringDiscussion.text, undefined);
    rmSync(fence);
    writeFileSync(itemPath, JSON.stringify({ ...next, ownerId: "other" }));
    const ineligible = await submit("feedback-ineligible");
    assert.match(ineligible.summary, /资格或原工作树已变化/);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), after);
    assert.equal(itemWrites().length, 2);
  }
}

test("explicit feedback resumes development and produces a checked successor commit", (t) =>
  checkedLocalCommit(false, t, false, true, true));

test("feedback after local delivery resumes discussion without changing the checked commit", (t) =>
  checkedLocalCommit(false, t, false, true));

test("approved agreement, passed checks and fresh eligibility produce one local commit", (t) =>
  checkedLocalCommit(false, t));
test("interactive B delivers one checked local commit and progress writeback", (t) => checkedLocalCommit(true, t));
test("interactive B rejects a wrong acceptance program result", (t) => checkedLocalCommit(true, t, true));

test("an unverified development completion does not commit", async () => {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  delete config.developmentCheck;
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(itemPath, JSON.stringify({ ...item, id: "ABC-2", rootId: "ABC-2" }));
  const worktree = join(home, "hasaki-worktree-ABC-2-avatar");
  const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  writeFileSync(join(worktree, "file"), "unverified edit");
  writeFileSync(developmentOutput, "已完成开发");
  const card = (await owner.state()).cards.find((c: { title: string }) => c.title === "开发问题");
  assert.ok(card);
  await owner.answer(card.id, { choice: 0 });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (
      (await owner.state()).cards.some((c: { text: string }) => c.text.includes("验证")) &&
      worker.entries().length === 0
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
  assert.ok((await owner.state()).cards.some((c: { text: string }) => c.text.includes("验证")));
  rmSync(developmentOutput);
});

test("an open agreement card keeps its original proposal when a later proposal is issued", async () => {
  const next = { ...item, id: "ABC-4", rootId: "ABC-4" };
  writeFileSync(itemPath, JSON.stringify(next));
  const proposal = (text: string) =>
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
      ask: [{ key: "issue-confirm", title: "确认第四份需求", text, options: ["确认整份约定", "继续讨论"] }],
    })}\n\`\`\``;
  const firstText = "范围：第一版\n验收项：第一版\n待验项：无";
  writeFileSync(alignmentOutput, proposal(firstText));
  const event = {
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  };
  await source.event({ ...event, id: "four-first" });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (
      (await owner.state()).cards.some((c: { title: string }) => c.title === "确认第四份需求") &&
      worker.entries().length === 0
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const card = (await owner.state()).cards.find((c: { title: string }) => c.title === "确认第四份需求");
  assert.ok(card);
  const callsBefore = readFileSync(piLog, "utf8").trim().split("\n").length;
  writeFileSync(alignmentOutput, proposal("范围：第二版\n验收项：第二版\n待验项：无"));
  await source.event({ ...event, id: "four-second" });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (readFileSync(piLog, "utf8").trim().split("\n").length > callsBefore && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await approveAgreement(card);
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (readFileSync(piLog, "utf8").trim().split("\n").length > callsBefore + 1 && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(JSON.parse(readFileSync(join(home, "agreement.json"), "utf8")).text, firstText);
  rmSync(alignmentOutput);
});

test("failed checks, changed content and lost eligibility never install a commit", async () => {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  config.developmentCheck = [check];
  writeFileSync(configPath, JSON.stringify(config));
  for (const [index, failure] of ["check", "core", "real", "content", "eligibility"].entries()) {
    const id = `ABC-${index + 10}`;
    const next = { ...item, id, rootId: id };
    writeFileSync(itemPath, JSON.stringify(next));
    const title = `确认故障需求 ${id}`;
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
        ask: [
          {
            key: "issue-confirm",
            title,
            text:
              failure === "core"
                ? "范围：头像\n验收项：程序显示 accepted\n待验项：无"
                : failure === "real"
                  ? "范围：头像\n验收项：真机显示\n待验项：核心功能需要真机"
                  : "范围：头像\n验收项：显示\n待验项：无",
            options: ["确认整份约定", "继续讨论"],
          },
        ],
      })}\n\`\`\``,
    );
    writeFileSync(developmentOutput, "已完成开发");
    writeFileSync(developmentEdit, "candidate");
    await source.event({
      id: `failure-${id}`,
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
    });
    const deadline = Date.now() + 15_000;
    let card;
    let alignmentRun;
    while (Date.now() < deadline) {
      await worker.tick();
      const state = await owner.state();
      alignmentRun = state.runs.find((run: { events: { subject: string; type: string }[] }) =>
        run.events.some((event) => event.subject === id && event.type === "issue.ready"),
      );
      card = state.cards.find((c: { title: string; state: string }) => c.title === title && c.state === "open");
      if (card && alignmentRun?.state === "done" && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(card && alignmentRun?.state === "done", `missing open card ${title}: ${JSON.stringify(alignmentRun)}`);
    const worktree = join(home, `hasaki-worktree-${id}-avatar`);
    const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    const action =
      failure === "check"
        ? { fail: true }
        : failure === "core" || failure === "real"
          ? {}
          : failure === "content"
            ? { path: join(worktree, "file"), value: "changed after check began" }
            : { path: itemPath, value: JSON.stringify({ ...next, ownerId: "other" }) };
    writeFileSync(checkAction, JSON.stringify(action));
    await approveAgreement(card);
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      if (
        readFileSync(launchLog, "utf8")
          .trim()
          .split("\n")
          .filter((line) => line === "check").length >=
          index + 2 &&
        worker.entries().length === 0
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(),
      before,
      failure,
    );
    if (failure === "eligibility") {
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "candidate");
      const calls = JSON.parse(readFileSync(cmuxState, "utf8")).calls as string[][];
      assert.ok(calls.some((args) => args.includes("rename-workspace") && args.some((arg) => arg.includes("已停止"))));
      const beforeLaunch = readFileSync(launchLog, "utf8");
      const notices = calls.filter(
        (args) => args.includes("notify") && args.some((arg) => arg.includes("已停止")),
      ).length;
      assert.equal(notices, 1);
      const context = join(home, "stopped-replay.json");
      writeFileSync(
        context,
        JSON.stringify({
          events: [
            {
              id: `replay-${id}`,
              source: "issue-tracker",
              type: "issue.ready",
              detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
            },
          ],
          answers: [],
        }),
      );
      const receiver = join(
        dirname(fileURLToPath(import.meta.url)),
        "../examples/recipes/issue-tracker/receive-run.ts",
      );
      writeFileSync(itemPath, JSON.stringify(next));
      const replay = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context },
        encoding: "utf8",
      });
      assert.equal(replay.status, 0, replay.stderr);
      assert.match(replay.stdout, /已停止/);
      assert.equal(readFileSync(launchLog, "utf8"), beforeLaunch);
      assert.equal(
        JSON.parse(readFileSync(cmuxState, "utf8")).calls.filter(
          (args: string[]) => args.includes("notify") && args.some((arg) => arg.includes("已停止")),
        ).length,
        1,
      );
      assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
      const stateDir = join(repo, ".git", "issue-tracker-workspaces");
      const digest = createHash("sha256").update(id).digest("hex");
      const marker = join(stateDir, `${digest}.stopped.json`);
      const saved = readFileSync(marker, "utf8");
      const alignment = JSON.parse(readFileSync(join(stateDir, `${digest}.alignment.json`), "utf8"));
      const current = JSON.parse(readFileSync(join(stateDir, `${digest}.development-current.json`), "utf8"));
      writeFileSync(
        context,
        JSON.stringify({
          events: [],
          answers: [
            {
              about: `${current.route.reference}\nissue-route:${current.token}`,
              title: current.route.title,
              options: current.route.options,
              choice: 0,
            },
          ],
        }),
      );
      const oldCard = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context },
        encoding: "utf8",
      });
      assert.equal(oldCard.status, 0, oldCard.stderr);
      assert.match(oldCard.stdout, /已停止/);
      assert.equal(readFileSync(marker, "utf8"), saved);
      const command = [
        join(dirname(receiver), "open-session.ts"),
        configPath,
        "/adapter",
        stateDir,
        id,
        alignment.entry.session,
        join(stateDir, "sessions"),
      ];
      const run = (args: string[]) => spawnSync(process.execPath, args, { cwd: worktree, encoding: "utf8" });
      assert.notEqual(run(command).status, 0);
      const challenge = run([...command, "--resume-challenge"]);
      assert.equal(challenge.status, 0, challenge.stderr);
      assert.match(challenge.stdout.trim(), /^[a-f0-9]{64}$/);
      assert.equal(run([...command, "--resume-challenge"]).stdout, challenge.stdout);
      writeFileSync(`${marker}.reported`, "reported\n");
      const materialPath = join(stateDir, `${digest}.materials.json`);
      const materialBaseline = readFileSync(materialPath, "utf8");
      const sourceKeyFile = join(home, "resume-source-key");
      writeFileSync(sourceKeyFile, sourceKey, { mode: 0o600 });
      const collector = join(dirname(receiver), "run.ts");
      const post = async () => {
        const posted = spawn(process.execPath, [collector, "--resume", id, challenge.stdout.trim()], {
          cwd: home,
          env: { PATH: process.env.PATH, ISSUE_TRACKER_HUB_URL: url, ISSUE_TRACKER_SOURCE_KEY_FILE: sourceKeyFile },
          stdio: "pipe",
        });
        const stderr: Buffer[] = [];
        posted.stderr.on("data", (chunk) => stderr.push(chunk));
        assert.equal(
          await new Promise((resolve) => posted.once("close", resolve)),
          0,
          Buffer.concat(stderr).toString(),
        );
      };
      const freshTitle = `恢复后重新确认 ${id}`;
      const freshText = "范围：更新头像\n验收项：显示\n待验项：无";
      const oldOpenTitle = `停止前待确认 ${id}`;
      await source.event({ id: `pre-stop-card-${id}`, type: "issue.ready", subject: id, summary: "Fixture" });
      const oldOpenRun = hub.claimNext("receiver", "pre-stop-card", Date.now() + 5_000);
      assert.ok(oldOpenRun);
      hub.finish(
        oldOpenRun.run,
        oldOpenRun.token,
        {
          outcome: "done",
          summary: "Pre-stop receipt",
          ask: [
            { key: "issue-confirm", title: oldOpenTitle, text: "旧约定", options: ["确认", "继续讨论"] },
            { title: freshTitle, text: freshText, options: ["确认逻辑开发", "继续讨论"] },
          ],
        },
        Date.now() + 5_000,
      );
      const oldFinal = (await owner.state()).cards.find((entry: { title: string }) => entry.title === freshTitle);
      assert.ok(oldFinal);
      await post();
      await post();
      const changed = { ...next, description: "changed requirements after stop" };
      writeFileSync(itemPath, JSON.stringify(changed));
      writeFileSync(
        alignmentOutput,
        `重新整理范围\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: freshTitle, text: freshText, options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
      );
      const syncTrace = join(home, "resume-sync.log");
      const traceModule = join(home, "resume-sync.mjs");
      writeFileSync(
        traceModule,
        `import fs from 'node:fs';
        import {syncBuiltinESMExports} from 'node:module';
        const paths = new Map();
        const {openSync, fsyncSync, renameSync} = fs;
        const log = (...args) => fs.appendFileSync(${JSON.stringify(syncTrace)}, JSON.stringify(args) + '\\n');
        fs.openSync = (path, ...args) => { const fd = openSync(path, ...args); paths.set(fd, path); return fd; };
        fs.fsyncSync = fd => { fsyncSync(fd); log('sync', paths.get(fd)); };
        fs.renameSync = (from, to) => { renameSync(from, to); log('rename', from, to); };
        syncBuiltinESMExports();`,
      );
      let now = Date.now() + 10_000;
      const attempt = (number: number) => {
        const job = hub.claimNext("receiver", `resume-attempt-${number}`, now);
        assert.ok(job);
        assert.deepEqual(
          job.context.events.map((event) => event.type),
          ["issue.resume"],
        );
        const input = join(home, "resume-claim.json");
        writeFileSync(input, JSON.stringify(job.context));
        const receiverEnv = { ...process.env, AGENT_AUTOLOOP_CONTEXT: input, AGENT_AUTOLOOP_RUN: String(job.run) };
        const result = spawnSync(process.execPath, [`--import=${traceModule}`, receiver], {
          cwd: repo,
          env: receiverEnv,
          encoding: "utf8",
        });
        assert.equal(result.status, 0, result.stderr);
        const receipt = resultFrom(readMessage(result.stdout), {});
        assert.ok(receipt.result, result.stderr);
        hub.finish(job.run, job.token, receipt.result, now);
        return { ...result, receiverEnv, receipt: receipt.result };
      };
      writeFileSync(trackerDown, "denied");
      assert.match(attempt(1).stdout, /没跑成/);
      rmSync(trackerDown);
      assert.equal(readFileSync(materialPath, "utf8"), materialBaseline);
      assert.equal(readFileSync(marker, "utf8"), saved);
      now += 301_000;
      const failedLauncher = join(home, "resume-failed-launcher");
      writeFileSync(failedLauncher, `#!/bin/sh\nif [ "$1" = preflight ]; then exec '${launcher}' "$@"; fi\nexit 6\n`, {
        mode: 0o700,
      });
      writeFileSync(configPath, JSON.stringify({ ...config, developmentLauncher: failedLauncher }));
      assert.match(attempt(2).stdout, /没跑成/);
      writeFileSync(configPath, JSON.stringify(config));
      assert.equal(readFileSync(marker, "utf8"), saved);
      assert.equal(readFileSync(launchLog, "utf8"), beforeLaunch);
      now += 601_000;
      const heldLauncher = join(home, "resume-held-launcher");
      const entered = join(home, "resume-launch-entered");
      const release = join(home, "resume-launch-release");
      writeFileSync(
        heldLauncher,
        `#!/bin/sh\nif [ "$1" = preflight ]; then exec '${launcher}' "$@"; fi\necho $$ > '${entered}'\nwhile [ ! -e '${release}' ]; do sleep 0.05; done\nexit 6\n`,
        { mode: 0o700 },
      );
      writeFileSync(configPath, JSON.stringify({ ...config, developmentLauncher: heldLauncher }));
      const receiverEnv = { ...process.env, AGENT_AUTOLOOP_CONTEXT: join(home, "resume-claim.json") };
      const held = spawn(process.execPath, [receiver], { cwd: repo, env: receiverEnv, stdio: "ignore" });
      const exited = new Promise((resolve) => held.once("exit", (_code, signal) => resolve(signal)));
      try {
        for (let i = 0; i < 150 && !existsSync(entered); i++) await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(existsSync(entered));
        assert.ok(held.kill("SIGKILL"));
        assert.equal(await exited, "SIGKILL");
        writeFileSync(configPath, JSON.stringify(config));
        const concurrent = spawnSync(process.execPath, [receiver], { cwd: repo, env: receiverEnv, encoding: "utf8" });
        assert.match(concurrent.stdout, /没跑成/);
        assert.match(concurrent.stderr, /database is locked/);
        assert.equal(readFileSync(launchLog, "utf8"), beforeLaunch);
      } finally {
        writeFileSync(release, "exit");
        writeFileSync(configPath, JSON.stringify(config));
        const pid = existsSync(entered) ? Number(readFileSync(entered, "utf8")) : 0;
        if (pid > 0) {
          for (let i = 0; i < 150; i++) {
            try {
              process.kill(pid, 0);
            } catch {
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        }
      }
      const actionable = readFileSync(alignmentOutput, "utf8");
      writeFileSync(alignmentOutput, "没事可做：未生成确认卡片");
      assert.match(attempt(3).stdout, /没跑成/);
      assert.equal(readFileSync(marker, "utf8"), saved);
      writeFileSync(alignmentOutput, actionable);
      now += 1_201_000;
      const resumed = attempt(4);
      assert.match(resumed.stdout, new RegExp(freshTitle), resumed.stderr);
      assert.equal(readFileSync(marker, "utf8"), saved);
      assert.equal(readFileSync(launchLog, "utf8"), `${beforeLaunch}alignment\nalignment\n`);
      const duplicate = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        env: resumed.receiverEnv,
        encoding: "utf8",
      });
      assert.equal(duplicate.stdout, resumed.stdout, duplicate.stderr);
      assert.equal(readFileSync(launchLog, "utf8"), `${beforeLaunch}alignment\nalignment\n`);
      const resumedArgs = JSON.parse(readFileSync(piLog, "utf8").trim().split("\n").at(-1)!);
      assert.equal(resumedArgs[resumedArgs.indexOf("--session-id") + 1], alignment.entry.session);
      assert.deepEqual(JSON.parse(readFileSync(join(stateDir, `${digest}.alignment.json`), "utf8")), alignment);
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "candidate");
      const freshCard = (await owner.state()).cards.find(
        (entry: { id: number; title: string }) => entry.title === freshTitle && entry.id !== oldFinal.id,
      );
      assert.ok(freshCard);
      await owner.answer(freshCard.id, { choice: 1 });
      const designTime = Date.now() + 5_000;
      const design = hub.claimNext("receiver", "resume-design", designTime);
      assert.ok(design);
      const designInput = join(home, "resume-design.json");
      const answer = design.context.answers[0];
      assert.ok(answer);
      const token = "a".repeat(64);
      const wake = `issue-pending:${token}`;
      const pending = join(stateDir, "pending-dispatches");
      mkdirSync(pending, { recursive: true });
      writeFileSync(join(pending, `${token}.json`), JSON.stringify({ reference: answer.about.split("\n")[0], answer }));
      const designContext = {
        ...design.context,
        answers: [],
        timers: [{ key: wake, about: wake, at: new Date(designTime).toISOString() }],
      };
      writeFileSync(designInput, JSON.stringify(designContext));
      const selectedEnv = {
        ...process.env,
        AGENT_AUTOLOOP_CONTEXT: designInput,
        AGENT_AUTOLOOP_RUN: String(design.run),
      };
      const selected = spawnSync(process.execPath, [`--import=${traceModule}`, receiver], {
        cwd: repo,
        env: selectedEnv,
        encoding: "utf8",
      });
      assert.equal(selected.status, 0, selected.stderr);
      const selectedReceipt = resultFrom(readMessage(selected.stdout), {}).result;
      assert.ok(selectedReceipt, selected.stderr);
      const selectedReplay = spawnSync(process.execPath, [receiver], { cwd: repo, env: selectedEnv, encoding: "utf8" });
      assert.equal(selectedReplay.stdout, selected.stdout, selectedReplay.stderr);
      const checkpoint = join(realpathSync(stateDir), "turns", `${design.run}.json`);
      const key = createHash("sha256").update(`issue-receiver-pending:${wake}`).digest("hex");
      assert.deepEqual(JSON.parse(readFileSync(checkpoint, "utf8")), { key, pending: wake });
      const cached = join(realpathSync(stateDir), "receipts", `${key}.txt`);
      const cachedInventory = readFileSync(`${cached}.inputs`, "utf8");
      const cachedReceipt = readFileSync(cached, "utf8");
      const added = {
        ...design.context.events[0],
        id: "merged-after-design",
        source: "issue-tracker",
        type: "issue.ready",
        detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
      };
      writeFileSync(designInput, JSON.stringify({ ...designContext, events: [...designContext.events, added] }));
      const replayTraceOffset = readFileSync(syncTrace, "utf8").length;
      const mergedReplay = spawnSync(process.execPath, [`--import=${traceModule}`, receiver], {
        cwd: repo,
        env: selectedEnv,
        encoding: "utf8",
      });
      const merged = resultFrom(readMessage(mergedReplay.stdout), {}).result;
      assert.deepEqual(merged?.ask, selectedReceipt.ask, mergedReplay.stderr);
      assert.equal(merged?.later?.length, 1);
      const deferred = merged?.later?.[0]?.about?.split(":")[1];
      assert.ok(deferred);
      const pendingPath = join(pending, `${deferred}.json`);
      const { reference } = JSON.parse(readFileSync(pendingPath, "utf8"));
      const dispatchPath = join(stateDir, "dispatches", `${reference.split(":")[1]}.json`);
      assert.equal(JSON.parse(readFileSync(dispatchPath, "utf8")).id, added.id);
      const durability = readFileSync(syncTrace, "utf8")
        .slice(replayTraceOffset)
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      for (const path of [dispatchPath, pendingPath]) {
        const target = join(realpathSync(stateDir), path.slice(stateDir.length));
        const renamed = durability.findIndex(([op, , to]) => op === "rename" && to === target);
        assert.ok(renamed >= 0, target);
        const temporary = durability[renamed][1];
        assert.ok(
          durability.slice(0, renamed).some(([op, name]) => op === "sync" && name === temporary),
          target,
        );
        assert.ok(
          durability.slice(renamed + 1).some(([op, name]) => op === "sync" && name === dirname(target)),
          target,
        );
      }
      const canonicalParent = realpathSync(stateDir);
      assert.ok(durability.some(([op, path]) => op === "sync" && path === canonicalParent));
      assert.equal(readFileSync(cached, "utf8"), cachedReceipt);
      assert.equal(readFileSync(`${cached}.inputs`, "utf8"), cachedInventory);
      assert.ok(merged);
      const deferredTimer = merged.later?.[0];
      assert.ok(deferredTimer?.at);
      hub.finish(design.run, design.token, merged, designTime);
      hub.tick(Math.max(designTime, Date.parse(deferredTimer.at)));
      const confirm = (await owner.state()).cards.find(
        (entry: { id: number; title: string; state: string }) =>
          entry.title === freshTitle && entry.id !== oldFinal.id && entry.state === "open",
      );
      assert.ok(confirm, "an identical pre-stop final card must not suppress recovery confirmation");
      assert.deepEqual(confirm.options, oldFinal.options);
      assert.equal(confirm.text, oldFinal.text);
      assert.equal(readFileSync(marker, "utf8"), saved);
      writeFileSync(developmentOutput, "没事可做：保留改动");
      await owner.answer(confirm.id, { choice: 0 });
      const confirmationTime = Date.now() + 5_000;
      const confirmation = hub.claimNext("receiver", "resume-confirmation", confirmationTime);
      assert.ok(confirmation);
      assert.ok(confirmation.context.answers.some((answer) => answer.card === confirm.id));
      assert.deepEqual(
        confirmation.context.timers.map((timer) => timer.key),
        [deferredTimer.key],
      );
      const confirmationInput = join(home, "resume-confirmation.json");
      writeFileSync(confirmationInput, JSON.stringify(confirmation.context));
      const confirmationEnv = {
        ...process.env,
        AGENT_AUTOLOOP_CONTEXT: confirmationInput,
        AGENT_AUTOLOOP_RUN: String(confirmation.run),
      };
      const runConfirmation = () =>
        spawnSync(process.execPath, [`--import=${traceModule}`, receiver], {
          cwd: repo,
          env: confirmationEnv,
          encoding: "utf8",
        });
      const confirmed = runConfirmation();
      assert.equal(confirmed.status, 0, confirmed.stderr);
      const confirmationReplay = runConfirmation();
      assert.equal(confirmationReplay.status, 0, confirmationReplay.stderr);
      assert.equal(confirmationReplay.stdout, confirmed.stdout, confirmationReplay.stderr);
      const confirmationResult = resultFrom(readMessage(confirmationReplay.stdout), {}).result;
      assert.ok(confirmationResult, confirmationReplay.stderr);
      const confirmationKey = createHash("sha256").update(`issue-receiver-pending:${deferredTimer.key}`).digest("hex");
      const confirmationCache = join(stateDir, "receipts", `${confirmationKey}.txt`);
      const cachedConfirmation = readFileSync(confirmationCache, "utf8");
      const replacement = confirmationResult.later?.[0];
      assert.ok(replacement?.at);
      const changedWake = JSON.stringify({
        ...replacement,
        at: new Date(Date.parse(replacement.at) + 1).toISOString(),
      });
      const cachedWake = JSON.stringify(replacement);
      assert.ok(cachedConfirmation.includes(cachedWake));
      writeFileSync(confirmationCache, cachedConfirmation.replace(cachedWake, changedWake));
      const conflictingReplay = runConfirmation();
      assert.match(conflictingReplay.stderr, /Pending dispatch timer conflicts with receipt/);
      assert.ok(readMessage(conflictingReplay.stdout).receipt?.ask);
      assert.equal(readMessage(conflictingReplay.stdout).receipt?.later, undefined);
      writeFileSync(confirmationCache, cachedConfirmation);
      hub.finish(confirmation.run, confirmation.token, confirmationResult, confirmationTime);
      assert.equal(existsSync(marker), false);
      const wakeTime = Math.max(confirmationTime, Date.now());
      hub.tick(wakeTime);
      const deferredJob = hub.claimNext("receiver", "merged-dispatch-consumer", wakeTime);
      assert.ok(deferredJob, "the fired wake must be replaced after deferring the dispatch again");
      assert.equal(deferredJob.context.answers.length, 0);
      writeFileSync(designInput, JSON.stringify(deferredJob.context));
      const consumerEnv = { ...selectedEnv, AGENT_AUTOLOOP_RUN: String(deferredJob.run) };
      const consume = () => spawnSync(process.execPath, [receiver], { cwd: repo, env: consumerEnv, encoding: "utf8" });
      const launchesBeforeDispatch = readFileSync(launchLog, "utf8");
      writeFileSync(itemPath, JSON.stringify(next));
      writeFileSync(alignmentOutput, "没事可做：排队派单已核对");
      const consumed = consume();
      const consumedReceipt = resultFrom(readMessage(consumed.stdout), {}).result;
      assert.equal(consumed.status, 0, consumed.stderr);
      assert.equal(consumedReceipt?.summary, "排队派单已核对", consumed.stderr);
      const launchesAfterDispatch = readFileSync(launchLog, "utf8");
      assert.equal(launchesAfterDispatch, `${launchesBeforeDispatch}alignment\n`);
      const replayed = consume();
      assert.equal(replayed.stdout, consumed.stdout, replayed.stderr);
      assert.equal(readFileSync(launchLog, "utf8"), launchesAfterDispatch);
      hub.finish(deferredJob.run, deferredJob.token, consumedReceipt, wakeTime);
      hub.tick(wakeTime);
      assert.equal(hub.claimNext("receiver", "duplicate-dispatch-consumer", wakeTime), null);
      const canonicalState = realpathSync(stateDir);
      const pointer = join(canonicalState, `${digest}.agreement-current.json`);
      const agreements = join(canonicalState, "agreements");
      const canonicalMarker = join(canonicalState, `${digest}.stopped.json`);
      const accepted = join(agreements, `${digest}.${readFileSync(pointer, "utf8")}`);
      const trace: string[][] = readFileSync(syncTrace, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const checkpointIndex = trace.findIndex(([action, , to]) => action === "rename" && to === checkpoint);
      const designInventory = trace.findIndex(([action, , to]) => action === "rename" && to === `${cached}.inputs`);
      assert.ok(checkpointIndex >= 0 && designInventory > checkpointIndex, "checkpoint must precede input inventory");
      assert.ok(
        trace
          .slice(0, checkpointIndex)
          .some(([action, path]) => action === "sync" && path === trace[checkpointIndex][1]),
      );
      assert.ok(
        trace
          .slice(checkpointIndex + 1, designInventory)
          .some(([action, path]) => action === "sync" && path === join(canonicalState, "turns")),
      );
      assert.ok(
        trace
          .slice(checkpointIndex + 1, designInventory)
          .some(([action, path]) => action === "sync" && path === canonicalState),
      );
      const archiveIndex = trace.findIndex(
        ([action, , to]) => action === "rename" && to?.startsWith(`${canonicalMarker}.recovered-`),
      );
      const pointerIndex = trace.findIndex(([action, , to]) => action === "rename" && to === pointer);
      assert.ok(pointerIndex >= 0 && archiveIndex > pointerIndex);
      assert.equal(trace.filter(([action, , to]) => action === "rename" && to === pointer).length, 1);
      assert.ok(
        trace.slice(0, pointerIndex).some(([action, path]) => action === "sync" && path === `${accepted}.json`),
      );
      assert.ok(
        trace.slice(0, pointerIndex).some(([action, path]) => action === "sync" && path === `${accepted}.binding.json`),
      );
      assert.ok(trace.slice(0, pointerIndex).some(([action, path]) => action === "sync" && path === agreements));
      assert.ok(
        trace
          .slice(pointerIndex + 1, archiveIndex)
          .some(([action, path]) => action === "sync" && path === canonicalState),
      );
      const handledIndex = trace.findIndex(
        ([action, , to]) => action === "rename" && to === join(canonicalState, `${digest}.resume-receipt`),
      );
      assert.ok(handledIndex >= 0);
      const firstRoute = resumed.receipt.ask?.[0]?.about?.split("issue-route:")[1];
      const finalRoute = selectedReceipt.ask?.[0]?.about?.split("issue-route:")[1];
      assert.ok(firstRoute);
      assert.ok(finalRoute);
      const routes = join(canonicalState, "agreement-routes");
      const receipts = join(canonicalState, "receipts");
      for (const [route, end] of [
        [firstRoute, handledIndex],
        [finalRoute, pointerIndex],
      ] as const) {
        const routePath = join(routes, `${route}.json`);
        const installed = trace.findIndex(([action, , to]) => action === "rename" && to === routePath);
        assert.ok(installed >= 0 && installed < end, "confirmation route must be installed before consumption");
        assert.ok(
          trace.slice(0, installed).some(([action, path]) => action === "sync" && path?.startsWith(`${routePath}.`)),
        );
        const receipt = trace.findIndex(
          ([action, , to], index) =>
            index > installed && action === "rename" && to?.startsWith(`${receipts}/`) && to.endsWith(".txt"),
        );
        assert.ok(receipt > installed && receipt < end);
        const inventoryPath = `${trace[receipt][2]}.inputs`;
        const inventory = trace.findLastIndex(
          ([action, , to], index) => index < receipt && action === "rename" && to === inventoryPath,
        );
        assert.ok(inventory >= 0, "input inventory must be installed before its receipt");
        assert.ok(
          trace.slice(0, inventory).some(([action, path]) => action === "sync" && path === trace[inventory][1]),
        );
        assert.ok(
          trace.slice(inventory + 1, receipt).some(([action, path]) => action === "sync" && path === receipts),
          "input inventory directory entry must be synced before its receipt",
        );
        assert.ok(
          trace
            .slice(installed + 1, receipt)
            .some(([action, path]) => action === "sync" && path?.startsWith(`${receipts}/`)),
        );
        assert.ok(trace.slice(installed + 1, receipt).some(([action, path]) => action === "sync" && path === routes));
        assert.ok(trace.slice(receipt + 1, end).some(([action, path]) => action === "sync" && path === receipts));
      }
      assert.equal(existsSync(`${marker}.reported`), false);
      assert.equal(existsSync(`${marker}.notified`), false);
      assert.equal(existsSync(`${marker}.cancelled`), false);
      for (let i = 0; i < 150 && worker.entries().length; i++) {
        await worker.tick();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const afterConfirmation = readFileSync(launchLog, "utf8");
      const obsolete = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context },
        encoding: "utf8",
      });
      assert.match(obsolete.stdout, /旧卡片已失效/);
      assert.equal(readFileSync(launchLog, "utf8"), afterConfirmation);
      writeFileSync(itemPath, JSON.stringify({ ...changed, ownerId: "other" }));
      assert.notEqual(run(command).status, 0);
      assert.ok(existsSync(marker));
      const nextChallenge = run([...command, "--resume-challenge"]);
      assert.equal(nextChallenge.status, 0, nextChallenge.stderr);
      assert.notEqual(nextChallenge.stdout, challenge.stdout);
      const oldRequest = spawnSync(process.execPath, [receiver], {
        cwd: repo,
        env: { ...resumed.receiverEnv, AGENT_AUTOLOOP_RUN: undefined },
        encoding: "utf8",
      });
      assert.match(oldRequest.stdout, /恢复请求已过期/);
      assert.equal(readFileSync(launchLog, "utf8"), afterConfirmation);
    }
    rmSync(checkAction);
  }
  rmSync(alignmentOutput);
  rmSync(developmentOutput);
  rmSync(developmentEdit);
});

for (const scenario of [
  "length",
  "display",
  "conflict",
  "conflict-coalesced",
  "stale-mixed",
  "stale-alone",
  "reopen",
  "pause",
] as const) {
  const stale = scenario.startsWith("stale-");
  test(`stopped recovery routes ${scenario} answers to the original alignment session`, async () => {
    const id = `RECOVERY-${scenario}`;
    const next = { ...item, id, rootId: id };
    const prior = [itemPath, configPath, pi, alignmentOutput].map(
      (path) => [path, existsSync(path) ? readFileSync(path) : undefined] as const,
    );
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const state = join(repo, ".git", "issue-tracker-workspaces");
    const digest = createHash("sha256").update(id).digest("hex");
    const marker = join(state, `${digest}.stopped.json`);
    const stopped = JSON.stringify({ id, title: next.title, verified: true });
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const revision = join(home, `${id}-revision`);
    const question = { title: `${id} checkpoint`, text: "核对资料", options: ["继续", "稍后"] };
    const conflict = {
      key: "issue-material-conflict:avatar",
      title: `${id} conflict`,
      text: "工单要求显示所有头像，设计稿只显示预览头像。请选择。",
      options: ["显示所有头像", "继续讨论"],
    };
    const draft = (title: string, size = 2) => ({
      key: "issue-confirm",
      title,
      text: `范围：头像\n验收项：显示所有头像${"细".repeat(size)}\n待验项：无`,
      options: ["确认整份约定", "继续讨论"],
    });
    const output = (...ask: { title: string; text: string; options: string[]; key?: string }[]) =>
      writeFileSync(
        alignmentOutput,
        `待你处理：核对资料\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask })}\n\`\`\`\n`,
      );
    const open = async (title: string) =>
      (await owner.state()).cards.filter(
        (card: { title: string; state: string }) => card.title === title && card.state === "open",
      );
    let claim = 0;
    const receive = (replayPause = false, expectedOutcome = "done", replayExact = false) => {
      const now = Date.now() + 5_000;
      const job = hub.claimNext("receiver", `${id}-${++claim}`, now);
      assert.ok(job);
      const input = join(home, `${id}-input.json`);
      writeFileSync(input, JSON.stringify(job.context));
      const runReceiver = () =>
        spawnSync(process.execPath, [receiver], {
          cwd: repo,
          env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: input, AGENT_AUTOLOOP_RUN: String(job.run) },
          encoding: "utf8",
        });
      const result = runReceiver();
      assert.equal(result.status, 0, result.stderr);
      const receipt = resultFrom(readMessage(result.stdout), {}).result;
      assert.ok(receipt, result.stderr);
      assert.equal(receipt.outcome, expectedOutcome, `${result.stdout}\n${result.stderr}`);
      if (replayPause) {
        const extra = {
          ...job.context.events[0],
          id: `${id}-coalesced`,
          source: "issue-tracker",
          type: "issue.ready",
          subject: id,
          detail: JSON.stringify({ id, title: next.title, excluded: [], unassigned: [] }),
        };
        writeFileSync(input, JSON.stringify({ ...job.context, events: [...job.context.events, extra] }));
        const replay = runReceiver();
        assert.equal(replay.status, 0, replay.stderr);
        assert.equal(replay.stdout, result.stdout, replay.stderr);
        const token = /issue-continuation:([a-f0-9]{64})/.exec(replay.stdout)?.[1];
        assert.ok(token);
        const continuation = JSON.parse(readFileSync(join(state, "continuations", `${token}.json`), "utf8"));
        assert.ok(continuation.pendingTimers?.length, "coalesced input must remain reachable from the pause card");
      }
      if (replayExact) {
        const launches = readFileSync(piLog, "utf8");
        const replay = runReceiver();
        assert.equal(replay.status, 0, replay.stderr);
        assert.equal(replay.stdout, result.stdout);
        assert.equal(readFileSync(piLog, "utf8"), launches);
      }
      hub.finish(job.run, job.token, receipt, now);
      return result.stdout;
    };
    const answer = async (title: string, choice = 0) => {
      const cards = await open(title);
      assert.equal(cards.length, 1, title);
      await owner.answer(cards[0].id, { choice });
      receive();
      return cards[0].id as number;
    };
    const shorteningTitle = "请精简需求约定";
    let unrelatedCard: number | undefined;
    try {
      if (scenario === "length") {
        const other = `${id}-unrelated`;
        await source.event({ id: other, type: "issue.ready", subject: other, summary: "ready" });
        const now = Date.now() + 5_000;
        const job = hub.claimNext("receiver", other, now);
        assert.equal(job?.context.events[0]?.subject, other);
        assert.ok(job);
        hub.finish(
          job.run,
          job.token,
          {
            outcome: "done",
            ask: [{ title: shorteningTitle, text: "Unrelated agreement", options: ["继续对齐", "稍后处理"] }],
          },
          now,
        );
        unrelatedCard = hub.all<{ id: number }>("SELECT id FROM cards WHERE run_id=?", [job.run])[0]?.id;
        assert.ok(unrelatedCard);
      }
      writeFileSync(itemPath, JSON.stringify(next));
      writeFileSync(revision, "fixture-revision");
      writeFileSync(
        configPath,
        JSON.stringify({
          ...config,
          frontendSkill: "/ship-frontend",
          designReferences: { ...config.designReferences, [id]: `design://${id}` },
          designVerifier: [
            process.execPath,
            "-e",
            `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(revision)}))`,
            "--",
          ],
        }),
      );
      writeFileSync(
        pi,
        readFileSync(pi, "utf8").replace(
          "if(!process.argv.includes('rpc'))",
          "if(process.argv.includes('读取随本轮输入提供的资料，核对约定和裁定。')) {console.log(JSON.parse(readFileSync(3,'utf8')).digest); process.exit(0);} if(!process.argv.includes('rpc'))",
        ),
      );
      output({ ...question, title: `${id} initial` });
      await source.event({
        id,
        type: "issue.ready",
        subject: id,
        summary: "ready",
        detail: JSON.stringify({ id, title: next.title, excluded: [], unassigned: [] }),
      });
      receive();
      assert.ok((await open(`${id} initial`)).length, "initial dispatch must launch A");
      const alignmentPath = join(state, `${digest}.alignment.json`);
      const original = readFileSync(alignmentPath, "utf8");
      const { entry } = JSON.parse(original);
      writeFileSync(marker, stopped);
      const calls = () =>
        (JSON.parse(readFileSync(cmuxState, "utf8")).calls as string[][]).filter((args) =>
          args.includes("new-workspace"),
        ).length;
      const before = calls();
      const postResume = async () => {
        const challenge = execFileSync(
          process.execPath,
          [
            join(dirname(receiver), "open-session.ts"),
            configPath,
            "/adapter",
            state,
            id,
            entry.session,
            join(state, "sessions"),
            "--resume-challenge",
          ],
          { cwd: join(home, `hasaki-worktree-${id}-avatar`), encoding: "utf8" },
        ).trim();
        const sourceKeyFile = join(home, `${id}.key`);
        writeFileSync(sourceKeyFile, sourceKey, { mode: 0o600 });
        const posted = spawn(process.execPath, [join(dirname(receiver), "run.ts"), "--resume", id, challenge], {
          cwd: home,
          env: { PATH: process.env.PATH, ISSUE_TRACKER_HUB_URL: url, ISSUE_TRACKER_SOURCE_KEY_FILE: sourceKeyFile },
          stdio: "ignore",
        });
        assert.equal(await new Promise((resolve) => posted.once("close", resolve)), 0);
        return challenge;
      };
      const long = draft(`${id} draft`, scenario === "length" ? 3950 : 3970);
      if (scenario === "length") output(long);
      else if (scenario === "reopen") output(draft(`${id} before reopen`));
      else output(conflict, question);
      const challenge = await postResume();
      if (scenario === "pause") {
        writeFileSync(
          configPath,
          JSON.stringify({ ...JSON.parse(readFileSync(configPath, "utf8")), interactiveAlignment: true }),
        );
        writeFileSync(`${cmuxState}.async-fixture`, "");
        writeFileSync(alignmentOutput, "fixture-pause");
        try {
          assert.match(receive(true), /需求对齐已暂停/);
          assert.equal(readFileSync(marker, "utf8"), stopped);
          assert.equal((await open("需求对齐已暂停")).length, 1);
          output(draft(`${id} after pause`));
          await answer("需求对齐已暂停");
          assert.equal((await open(`${id} after pause`)).length, 1);
          const argv = JSON.parse(readFileSync(piLog, "utf8").trim().split("\n").at(-1)!);
          assert.equal(argv[argv.indexOf("--session-id") + 1], entry.session);
          writeFileSync(alignmentOutput, "fixture-pause");
          writeFileSync(marker, JSON.stringify({ ...JSON.parse(stopped), title: "Second stop" }));
          const second = await postResume();
          assert.notEqual(second, challenge);
          receive();
          const [old] = await open("需求对齐已暂停");
          assert.ok(old);
          writeFileSync(marker, JSON.stringify({ ...JSON.parse(stopped), title: "Third stop" }));
          assert.notEqual(await postResume(), second);
          receive();
          const pausedCards = await open("需求对齐已暂停");
          assert.equal(pausedCards.length, 2, "new stop must issue its own pause card");
          const current = pausedCards.find((card: { id: number }) => card.id !== old.id);
          assert.ok(current);
          output(draft(`${id} after new stop`));
          await owner.answer(old.id, { choice: 1 });
          await owner.answer(current.id, { choice: 0 });
          receive();
          assert.equal(
            (await open(`${id} after new stop`)).length,
            1,
            "stale answer must not swallow the current resume",
          );
          return;
        } finally {
          rmSync(`${cmuxState}.async-fixture`, { force: true });
        }
      }
      receive();
      const completed = draft(`${id} final`);
      if (scenario === "reopen") {
        await answer(`${id} before reopen`, 1);
        const [final] = await open(`${id} before reopen`);
        assert.ok(final);
        assert.deepEqual(final.options, ["确认逻辑开发", "继续讨论"]);
        output(completed);
        assert.equal((await owner.answer(final.id, { choice: 1 })).changed, true);
        assert.equal((await owner.answer(final.id, { choice: 0 })).changed, false);
        receive(false, "done", true);
        assert.equal((await owner.answer(final.id, { choice: 1 })).changed, false);
        assert.equal((await owner.state()).totals.queued, 0);
      } else if (stale) {
        const obsolete = (await open(conflict.title))[0];
        const sibling = (await open(question.title))[0];
        assert.ok(obsolete);
        assert.ok(sibling);
        writeFileSync(revision, "updated-fixture-revision");
        output({ ...conflict, title: `${id} refreshed conflict` });
        if (scenario === "stale-mixed") await owner.answer(obsolete.id, { choice: 0 });
        await owner.answer(sibling.id, { choice: 0 });
        receive();
        assert.equal((await open(`${id} refreshed conflict`)).length, 1);
        if (scenario === "stale-mixed") {
          const material = JSON.parse(readFileSync(join(state, `${digest}.materials.json`), "utf8"));
          assert.deepEqual(
            material.answers.map((answer: { card: number }) => answer.card),
            [sibling.id],
          );
        } else {
          const launches = readFileSync(piLog, "utf8");
          await owner.answer(obsolete.id, { choice: 0 });
          assert.match(receive(), /旧卡片已失效/);
          assert.equal(readFileSync(piLog, "utf8"), launches);
        }
      } else if (scenario === "length") {
        const draftCard = await answer(long.title);
        const [draftAnswerRun] = answerRuns(draftCard);
        assert.ok(draftAnswerRun);
        const shortening = hub.all<{ id: number }>("SELECT id FROM cards WHERE run_id=? AND title=? AND state=?", [
          draftAnswerRun.id,
          shorteningTitle,
          "open",
        ]);
        assert.equal(shortening.length, 1, shorteningTitle);
        output(completed);
        await owner.answer(shortening[0].id, { choice: 0 });
        receive();
        assert.ok((await open(shorteningTitle)).some((card: { id: number }) => card.id === unrelatedCard));
      } else {
        if (scenario === "conflict" || scenario === "conflict-coalesced") {
          const second = { ...conflict, key: "issue-material-conflict:layout", title: `${id} layout` };
          const originalCard = (await open(conflict.title))[0];
          assert.ok(originalCard);
          output(conflict, second, draft(`${id} blocked draft`));
          await answer(question.title);
          assert.deepEqual(
            (await open(conflict.title)).map((card: { id: number }) => card.id),
            [originalCard.id],
          );
          const secondCard = (await open(second.title))[0];
          assert.ok(secondCard);
          assert.equal((await open(`${id} blocked draft`)).length, 0);
          output(completed);
          await owner.answer(originalCard.id, { choice: 0 });
          if (scenario === "conflict") {
            receive();
            assert.equal((await open(completed.title)).length, 0, "one ruling cannot authorize the whole agreement");
          }
          await owner.answer(secondCard.id, { choice: 0 });
          receive();
        } else {
          output(long);
          await answer(conflict.title);
          const displays = join(state, "agreements");
          const display = readdirSync(displays).find((name) => name.startsWith(`${digest}.`) && name.endsWith(".txt"));
          assert.ok(display);
          rmSync(join(displays, display));
          await answer(long.title);
          output(completed);
          await answer("请重新确认完整约定");
        }
      }
      if (!stale)
        assert.equal(
          (await open(completed.title)).length,
          1,
          "the answer must resume alignment and produce a new draft",
        );
      const argv = JSON.parse(readFileSync(piLog, "utf8").trim().split("\n").at(-1)!);
      assert.equal(argv[argv.indexOf("--session-id") + 1], entry.session);
      assert.equal(readFileSync(alignmentPath, "utf8"), original);
      assert.equal(readFileSync(marker, "utf8"), stopped);
      assert.equal(calls(), before);
    } finally {
      if (unrelatedCard !== undefined) hub.resolve(unrelatedCard, "fixture cleanup", "owner");
      for (const [path, contents] of prior) {
        if (contents) writeFileSync(path, contents);
        else rmSync(path, { force: true });
      }
    }
  });
}

test("manual stop wins the shared lock before approved development and installation", async () => {
  const next = { ...item, id: "RACE-STOP-05", rootId: "RACE-STOP-05" };
  const title = "并发停止前确认需求";
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：头像\n验收项：显示\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  await source.event({
    id: "race-stop-approved",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  });
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    if (
      (await owner.state()).cards.some((card: { title: string }) => card.title === title) &&
      worker.entries().length === 0
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const card = (await owner.state()).cards.find((entry: { title: string }) => entry.title === title);
  assert.ok(card);
  const confirmation = await chooseDesign(card);
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  const digest = createHash("sha256").update(next.id).digest("hex");
  const saved = JSON.parse(readFileSync(join(stateDir, `${digest}.alignment.json`), "utf8"));
  const stoppedPi = join(home, "race-stopped-pi");
  const entered = join(home, "race-stop-entered");
  const release = join(home, "race-stop-release");
  writeFileSync(
    stoppedPi,
    `#!${process.execPath}\nconst fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(entered)},''); while(!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10); fs.writeFileSync(process.env.ISSUE_TRACKER_RECEIVER_OUTPUT,JSON.stringify({ineligible:true,item:{id:${JSON.stringify(next.id)},title:'Avatar'}}));`,
    { mode: 0o700 },
  );
  const manualArgs = [
    join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/open-session.ts"),
    configPath,
    "/fake/adapter",
    stateDir,
    next.id,
    saved.entry.session,
    join(stateDir, "sessions"),
  ];
  const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: saved.path, encoding: "utf8" });
  const launches = readFileSync(launchLog, "utf8");
  const manual = spawn(process.execPath, manualArgs, {
    cwd: saved.path,
    env: { ...process.env, ISSUE_TRACKER_PI: stoppedPi },
    stdio: "ignore",
  });
  const finished = new Promise<number | null>((resolve, reject) => {
    manual.once("error", reject);
    manual.once("exit", resolve);
  });
  try {
    for (let i = 0; i < 200 && !existsSync(entered); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(existsSync(entered), "manual stop acquired the alignment lock");
    await owner.answer(confirmation.id, { choice: 0 });
    writeFileSync(release, "");
    assert.notEqual(await finished, 0);
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      if (existsSync(join(stateDir, `${digest}.stopped.json`)) && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(existsSync(join(stateDir, `${digest}.stopped.json`)));
    assert.equal(readFileSync(launchLog, "utf8"), launches);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: saved.path, encoding: "utf8" }), before);
  } finally {
    manual.kill();
    rmSync(alignmentOutput, { force: true });
  }
});

test("a reassigned item stops before resuming an approved session", async () => {
  const next = { ...item, id: "STOP-205", rootId: "STOP-205" };
  const title = "停止前确认需求";
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：头像\n验收项：显示\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  await source.event({
    id: "stop-before-resume",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  });
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    if (
      (await owner.state()).cards.some((card: { title: string }) => card.title === title) &&
      worker.entries().length === 0
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const card = (await owner.state()).cards.find((entry: { title: string }) => entry.title === title);
  assert.ok(card);
  const worktree = join(home, "hasaki-worktree-STOP-205-avatar");
  writeFileSync(join(worktree, "file"), "existing edits");
  const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  const launches = readFileSync(launchLog, "utf8");
  const priorNotices = (JSON.parse(readFileSync(cmuxState, "utf8")).calls as string[][]).filter(
    (args) => args.includes("notify") && args.some((arg) => arg.includes("工作项已停止")),
  ).length;
  writeFileSync(itemPath, JSON.stringify({ ...next, status: "COMPLETED" }));
  await owner.answer(card.id, { choice: 1 });
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    const calls = JSON.parse(readFileSync(cmuxState, "utf8")).calls as string[][];
    if (
      calls.some(
        (args) =>
          args.includes("rename-workspace") && args.some((arg) => arg.includes("STOP-205") && arg.includes("已停止")),
      ) &&
      worker.entries().length === 0
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(readFileSync(launchLog, "utf8"), launches);
  assert.equal(readFileSync(join(worktree, "file"), "utf8"), "existing edits");
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
  const calls = JSON.parse(readFileSync(cmuxState, "utf8")).calls as string[][];
  assert.ok(
    calls.some(
      (args) =>
        args.includes("rename-workspace") && args.some((arg) => arg.includes("STOP-205") && arg.includes("已停止")),
    ),
  );
  assert.equal(
    calls.filter((args) => args.includes("notify") && args.some((arg) => arg.includes("工作项已停止"))).length,
    priorNotices + 1,
  );
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  assert.ok(existsSync(join(stateDir, `${createHash("sha256").update(next.id).digest("hex")}.alignment.json`)));
  rmSync(alignmentOutput);
});

test("a question mentioning agreement sections cannot authorize development", async () => {
  const next = { ...item, id: "ABC-20", rootId: "ABC-20" };
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `请确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({
      ask: [
        {
          key: "issue-confirm",
          title: "确认问题",
          text: "范围、验收项和待验项需要调整吗？",
          options: ["确认整份约定", "继续讨论"],
        },
      ],
    })}\n\`\`\``,
  );
  const before = readFileSync(launchLog, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line === "development").length;
  await source.event({
    id: "question-only",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  });
  for (let i = 0; i < 150; i++) {
    await worker.tick();
    if (
      (await owner.state()).cards.some((c: { title: string }) => c.title === "请核对工作项和访问权限") &&
      worker.entries().length === 0
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(
    (await owner.state()).cards.some((c: { title: string }) => c.title === "确认问题"),
    false,
  );
  assert.equal(
    readFileSync(launchLog, "utf8")
      .trim()
      .split("\n")
      .filter((line) => line === "development").length,
    before,
  );
  rmSync(alignmentOutput);
});

test("receiver recovers a moved task ref without running development twice", async () => {
  const next = { ...item, id: "ABC-31", rootId: "ABC-31" };
  const child = {
    ...item,
    id: "ABC-31-child",
    rootId: next.id,
    parentId: next.id,
    type: "TASK",
    ownerId: "colleague",
    status: "COMPLETED",
  };
  writeFileSync(itemPath, JSON.stringify({ ...next, children: [child] }));
  const title = "确认提交恢复需求";
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：恢复\n验收项：一次提交\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  writeFileSync(developmentOutput, "已完成开发");
  writeFileSync(developmentEdit, "recovered edit");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  config.developmentCheck = [check];
  writeFileSync(configPath, JSON.stringify(config));
  await source.event({
    id: "commit-recovery",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, excluded: [child.id], unassigned: [] }),
  });
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    if ((await owner.state()).cards.some((c: { title: string }) => c.title === title) && worker.entries().length === 0)
      break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const designCard = (await owner.state()).cards.find(
    (card: { title: string; state: string }) => card.title === title && card.state === "open",
  );
  assert.ok(designCard);
  rmSync(developmentOutput);
  await approveAgreement(designCard);
  let question;
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    question = (await owner.state()).cards.find(
      (card: { title: string; state: string }) => card.title === "开发问题" && card.state === "open",
    );
    if (question && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(question);
  const terminalChild = { ...child, ownerId: null };
  writeFileSync(itemPath, JSON.stringify({ ...next, children: [terminalChild] }));
  const revisedTitle = "确认提交恢复后的范围";
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: revisedTitle, text: "范围：恢复\n验收项：一次提交\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  await owner.answer(question.id, { choice: 0 });
  let revised;
  for (let i = 0; i < 200; i++) {
    await worker.tick();
    revised = (await owner.state()).cards.find(
      (card: { title: string; state: string }) => card.title === revisedTitle && card.state === "open",
    );
    if (revised && worker.entries().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(revised);
  await chooseDesign(revised);
  writeFileSync(developmentOutput, "已完成开发");
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  const routes = join(stateDir, "agreement-routes");
  const routeName = readdirSync(routes).find((name) => {
    const route = JSON.parse(readFileSync(join(routes, name), "utf8"));
    return route.title === revisedTitle && route.kind === "agreement";
  });
  assert.ok(routeName);
  const route = JSON.parse(readFileSync(join(routes, routeName), "utf8"));
  const context = join(home, "commit-recovery-context.json");
  writeFileSync(
    context,
    JSON.stringify({
      events: [],
      answers: [
        {
          card: 3100,
          title: revisedTitle,
          options: ["确认逻辑开发", "继续讨论"],
          choice: 0,
          about: `${route.reference}\nissue-route:${routeName.replace(/\.json$/, "")}`,
        },
      ],
    }),
  );
  const bin = join(home, "interrupt-bin");
  mkdirSync(bin, { recursive: true });
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const marker = join(home, "interrupt-update-ref");
  const gitLog = join(home, "hardening-git.log");
  const beforePermission = join(home, "interrupt-before-permission");
  const beforeCommit = join(home, "interrupt-before-commit");
  git("config", "core.fsync", "none");
  git("config", "core.fsyncMethod", "writeout-only");
  writeFileSync(
    join(bin, "git"),
    `#!${process.execPath}\nimport {spawnSync} from 'node:child_process'; import {existsSync,rmSync,appendFileSync,readdirSync,readFileSync} from 'node:fs'; const args=process.argv.slice(2); let n=0; while(args[n]==='-c') n+=2; const cmd=args[n]; if(['add','write-tree','commit-tree','update-ref','read-tree'].includes(cmd)) { const config=(key)=>spawnSync(${JSON.stringify(realGit)},[...args.slice(0,n),'config','--get',key],{encoding:'utf8',env:process.env}).stdout.trim(); const dir=${JSON.stringify(join(stateDir, "commit-intents"))}; const installed=existsSync(dir) && readdirSync(dir).some(name=>{const intent=JSON.parse(readFileSync(dir+'/'+name,'utf8')); return intent.itemId===${JSON.stringify(next.id)} && intent.installed;}); appendFileSync(${JSON.stringify(gitLog)},JSON.stringify({cmd,fsync:config('core.fsync'),method:config('core.fsyncMethod'),index:process.env.GIT_INDEX_FILE ?? null,installed:!!installed})+'\\n'); } if(cmd==='update-ref' && args.includes('--stdin')) { const {spawn}=await import('node:child_process'); const git=spawn(${JSON.stringify(realGit)},args,{stdio:['pipe','pipe','inherit'],env:process.env}); process.stdin.on('data', chunk=>{if(chunk.toString().includes('commit\\n') && existsSync(${JSON.stringify(beforeCommit)})) {rmSync(${JSON.stringify(beforeCommit)}); process.kill(process.ppid,'SIGKILL'); git.stdin.end();} else git.stdin.write(chunk);}); process.stdin.on('end',()=>git.stdin.end()); git.stdout.on('data', chunk=>{const text=chunk.toString(); if(text.includes('prepare: ok') && existsSync(${JSON.stringify(beforePermission)})) {rmSync(${JSON.stringify(beforePermission)}); process.kill(process.ppid,'SIGKILL');} if(text.includes('commit: ok') && existsSync(${JSON.stringify(marker)})) {rmSync(${JSON.stringify(marker)}); process.kill(process.ppid,'SIGKILL');} process.stdout.write(chunk);}); git.on('exit',code=>process.exit(code ?? 1)); } else {const r=spawnSync(${JSON.stringify(realGit)},args,{stdio:'inherit',env:process.env}); process.exit(r.status ?? 1);}`,
    { mode: 0o700 },
  );
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, AGENT_AUTOLOOP_CONTEXT: context };
  const worktree = join(home, "hasaki-worktree-ABC-31-avatar");
  const before = execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  const originalRef = execFileSync(realGit, ["symbolic-ref", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  const originalTree = execFileSync(realGit, ["rev-parse", `${before}^{tree}`], {
    cwd: worktree,
    encoding: "utf8",
  }).trim();
  const advanced = execFileSync(
    realGit,
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit-tree",
      originalTree,
      "-p",
      before,
      "-m",
      "other writer",
    ],
    { cwd: worktree, encoding: "utf8" },
  ).trim();
  writeFileSync(developmentRefAction, JSON.stringify({ ref: originalRef, old: before, next: advanced }));
  const changedDuringDevelopment = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.match(changedDuringDevelopment.stderr, /Task ref changed/);
  assert.doesNotMatch(changedDuringDevelopment.stdout, /已完成开发/);
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), advanced);
  rmSync(developmentRefAction);
  execFileSync(realGit, ["update-ref", originalRef, before, advanced], { cwd: worktree });
  const cacheIndexPath = execFileSync(realGit, ["rev-parse", "--path-format=absolute", "--git-path", "index"], {
    cwd: worktree,
    encoding: "utf8",
  }).trim();
  const baseBlob = execFileSync(realGit, ["rev-parse", `${before}:file`], { cwd: worktree, encoding: "utf8" }).trim();
  execFileSync(realGit, ["update-index", "--cacheinfo", `100644,${baseBlob},file`], { cwd: worktree });
  const cachePreimage = readFileSync(cacheIndexPath);
  const temporaryIndex = join(home, "cache-tree-check-index");
  writeFileSync(temporaryIndex, cachePreimage);
  execFileSync(realGit, ["write-tree"], { cwd: worktree, env: { ...process.env, GIT_INDEX_FILE: temporaryIndex } });
  assert.notDeepEqual(readFileSync(temporaryIndex), cachePreimage, "fixture must require a cache-tree rebuild");
  writeFileSync(beforePermission, "1");
  const interruptedBeforePermission = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.equal(interruptedBeforePermission.signal, "SIGKILL");
  const descriptorPath = `${stopFencePath(stateDir, next.id)}.ref-transaction`;
  const descriptor = readFileSync(descriptorPath, "utf8");
  assert.deepEqual(JSON.parse(descriptor), {
    worktree: execFileSync("realpath", [worktree], { encoding: "utf8" }).trim(),
    commonDirectory: execFileSync("realpath", [join(repo, ".git")], { encoding: "utf8" }).trim(),
    ref: originalRef,
  });
  writeFileSync(descriptorPath, "invalid");
  const paused = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.notEqual(paused.status, 0);
  assert.doesNotMatch(paused.stdout, /请核对工作项和访问权限/);
  assert.match(paused.stderr, /paused/);
  assert.equal(existsSync(stopFencePath(stateDir, next.id)), false);
  writeFileSync(descriptorPath, descriptor);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
  writeFileSync(beforeCommit, "1");
  const interruptedBeforeCommit = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.equal(interruptedBeforeCommit.signal, "SIGKILL");
  const pendingDirectory = join(stateDir, "commit-intents");
  const pendingPath = readdirSync(pendingDirectory)
    .map((name) => join(pendingDirectory, name))
    .find((path) => JSON.parse(readFileSync(path, "utf8")).itemId === next.id);
  assert.ok(pendingPath);
  const attempted = JSON.parse(readFileSync(pendingPath, "utf8"));
  assert.equal(attempted.installState, "attempted");
  assert.equal(attempted.indexDigest, createHash("sha256").update(cachePreimage).digest("hex"));
  assert.match(attempted.reflogDigest, /^[a-f0-9]{64}$/);
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
  const callsBeforeRetry = readFileSync(launchLog, "utf8");
  assert.equal(attempted.installed, undefined);
  const openSession = join(dirname(receiver), "open-session.ts");
  const uncertainManual = spawnSync(
    process.execPath,
    [openSession, configPath, "/fake/adapter", stateDir, next.id, "unused", join(stateDir, "sessions")],
    { cwd: worktree, encoding: "utf8" },
  );
  assert.notEqual(uncertainManual.status, 0);
  assert.match(uncertainManual.stderr, /本地交付结果待核实/);
  const freshContext = join(home, "commit-recovery-fresh-context.json");
  writeFileSync(
    freshContext,
    JSON.stringify({
      answers: [],
      events: [
        {
          source: "issue-tracker",
          id: "fresh-during-install",
          type: "issue.ready",
          subject: next.id,
          summary: "fresh",
          detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
        },
      ],
    }),
  );
  const uncertainReceiver = spawnSync(process.execPath, [receiver], {
    cwd: repo,
    env: { ...env, AGENT_AUTOLOOP_CONTEXT: freshContext },
    encoding: "utf8",
  });
  assert.equal(uncertainReceiver.status, 0, uncertainReceiver.stderr);
  assert.match(uncertainReceiver.stdout, /本地交付结果待核实/);
  assert.equal(readFileSync(launchLog, "utf8"), callsBeforeRetry);
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const pendingText = readFileSync(pendingPath, "utf8");
  const retryIndexPath = execFileSync(realGit, ["rev-parse", "--path-format=absolute", "--git-path", "index"], {
    cwd: worktree,
    encoding: "utf8",
  }).trim();
  const retryIndex = readFileSync(retryIndexPath);
  const retryReflogPath = execFileSync(
    realGit,
    ["rev-parse", "--path-format=absolute", "--git-path", `logs/${originalRef}`],
    { cwd: worktree, encoding: "utf8" },
  ).trim();
  const retryReflog = readFileSync(retryReflogPath);
  const legacy = { ...attempted };
  delete legacy.reflogDigest;
  writeFileSync(pendingPath, JSON.stringify(legacy));
  const missingEvidence = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.match(missingEvidence.stderr, /Unsafe commit index installation/);
  writeFileSync(pendingPath, pendingText);
  writeFileSync(join(worktree, "file"), "different staged edit");
  execFileSync(realGit, ["add", "file"], { cwd: worktree });
  writeFileSync(join(worktree, "file"), "recovered edit");
  const changedIndex = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.match(changedIndex.stderr, /Workspace index changed/);
  writeFileSync(retryIndexPath, retryIndex);
  writeFileSync(join(worktree, "file"), "recovered edit");
  execFileSync(realGit, ["update-ref", originalRef, advanced, before], { cwd: worktree });
  execFileSync(realGit, ["update-ref", originalRef, before, advanced], { cwd: worktree });
  const roundtrip = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.match(roundtrip.stderr, /Unsafe commit index installation/);
  assert.equal(readFileSync(launchLog, "utf8"), callsBeforeRetry);
  writeFileSync(retryReflogPath, retryReflog);
  writeFileSync(marker, "1");
  const interrupted = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.equal(readFileSync(launchLog, "utf8"), callsBeforeRetry);
  assert.equal(
    execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(),
    attempted.commit,
  );
  assert.equal(interrupted.signal, "SIGKILL");
  const indexPath = execFileSync(realGit, ["rev-parse", "--path-format=absolute", "--git-path", "index"], {
    cwd: worktree,
    encoding: "utf8",
  }).trim();
  const indexPreimage = readFileSync(indexPath);
  const reflogPath = execFileSync(
    realGit,
    ["rev-parse", "--path-format=absolute", "--git-path", `logs/${originalRef}`],
    {
      cwd: worktree,
      encoding: "utf8",
    },
  ).trim();
  const reflogPreimage = readFileSync(reflogPath);
  const committed = execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  assert.notEqual(committed, before);
  assert.match(
    reflogPreimage.toString("utf8").trimEnd().split("\n").at(-1) ?? "",
    new RegExp(`^${before} ${committed} `),
  );
  const calls = readFileSync(launchLog, "utf8");
  const attempts = join(stateDir, "index-attempts");
  const token = readFileSync(join(attempts, readdirSync(attempts)[0]), "utf8");
  const originalWorktree = `${worktree}-original`;
  renameSync(worktree, originalWorktree);
  try {
    execFileSync(realGit, ["init", worktree]);
    const foreignIndex = join(worktree, ".git", "index");
    const foreignOwned = `${foreignIndex}.autoloop-${token}`;
    writeFileSync(foreignOwned, "foreign index");
    linkSync(foreignOwned, `${foreignIndex}.lock`);
    const replaced = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
    assert.match(replaced.stderr, /paused/);
    assert.equal(readFileSync(foreignOwned, "utf8"), "foreign index");
    assert.equal(readFileSync(`${foreignIndex}.lock`, "utf8"), "foreign index");
  } finally {
    rmSync(worktree, { recursive: true, force: true });
    renameSync(originalWorktree, worktree);
  }
  const ref = execFileSync(realGit, ["symbolic-ref", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  const tree = execFileSync(realGit, ["rev-parse", `${committed}^{tree}`], { cwd: worktree, encoding: "utf8" }).trim();
  const unexpected = execFileSync(
    realGit,
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit-tree",
      tree,
      "-p",
      committed,
      "-m",
      "unexpected",
    ],
    { cwd: worktree, encoding: "utf8" },
  ).trim();
  execFileSync(realGit, ["update-ref", ref, unexpected, committed], { cwd: worktree });
  const blocked = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.match(blocked.stderr, /Task ref changed/);
  assert.equal(readFileSync(launchLog, "utf8"), calls);
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), unexpected);
  execFileSync(realGit, ["update-ref", ref, committed, unexpected], { cwd: worktree });
  const intentDir = join(stateDir, "commit-intents");
  const intentPath = readdirSync(intentDir)
    .map((name) => join(intentDir, name))
    .find((path) => JSON.parse(readFileSync(path, "utf8")).commit === committed);
  assert.ok(intentPath);
  const originalIntent = JSON.parse(readFileSync(intentPath, "utf8"));
  assert.equal(originalIntent.installed, undefined);
  assert.equal(originalIntent.indexDigest, createHash("sha256").update(indexPreimage).digest("hex"));
  const originalIntentText = readFileSync(intentPath, "utf8");
  const originalIndex = execFileSync(realGit, ["write-tree"], { cwd: worktree, encoding: "utf8" }).trim();
  const originalWork = readFileSync(join(worktree, "file"), "utf8");
  const originalProgress = readFileSync(progressLog, "utf8");
  writeFileSync(itemPath, JSON.stringify({ ...next, children: [{ ...terminalChild, status: "TODO" }] }));
  const expanded = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.match(expanded.stderr, /scope expansion requires coordination/);
  assert.equal(readFileSync(intentPath, "utf8"), originalIntentText);
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), committed);
  assert.equal(execFileSync(realGit, ["write-tree"], { cwd: worktree, encoding: "utf8" }).trim(), originalIndex);
  assert.equal(readFileSync(join(worktree, "file"), "utf8"), originalWork);
  assert.equal(readFileSync(progressLog, "utf8"), originalProgress);
  writeFileSync(itemPath, JSON.stringify({ ...next, children: [terminalChild] }));
  writeFileSync(join(worktree, "file"), "staged after interrupted install");
  execFileSync(realGit, ["add", "file"], { cwd: worktree });
  const interruptedIndex = execFileSync(realGit, ["write-tree"], { cwd: worktree, encoding: "utf8" }).trim();
  const interruptedRecovery = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.match(interruptedRecovery.stderr, /Workspace index changed/);
  assert.equal(execFileSync(realGit, ["write-tree"], { cwd: worktree, encoding: "utf8" }).trim(), interruptedIndex);
  assert.equal(readFileSync(join(worktree, "file"), "utf8"), "staged after interrupted install");
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), committed);
  writeFileSync(join(worktree, "file"), "recovered edit");
  for (const change of [
    { head: committed },
    { tree: before },
    { receipt: "没跑成：错误" },
    { receipt: "另一个完成回执\n" },
  ]) {
    writeFileSync(indexPath, indexPreimage);
    writeFileSync(reflogPath, reflogPreimage);
    writeFileSync(intentPath, originalIntentText);
    writeFileSync(intentPath, JSON.stringify({ ...originalIntent, ...change }));
    const invalid = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
    assert.doesNotMatch(invalid.stdout, /已完成开发/);
    assert.match(invalid.stderr, /Invalid commit intent|Unsafe commit|Invalid commit installation/);
    assert.equal(readFileSync(launchLog, "utf8"), calls);
    assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), committed);
    assert.notEqual(execFileSync(realGit, ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }), "");
  }
  writeFileSync(intentPath, originalIntentText);
  writeFileSync(indexPath, indexPreimage);
  writeFileSync(reflogPath, reflogPreimage);
  const currentAgreementPath = join(
    stateDir,
    `${createHash("sha256").update(next.id).digest("hex")}.agreement-current.json`,
  );
  const newerAgreement = "f".repeat(64);
  writeFileSync(currentAgreementPath, newerAgreement);
  const recovered = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.equal(readFileSync(currentAgreementPath, "utf8"), newerAgreement);
  assert.match(recovered.stdout, /已完成开发/, recovered.stderr);
  assert.match(recovered.stdout, /检查通过/);
  assert.match(recovered.stdout, new RegExp(committed));
  const currentDevelopment = join(
    stateDir,
    `${createHash("sha256").update(next.id).digest("hex")}.development-current.json`,
  );
  assert.ok(existsSync(currentDevelopment), "recovery must preserve the manual development route");
  const savedDevelopment = JSON.parse(readFileSync(currentDevelopment, "utf8"));
  const manual = spawnSync(
    process.execPath,
    [
      join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/open-session.ts"),
      configPath,
      "/fake/adapter",
      stateDir,
      next.id,
      savedDevelopment.entry.session,
      join(stateDir, "sessions"),
      "development",
      savedDevelopment.route.hash,
      savedDevelopment.token,
      savedDevelopment.entry.window,
      savedDevelopment.entry.workspace,
    ],
    { cwd: worktree, encoding: "utf8" },
  );
  assert.notEqual(manual.status, 0);
  assert.match(manual.stderr, /工作项已本地交付/);
  assert.equal(readFileSync(launchLog, "utf8"), calls);
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), committed);
  assert.equal(execFileSync(realGit, ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }), "");
  assert.equal(execFileSync(realGit, ["write-tree"], { cwd: worktree, encoding: "utf8" }).trim(), tree);
  const hardening = readFileSync(gitLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const commitEntry = hardening.findIndex((entry) => entry.cmd === "commit-tree");
  const refEntry = hardening.findIndex((entry, index) => index > commitEntry && entry.cmd === "update-ref");
  const indexEntry = hardening.findIndex(
    (entry, index) => index > refEntry && entry.cmd === "read-tree" && entry.index,
  );
  assert.ok(commitEntry >= 0 && refEntry > commitEntry && indexEntry > refEntry);
  for (const entry of [
    ...hardening.filter((entry, index) => index <= commitEntry && ["add", "write-tree"].includes(entry.cmd)),
    hardening[commitEntry],
    hardening[refEntry],
    hardening[indexEntry],
  ]) {
    assert.equal(entry.fsync, "objects,reference,index");
    assert.equal(entry.method, "fsync");
    assert.equal(entry.installed, false);
  }
  git("config", "--unset", "core.fsync");
  git("config", "--unset", "core.fsyncMethod");
  writeFileSync(intentPath, JSON.stringify({ ...originalIntent, tree: before }));
  const invalidCached = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.doesNotMatch(invalidCached.stdout, /已完成开发/);
  assert.equal(readFileSync(launchLog, "utf8"), calls);
  writeFileSync(intentPath, JSON.stringify(originalIntent));
  const indirectRef = "refs/heads/indirect-task";
  execFileSync(realGit, ["symbolic-ref", indirectRef, ref], { cwd: worktree });
  execFileSync(realGit, ["symbolic-ref", "HEAD", indirectRef], { cwd: worktree });
  const indirect = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.doesNotMatch(indirect.stdout, /已完成开发/);
  assert.equal(readFileSync(launchLog, "utf8"), calls);
  execFileSync(realGit, ["symbolic-ref", "HEAD", ref], { cwd: worktree });
  execFileSync(realGit, ["symbolic-ref", "--delete", indirectRef], { cwd: worktree });
  rmSync(intentPath);
  const missing = spawnSync(process.execPath, [receiver], { cwd: repo, env, encoding: "utf8" });
  assert.doesNotMatch(missing.stdout, /已完成开发/);
  assert.equal(readFileSync(launchLog, "utf8"), calls);
  assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), committed);
  writeFileSync(intentPath, JSON.stringify(originalIntent));
  rmSync(alignmentOutput);
  rmSync(developmentOutput);
  rmSync(developmentEdit);
  await new Promise((resolve) => setTimeout(resolve, 20));
});

test("checked development survives a tracker outage before commit without rerunning", async () => {
  const next = { ...item, id: "ABC-81", rootId: "ABC-81" };
  const title = "确认核查后恢复";
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：恢复\n验收项：一次提交\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  writeFileSync(developmentOutput, "已完成核查恢复");
  writeFileSync(developmentEdit, "checked recovery");
  const waitCard = async (name: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (c: { title: string; state: string }) => c.title === name && c.state === "open",
      );
      if (card && worker.entries().length === 0) return card;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`missing card: ${name}`);
  };
  let recoveryClaim: { run: number; token: string } | undefined;
  try {
    await source.event({
      id: "checked-outage",
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    const agreement = await waitCard(title);
    writeFileSync(checkAction, JSON.stringify({ path: trackerDown, value: "down" }));
    await approveAgreement(agreement);
    const recovery = await waitCard("请核对工作项和访问权限");
    const developmentCalls = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line: string) => JSON.parse(line));
    const developmentCall = developmentCalls.at(-1);
    const developmentSession = developmentCall[developmentCall.indexOf("--session-id") + 1];
    assert.match(recovery.text, new RegExp(`open-session\\.ts.*${developmentSession}.*development`));
    rmSync(checkAction, { force: true });
    rmSync(trackerDown, { force: true });
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认更新后的需求", text: "范围：新需求\n验收项：新验收\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
    );
    writeFileSync(
      developmentOutput,
      `需要确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: "新需求开发问题", text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\``,
    );
    await source.event({
      id: "checked-recovery-new-agreement",
      type: "issue.ready",
      subject: next.id,
      summary: "new agreement",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    const newer = await waitCard("确认更新后的需求");
    await approveAgreement(newer);
    await waitCard("请核对工作项和访问权限");
    const calls = readFileSync(launchLog, "utf8");
    const worktree = join(home, "hasaki-worktree-ABC-81-avatar");
    const before = execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    const ref = execFileSync(realGit, ["symbolic-ref", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    const context = join(home, "checked-recovery-context.json");
    await owner.answer(recovery.id, { choice: 0 });
    const job = hub.claimNext("receiver", "checked-recovery-claim", Date.now());
    assert.ok(job);
    recoveryClaim = job;
    writeFileSync(context, JSON.stringify(job.context));
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const attempt = (run: number) =>
      spawnSync(process.execPath, [receiver], {
        cwd: repo,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context, AGENT_AUTOLOOP_RUN: String(run) },
        encoding: "utf8",
      });
    writeFileSync(join(worktree, "file"), "stale workspace");
    const staleWorkspace = attempt(800001);
    assert.match(staleWorkspace.stderr, /Checked content changed/);
    assert.doesNotMatch(staleWorkspace.stdout, /已完成核查恢复/);
    assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    writeFileSync(join(worktree, "file"), "checked recovery");
    const other = execFileSync(
      realGit,
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit-tree",
        `${before}^{tree}`,
        "-p",
        before,
        "-m",
        "other",
      ],
      { cwd: worktree, encoding: "utf8" },
    ).trim();
    execFileSync(realGit, ["update-ref", ref, other, before], { cwd: worktree });
    const staleRef = attempt(800002);
    assert.match(staleRef.stderr, /Task ref changed/);
    assert.doesNotMatch(staleRef.stdout, /已完成核查恢复/);
    assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), other);
    execFileSync(realGit, ["update-ref", ref, before, other], { cwd: worktree });
    assert.equal(readFileSync(launchLog, "utf8"), calls);
    const currentAgreementPath = join(
      repo,
      ".git",
      "issue-tracker-workspaces",
      `${createHash("sha256").update(next.id).digest("hex")}.agreement-current.json`,
    );
    const newerAgreement = readFileSync(currentAgreementPath, "utf8");
    const intentDir = join(repo, ".git", "issue-tracker-workspaces", "commit-intents");
    const intentPath = readdirSync(intentDir)
      .map((name) => join(intentDir, name))
      .find((path) => JSON.parse(readFileSync(path, "utf8")).itemId === next.id);
    assert.ok(intentPath);
    const savedIntent = readFileSync(intentPath);
    const oldAgreement = JSON.parse(savedIntent.toString()).agreement;
    assert.notEqual(newerAgreement, oldAgreement);
    const superseded = attempt(job.run);
    assert.doesNotMatch(superseded.stdout, /已完成核查恢复/);
    assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    writeFileSync(currentAgreementPath, oldAgreement);
    const completed = attempt(job.run);
    assert.match(completed.stdout, /已完成核查恢复/);
    const cmuxCalls: string[][] = JSON.parse(readFileSync(cmuxState, "utf8")).calls;
    assert.ok(
      cmuxCalls.some(
        (args) =>
          args.includes("rename-workspace") && args.some((arg) => arg.includes("ABC-81") && arg.includes("已完成")),
      ),
    );
    assert.match(readFileSync(desktopLog, "utf8"), /ABC-81.*本地提交完成/);
    const completion = resultFrom(readMessage(completed.stdout), {});
    assert.equal(completion.problem, undefined);
    const stateDir = join(repo, ".git", "issue-tracker-workspaces");
    const receiptKey = createHash("sha256").update(`issue-receiver-run:${job.run}`).digest("hex");
    const inventory = JSON.parse(readFileSync(join(stateDir, "receipts", `${receiptKey}.txt.inputs`), "utf8"));
    assert.ok(inventory.answers.includes(recovery.id));
    const now = Date.now();
    await source.event({
      id: "checked-recovery-queued",
      type: "issue.ready",
      subject: next.id,
      summary: "queued",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    hub.finish(job.run, job.token, { outcome: "failed", error: "lost receiver result" }, now);
    recoveryClaim = undefined;
    const retry = hub.claimNext("receiver", "checked-recovery-retry", now + 301_000);
    assert.ok(retry);
    recoveryClaim = retry;
    assert.equal(retry.run, job.run);
    writeFileSync(context, JSON.stringify(retry.context));
    const replay = attempt(retry.run);
    const replayResult = resultFrom(readMessage(replay.stdout), {});
    assert.equal(replayResult.result.outcome, "done", replay.stderr);
    assert.match(replay.stdout, /已完成核查恢复/);
    assert.ok(replayResult.result.later?.some((timer) => timer.key.startsWith("issue-pending:")));
    rmSync(intentPath);
    try {
      const missingJournal = attempt(retry.run);
      assert.doesNotMatch(missingJournal.stdout, /已完成核查恢复/);
    } finally {
      writeFileSync(intentPath, savedIntent);
    }
    hub.finish(retry.run, retry.token, replayResult.result, now + 301_000);
    recoveryClaim = undefined;
    assert.equal(readFileSync(launchLog, "utf8"), calls);
    assert.match(
      execFileSync(realGit, ["log", "-1", "--format=%s"], { cwd: worktree, encoding: "utf8" }),
      /Complete ABC-81/,
    );
    hub.tick(now + 302_000);
    const pending = hub.claimNext("receiver", "checked-recovery-pending-cleanup", now + 302_000);
    assert.ok(pending);
    recoveryClaim = pending;
    assert.equal(pending.context.events[0]?.subject, next.id);
    assert.ok(pending.context.timers.some((timer) => timer.key.startsWith("issue-pending:")));
    hub.finish(pending.run, pending.token, { outcome: "nothing" }, now + 302_000);
    recoveryClaim = undefined;
  } finally {
    if (recoveryClaim) hub.finish(recoveryClaim.run, recoveryClaim.token, { outcome: "cancelled" });
    for (const path of [checkAction, trackerDown, alignmentOutput, developmentOutput, developmentEdit])
      rmSync(path, { force: true });
  }
});

test("failed development retries with the same route and session", async () => {
  const next = { ...item, id: "ABC-82", rootId: "ABC-82" };
  const title = "确认失败后重试";
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：重试\n验收项：一次提交\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  writeFileSync(developmentOutput, "没跑成：临时失败");
  writeFileSync(developmentEdit, "retry development");
  let claimed: { run: number; token: string } | undefined;
  try {
    await source.event({
      id: "failed-development",
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    let agreement;
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      agreement = (await owner.state()).cards.find(
        (c: { title: string; state: string }) => c.title === title && c.state === "open",
      );
      if (agreement && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(agreement);
    await approveAgreement(agreement);
    const now = Date.now();
    const first = hub.claimNext("receiver", "failed-development-first", now);
    assert.ok(first);
    claimed = first;
    const context = join(home, "failed-development-context.json");
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const run = (job: typeof first) => {
      writeFileSync(context, JSON.stringify(job.context));
      return spawnSync(process.execPath, [receiver], {
        cwd: repo,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context, AGENT_AUTOLOOP_RUN: String(job.run) },
        encoding: "utf8",
      });
    };
    const failed = resultFrom(readMessage(run(first).stdout), {});
    assert.equal(failed.result.outcome, "failed");
    hub.finish(first.run, first.token, failed.result, now);
    claimed = undefined;
    writeFileSync(developmentOutput, "已完成失败重试");
    const retry = hub.claimNext("receiver", "failed-development-retry", now + 301_000);
    assert.ok(retry);
    claimed = retry;
    const completed = resultFrom(readMessage(run(retry).stdout), {});
    assert.equal(completed.result.outcome, "done");
    assert.match(completed.result.summary ?? "", /已完成失败重试/);
    const sessions = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args.includes("/ship-logic"))
      .slice(-2)
      .map((args) => args[args.indexOf("--session-id") + 1]);
    assert.equal(sessions.length, 2);
    assert.equal(sessions[0], sessions[1]);
    hub.finish(retry.run, retry.token, completed.result, now + 301_000);
    claimed = undefined;
  } finally {
    if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
    for (const path of [alignmentOutput, developmentOutput, developmentEdit]) rmSync(path, { force: true });
  }
});

for (const bundle of [false, true])
  test(`cached non-commit receipt keeps merged answer and dispatch reachable${bundle ? " through a relay" : ""}`, async () => {
    const next = { ...item, id: bundle ? "ABC-93-relay" : "ABC-93", rootId: bundle ? "ABC-93-relay" : "ABC-93" };
    const title = bundle ? "确认缓存重试需求 relay" : "确认缓存重试需求";
    const followUpTitle = bundle ? "缓存重试补充说明 relay" : "缓存重试补充说明";
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(
      alignmentOutput,
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
        ...(bundle
          ? { later: Array.from({ length: 9 }, (_, index) => ({ key: `retry-operation-${index}`, cancel: true })) }
          : {}),
        ask: [
          { title, text: "范围：缓存", options: ["确认整份约定", "继续讨论"] },
          { title: followUpTitle, text: "补充说明", options: ["继续", "稍后"] },
        ],
      })}\n\`\`\``,
    );
    writeFileSync(
      developmentOutput,
      `需要确认开发细节\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: "缓存开发问题", text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\``,
    );
    const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
    const context = join(home, "receipt-retry-context.json");
    const run = (job: { run: number; context: unknown }) => {
      writeFileSync(context, JSON.stringify(job.context));
      return spawnSync(process.execPath, [receiver], {
        cwd: repo,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context, AGENT_AUTOLOOP_RUN: String(job.run) },
        encoding: "utf8",
      });
    };
    let claimed: { run: number; token: string } | undefined;
    try {
      await source.event({
        id: bundle ? "receipt-original-relay" : "receipt-original",
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
      await source.event({
        id: bundle ? "receipt-timer-pending-relay" : "receipt-timer-pending",
        type: "issue.ready",
        subject: next.id,
        summary: "pending",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
      if (bundle)
        await source.event({
          id: "receipt-timer-pending-two",
          type: "issue.ready",
          subject: next.id,
          summary: "pending two",
          detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
        });
      const now = Date.now();
      const initial = hub.claimNext("receiver", "receipt-initial", now);
      assert.ok(initial);
      claimed = initial;
      const initialOutput = run(initial);
      const initialReceipt = resultFrom(readMessage(initialOutput.stdout), {});
      assert.equal(initialReceipt.problem, undefined, initialOutput.stderr);
      assert.ok(initialReceipt.result.later?.some((timer) => timer.key.startsWith("issue-pending:")));
      for (const timer of initialReceipt.result.later ?? []) {
        if (timer.key.startsWith("issue-pending:") && "at" in timer) timer.at = new Date(now + 30_000).toISOString();
      }
      hub.finish(initial.run, initial.token, initialReceipt.result, now);
      claimed = undefined;
      const agreement = (await owner.state()).cards.find(
        (c: { title: string; state: string }) => c.title === title && c.state === "open",
      );
      assert.ok(agreement);
      await owner.answer(agreement.id, { choice: 0 });
      const first = hub.claimNext("receiver", "receipt-first", now + 10_000);
      assert.ok(first);
      claimed = first;
      const completed = run(first);
      assert.equal(completed.status, 0, completed.stderr);
      assert.equal(resultFrom(readMessage(completed.stdout), {}).result.outcome, "done");
      const calls = readFileSync(launchLog, "utf8");
      const worktree = join(home, `hasaki-worktree-${next.id}-avatar`);
      const head = execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      const followUp = (await owner.state()).cards.find((card: { title: string }) => card.title === followUpTitle);
      assert.ok(followUp);
      await owner.answer(followUp.id, { choice: 0, text: "缓存重试的原始回答" });
      await source.event({
        id: bundle ? "receipt-queued-relay" : "receipt-queued",
        type: "issue.ready",
        subject: next.id,
        summary: "queued",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
      hub.tick(now + 40_000);
      hub.finish(first.run, first.token, { outcome: "failed", error: "lost receiver result" }, now + 40_000);
      claimed = undefined;
      const retry = hub.claimNext("receiver", "receipt-retry", now + 341_000);
      assert.ok(retry);
      claimed = retry;
      assert.equal(retry.run, first.run);
      assert.ok(retry.context.answers.some((answer) => answer.card === followUp.id));
      assert.ok(
        retry.context.events.some((event) => event.id === (bundle ? "receipt-queued-relay" : "receipt-queued")),
      );
      assert.ok(retry.context.timers.some((timer) => timer.key.startsWith("issue-pending:")));
      const replay = run(retry);
      assert.equal(replay.status, 0, replay.stderr);
      const receipt = resultFrom(readMessage(replay.stdout), {});
      assert.equal(receipt.problem, undefined);
      assert.equal(receipt.result.outcome, "done", `${replay.stderr} ${JSON.stringify(retry.context.events)}`);
      assert.equal(readFileSync(launchLog, "utf8"), calls);
      assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), head);
      const repeated = run(retry);
      assert.equal(resultFrom(readMessage(repeated.stdout), {}).result.outcome, "done", repeated.stderr);
      const inventoryPath = join(
        repo,
        ".git",
        "issue-tracker-workspaces",
        "receipts",
        `${createHash("sha256").update(`issue-receiver-run:${retry.run}`).digest("hex")}.txt.inputs`,
      );
      const inventory = readFileSync(inventoryPath);
      rmSync(inventoryPath);
      const legacy = run(retry);
      assert.equal(resultFrom(readMessage(legacy.stdout), {}).result.outcome, "failed", legacy.stderr);
      writeFileSync(inventoryPath, inventory);
      hub.finish(retry.run, retry.token, { outcome: "failed", error: "lost retry result" }, now + 341_000);
      claimed = undefined;
      const retryAgain = hub.claimNext("receiver", "receipt-retry-again", now + 942_000);
      assert.ok(retryAgain);
      claimed = retryAgain;
      const replayAgain = resultFrom(readMessage(run(retryAgain).stdout), {});
      assert.equal(replayAgain.problem, undefined);
      assert.deepEqual(
        replayAgain.result.later?.map((timer) => ({
          key: timer.key,
          about: "about" in timer ? timer.about : undefined,
        })),
        receipt.result.later?.map((timer) => ({ key: timer.key, about: "about" in timer ? timer.about : undefined })),
      );
      hub.finish(retryAgain.run, retryAgain.token, replayAgain.result, now + 942_000);
      claimed = undefined;
      const processed: string[] = [];
      const answers: string[] = [];
      let pendingProcessed = 0;
      let secondPendingProcessed = 0;
      const digest = createHash("sha256").update(next.id).digest("hex");
      for (let i = 0; i < 12; i++) {
        const at = now + 943_000 + i * 1000;
        hub.tick(at);
        const pending = hub.claimNext("receiver", `receipt-pending-${i}`, at);
        if (!pending) break;
        claimed = pending;
        const before = readFileSync(launchLog, "utf8");
        const continued = run(pending);
        assert.equal(continued.status, 0, continued.stderr);
        const materials = JSON.parse(
          readFileSync(join(repo, ".git", "issue-tracker-workspaces", `${digest}.materials.json`), "utf8"),
        );
        if (readFileSync(launchLog, "utf8") !== before) {
          processed.push(
            ...materials.events
              .filter((event: { id: string }) => event.id === (bundle ? "receipt-queued-relay" : "receipt-queued"))
              .map((event: { id: string }) => event.id),
          );
          pendingProcessed += materials.events.filter(
            (event: { id: string }) => event.id === (bundle ? "receipt-timer-pending-relay" : "receipt-timer-pending"),
          ).length;
          secondPendingProcessed += materials.events.filter(
            (event: { id: string }) => event.id === "receipt-timer-pending-two",
          ).length;
          for (const answer of materials.answers) if (answer.card === followUp.id) answers.push(answer.text);
        }
        const result = resultFrom(readMessage(continued.stdout), {});
        assert.equal(result.problem, undefined);
        hub.finish(pending.run, pending.token, result.result, at);
        claimed = undefined;
      }
      assert.deepEqual(processed, [bundle ? "receipt-queued-relay" : "receipt-queued"]);
      assert.equal(pendingProcessed, 1);
      assert.equal(secondPendingProcessed, bundle ? 1 : 0);
      assert.deepEqual(answers, ["缓存重试的原始回答"]);
    } finally {
      if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
      rmSync(alignmentOutput, { force: true });
      rmSync(developmentOutput, { force: true });
    }
  });

test("hub retry preserves a queued dispatch after the receiver is killed during commit", async () => {
  const next = { ...item, id: "ABC-34", rootId: "ABC-34" };
  const title = "确认重试提交恢复需求";
  const followUpTitle = "补充重试说明";
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
      ask: [
        {
          key: "issue-confirm",
          title,
          text: "范围：恢复\n验收项：一次提交\n待验项：无",
          options: ["确认整份约定", "继续讨论"],
        },
        { title: followUpTitle, text: "补充说明", options: ["继续", "稍后"] },
      ],
    })}\n\`\`\``,
  );
  writeFileSync(developmentOutput, "已完成重试开发");
  writeFileSync(developmentEdit, "retry edit");
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const bin = join(home, "retry-interrupt-bin");
  const marker = join(home, "retry-interrupt");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "git"),
    `#!${process.execPath}\nimport {spawn,spawnSync} from 'node:child_process'; import {existsSync,rmSync} from 'node:fs'; const args=process.argv.slice(2); if(args.includes('update-ref') && args.includes('--stdin')) {const git=spawn(${JSON.stringify(realGit)},args,{stdio:['pipe','pipe','inherit'],env:process.env}); process.stdin.pipe(git.stdin); git.stdout.on('data',chunk=>{if(chunk.toString().includes('commit: ok') && existsSync(${JSON.stringify(marker)})) {rmSync(${JSON.stringify(marker)}); process.kill(process.ppid,'SIGKILL');} process.stdout.write(chunk);}); git.on('exit',code=>process.exit(code ?? 1));} else {const r=spawnSync(${JSON.stringify(realGit)},args,{stdio:'inherit',env:process.env}); process.exit(r.status ?? 1);}`,
    { mode: 0o700 },
  );
  const context = join(home, "retry-context.json");
  const run = (job: { run: number; context: unknown }, interrupt: boolean) => {
    writeFileSync(context, JSON.stringify(job.context));
    return spawnSync(process.execPath, [receiver], {
      cwd: repo,
      env: {
        ...process.env,
        PATH: `${interrupt ? bin : recoveryBin}:${process.env.PATH}`,
        AGENT_AUTOLOOP_CONTEXT: context,
        AGENT_AUTOLOOP_RUN: String(job.run),
      },
      encoding: "utf8",
    });
  };
  let claimed: { run: number; token: string } | undefined;
  try {
    await source.event({
      id: "retry-original",
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    let agreement;
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      agreement = (await owner.state()).cards.find(
        (c: { title: string; state: string }) => c.title === title && c.state === "open",
      );
      if (agreement && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(agreement);
    await approveAgreement(agreement);
    const now = Date.now();
    const first = hub.claimNext("receiver", "retry-original-claim", now);
    assert.ok(first);
    claimed = first;
    writeFileSync(marker, "1");
    assert.equal(run(first, true).signal, "SIGKILL");
    const worktree = join(home, "hasaki-worktree-ABC-34-avatar");
    const committed = execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    const calls = readFileSync(launchLog, "utf8");
    const followUp = (await owner.state()).cards.find((card: { title: string }) => card.title === followUpTitle);
    assert.ok(followUp);
    await owner.answer(followUp.id, { choice: 0, text: "重试合入的原始回答" });
    await source.event({
      id: "retry-queued",
      type: "issue.ready",
      subject: next.id,
      summary: "queued",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    hub.finish(first.run, first.token, { outcome: "failed", error: "receiver killed" }, now);
    claimed = undefined;
    const retry = hub.claimNext("receiver", "retry-second-claim", now + 301_000);
    assert.ok(retry);
    claimed = retry;
    assert.equal(retry.run, first.run);
    assert.ok(retry.context.events.some((event) => event.id === "retry-queued"));
    assert.ok(retry.context.answers.some((answer) => answer.card === followUp.id));
    writeFileSync(trackerDown, "1");
    const blocked = run(retry, false);
    assert.equal(blocked.status, 0);
    const blockedReceipt = resultFrom(readMessage(blocked.stdout), {});
    assert.equal(blockedReceipt.problem, undefined);
    const card = blockedReceipt.result.ask?.[0];
    assert.ok(card);
    const secondEvent = { ...retry.context.events.find((event) => event.id === "retry-queued"), id: "retry-queued-2" };
    const open = [{ title: card.title }];
    for (const event of [secondEvent, secondEvent]) {
      const repeated = run({ ...retry, context: { ...retry.context, events: [event], open } }, false);
      assert.equal(repeated.status, 0);
      assert.equal(resultFrom(readMessage(repeated.stdout), {}).problem, undefined);
    }
    rmSync(trackerDown, { force: true });
    const recovery = run(
      {
        run: retry.run + 1000000,
        context: { ...retry.context, events: [], open: [], answers: [{ ...card, card: 987654, choice: 0 }] },
      },
      false,
    );
    assert.equal(recovery.status, 0);
    const recoveryReceipt = resultFrom(readMessage(recovery.stdout), {});
    assert.equal(recoveryReceipt.problem, undefined);
    const timers = recoveryReceipt.result.later ?? [];
    assert.ok(timers.length >= 2);
    assert.equal(new Set(timers.map((timer) => timer.key)).size, timers.length);
    assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), committed);
    assert.equal(
      readFileSync(launchLog, "utf8")
        .split("\n")
        .filter((line) => line === "development").length,
      calls.split("\n").filter((line) => line === "development").length,
    );
    assert.match(recovery.stdout, /已完成重试开发/);
    hub.finish(retry.run, retry.token, recoveryReceipt.result, now + 301_000);
    claimed = undefined;
    const expectedTimers = new Set(timers.map(({ key }) => key));
    const consumedTimers: string[] = [];
    const progressAfterRecovery = readFileSync(progressLog, "utf8");
    const launchesAfterRecovery = readFileSync(launchLog, "utf8");
    for (let i = 0; i < 5; i++) {
      const at = now + 302_000 + i * 1000;
      hub.tick(at);
      const continuation = hub.claimNext("receiver", `retry-pending-claim-${i}`, at);
      if (!continuation) break;
      claimed = continuation;
      consumedTimers.push(
        ...continuation.context.timers.map(({ key }) => key).filter((key) => expectedTimers.has(key)),
      );
      const continued = run(continuation, false);
      assert.equal(continued.status, 0, continued.stderr);
      assert.match(continued.stdout, /工作项已本地交付/);
      const receipt = resultFrom(readMessage(continued.stdout), {});
      assert.equal(receipt.problem, undefined);
      assert.equal(receipt.result.outcome, "nothing");
      hub.finish(continuation.run, continuation.token, receipt.result, at);
      claimed = undefined;
    }
    assert.deepEqual(consumedTimers.sort(), [...expectedTimers].sort());
    const settled = now + 310_000;
    hub.tick(settled);
    assert.equal(hub.claimNext("receiver", "retry-settled", settled), null);
    assert.equal(readFileSync(launchLog, "utf8"), launchesAfterRecovery);
    assert.equal(readFileSync(progressLog, "utf8"), progressAfterRecovery);
    assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), committed);
  } finally {
    if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
    rmSync(trackerDown, { force: true });
    rmSync(marker, { force: true });
    rmSync(alignmentOutput, { force: true });
    rmSync(developmentOutput, { force: true });
    rmSync(developmentEdit, { force: true });
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
});

test("a recovery card continues the original commit after the task ref moves", async () => {
  const next = { ...item, id: "ABC-32", rootId: "ABC-32" };
  const title = "确认跨轮提交恢复需求";
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：恢复\n验收项：一次提交\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  writeFileSync(developmentOutput, `${"长".repeat(600)}已完成跨轮开发`);
  writeFileSync(developmentEdit, "cross-turn edit");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  config.developmentCheck = [check];
  writeFileSync(configPath, JSON.stringify(config));
  const waitForCard = async (cardTitle: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (c: { title: string; state: string }) => c.title === cardTitle && c.state === "open",
      );
      if (card && worker.entries().length === 0) return card;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`missing card: ${cardTitle}`);
  };
  await source.event({
    id: "cross-turn-recovery",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  });
  const agreement = await waitForCard(title);
  const worktree = join(home, "hasaki-worktree-ABC-32-avatar");
  const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  writeFileSync(recoveryMarker, "1");
  try {
    const executionsBefore = readFileSync(launchLog, "utf8")
      .split("\n")
      .filter((line) => line === "development").length;
    await approveAgreement(agreement);
    const recovery = await waitForCard("请核对工作项和访问权限");
    await owner.answer(recovery.id, { choice: 1 });
    const deferred = await waitForCard("请核对工作项和访问权限");
    assert.notEqual(deferred.id, recovery.id);
    const committed = execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    assert.notEqual(committed, before);
    const ref = execFileSync(realGit, ["symbolic-ref", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    const tree = execFileSync(realGit, ["rev-parse", `${committed}^{tree}`], {
      cwd: worktree,
      encoding: "utf8",
    }).trim();
    const unexpected = execFileSync(
      realGit,
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit-tree",
        tree,
        "-p",
        committed,
        "-m",
        "unexpected",
      ],
      { cwd: worktree, encoding: "utf8" },
    ).trim();
    execFileSync(realGit, ["update-ref", ref, unexpected, committed], { cwd: worktree });
    await owner.answer(deferred.id, { choice: 0 });
    const blocked = await waitForCard("请核对工作项和访问权限");
    assert.notEqual(blocked.id, deferred.id);
    assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), unexpected);
    assert.equal(
      readFileSync(launchLog, "utf8")
        .split("\n")
        .filter((line) => line === "development").length,
      executionsBefore + 1,
    );
    execFileSync(realGit, ["update-ref", ref, committed, unexpected], { cwd: worktree });
    await owner.answer(blocked.id, { choice: 0 });
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      if (
        (await owner.state()).runs.some((run: { summary?: string }) =>
          run.summary?.includes(`检查通过，本地提交 ${committed}`),
        ) &&
        worker.entries().length === 0
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(
      (await owner.state()).runs.some((run: { summary?: string }) =>
        run.summary?.includes(`检查通过，本地提交 ${committed}`),
      ),
    );
    assert.equal(
      readFileSync(launchLog, "utf8")
        .split("\n")
        .filter((line) => line === "development").length,
      executionsBefore + 1,
    );
    assert.equal(execFileSync(realGit, ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), committed);
    assert.equal(
      execFileSync(realGit, ["rev-list", "--count", `${before}..HEAD`], { cwd: worktree, encoding: "utf8" }).trim(),
      "1",
    );
    assert.equal(execFileSync(realGit, ["status", "--porcelain"], { cwd: worktree, encoding: "utf8" }), "");
  } finally {
    rmSync(recoveryMarker, { force: true });
    rmSync(alignmentOutput);
    rmSync(developmentOutput);
    rmSync(developmentEdit);
  }
});

test("distinct dispatches keep separate recovery cards and resume after a shared outage", async () => {
  const next = { ...item, id: "ABC-96", rootId: "ABC-96" };
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const contextPath = join(home, "distinct-recovery-context.json");
  const now = Date.now() + 10_000;
  const run = (job: { run: number; context: unknown }) => {
    writeFileSync(contextPath, JSON.stringify(job.context));
    const child = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: contextPath, AGENT_AUTOLOOP_RUN: String(job.run) },
    });
    assert.equal(child.status, 0, child.stderr);
    const parsed = resultFrom(readMessage(child.stdout), {});
    assert.equal(parsed.problem, undefined, child.stderr);
    assert.ok(
      !parsed.result.ask?.some((ask) => ask.title === "请核对工作项和访问权限") || existsSync(trackerDown),
      child.stderr,
    );
    return parsed.result;
  };
  let claimed: { run: number; token: string } | undefined;
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    const existingCards = new Set((await owner.state()).cards.map((card: { id: number }) => card.id));
    writeFileSync(trackerDown, "down");
    const dispatched = new Map<string, unknown>();
    for (const id of ["distinct-outage-one", "distinct-outage-two"]) {
      await source.event({
        id,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [], marker: id }),
      });
      const job = hub.claimNext("receiver", `claim-${id}`, now);
      assert.ok(job);
      dispatched.set(
        id,
        job.context.events.find((event) => event.id === id),
      );
      claimed = job;
      const receipt = run(job);
      assert.equal(receipt.outcome, "done");
      hub.finish(job.run, job.token, receipt, now);
      claimed = undefined;
    }
    const cards = (await owner.state()).cards.filter(
      (card: { id: number; title: string; state: string }) =>
        !existingCards.has(card.id) && card.title === "请核对工作项和访问权限" && card.state === "open",
    );
    assert.equal(cards.length, 2, "each saved dispatch needs its own recovery card");
    await owner.answer(cards[0].id, { choice: 0 });
    await owner.answer(cards[1].id, { choice: 0 });
    rmSync(trackerDown);
    writeFileSync(alignmentOutput, "完成");
    const first = hub.claimNext("receiver", "distinct-recovery-merged", now + 1000);
    assert.ok(first);
    claimed = first;
    assert.equal(first.context.answers.length, 2);
    let receipt = run(first);
    assert.equal(receipt.outcome, "done");
    const materialsPath = join(
      repo,
      ".git",
      "issue-tracker-workspaces",
      `${createHash("sha256").update(next.id).digest("hex")}.materials.json`,
    );
    const seen = () => {
      const materials = JSON.parse(readFileSync(materialsPath, "utf8"));
      const event = materials.events.find((entry: { type: string }) => entry.type === "issue.ready");
      const answer = materials.answers.find((entry: { card: number }) =>
        cards.some((card: { id: number }) => card.id === entry.card),
      );
      const id: string = event.id;
      const card: number = answer.card;
      assert.deepEqual(event, dispatched.get(id));
      assert.deepEqual(
        answer,
        first.context.answers.find((entry) => entry.card === card),
      );
      return { id, card };
    };
    const processed = [seen()];
    hub.finish(first.run, first.token, receipt, now + 1000);
    claimed = undefined;
    assert.ok(receipt.later?.some((timer) => timer.key.startsWith("issue-pending:")));
    hub.tick(now + 5000);
    const second = hub.claimNext("receiver", "distinct-recovery-deferred", now + 5000);
    assert.ok(second);
    claimed = second;
    receipt = run(second);
    assert.equal(receipt.outcome, "done");
    assert.ok(!receipt.ask?.some((ask) => ask.title === "请核对工作项和访问权限"), JSON.stringify(receipt));
    processed.push(seen());
    assert.deepEqual(processed.map((entry) => entry.id).sort(), ["distinct-outage-one", "distinct-outage-two"]);
    assert.deepEqual(processed.map((entry) => entry.card).sort(), cards.map((card: { id: number }) => card.id).sort());
    hub.finish(second.run, second.token, receipt, now + 5000);
    claimed = undefined;
  } finally {
    if (claimed) hub.finish(claimed.run, claimed.token, { outcome: "cancelled" });
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [trackerDown, alignmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

test("outage card retains separate development answers through deferral", async () => {
  const next = { ...item, id: "ABC-33", rootId: "ABC-33" };
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认多答复需求", text: "范围：恢复\n验收项：保留回答\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  writeFileSync(
    developmentOutput,
    `需要确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: ["开发问题一", "开发问题二"].map((title) => ({ title, text: "请选择", options: ["继续", "稍后"] })) })}\n\`\`\``,
  );
  const waitForCard = async (title: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (c: { title: string; state: string }) => c.title === title && c.state === "open",
      );
      if (card && worker.entries().length === 0) return card;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`missing card: ${title}`);
  };
  try {
    await source.event({
      id: "multiple-outage-answers",
      type: "issue.ready",
      subject: next.id,
      summary: "ready",
      detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
    });
    const agreement = await waitForCard("确认多答复需求");
    await approveAgreement(agreement);
    const first = await waitForCard("开发问题一");
    const second = await waitForCard("开发问题二");
    const calls = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line: string) => JSON.parse(line));
    const session = calls.at(-1)[calls.at(-1).indexOf("--session-id") + 1];
    writeFileSync(trackerDown, "down");
    await owner.answer(first.id, { choice: 0, text: "first pending answer" });
    const recovery = await waitForCard("请核对工作项和访问权限");
    await owner.answer(second.id, { choice: 0, text: "second pending answer" });
    assert.equal((await waitForCard("请核对工作项和访问权限")).id, recovery.id);
    await owner.answer(recovery.id, { choice: 1 });
    const deferred = await waitForCard("请核对工作项和访问权限");
    assert.notEqual(deferred.id, recovery.id);
    rmSync(trackerDown);
    await owner.answer(deferred.id, { choice: 0 });
    await waitForCard("开发问题一");
    const after = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line: string) => JSON.parse(line));
    assert.equal(after.at(-1)[after.at(-1).indexOf("--session-id") + 1], session);
    const context = JSON.parse(readFileSync(developmentContext, "utf8"));
    for (const [card, text] of [
      [first.id, "first pending answer"],
      [second.id, "second pending answer"],
    ]) {
      assert.equal(
        context.answers.filter((answer: { card: number; text: string }) => answer.card === card && answer.text === text)
          .length,
        1,
      );
    }
  } finally {
    rmSync(trackerDown, { force: true });
    rmSync(alignmentOutput, { force: true });
    rmSync(developmentOutput, { force: true });
  }
});

test("tracker recovery resumes development with the original answer and session", async () => {
  const next = { ...item, id: "ABC-30", rootId: "ABC-30" };
  writeFileSync(itemPath, JSON.stringify(next));
  writeFileSync(
    alignmentOutput,
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认恢复需求", text: "范围：恢复\n验收项：继续\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
  );
  await source.event({
    id: "recovery",
    type: "issue.ready",
    subject: next.id,
    summary: "ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  });
  const waitForCard = async (title: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (c: { title: string; state: string }) => c.title === title && c.state === "open",
      );
      if (card && worker.entries().length === 0) return card;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`missing card: ${title}`);
  };
  const agreement = await waitForCard("确认恢复需求");
  await approveAgreement(agreement);
  const question = await waitForCard("开发问题");
  const callsBefore = readFileSync(piLog, "utf8")
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line));
  const session = callsBefore.at(-1)[callsBefore.at(-1).indexOf("--session-id") + 1];
  writeFileSync(trackerDown, "down");
  await owner.answer(question.id, { choice: 0, text: "original private answer" });
  const recovery = await waitForCard("请核对工作项和访问权限");
  assert.match(recovery.text, new RegExp(`open-session\\.ts.*${session}.*development`));
  assert.match(readFileSync(desktopLog, "utf8"), /请恢复资料访问.*hasaki-worktree-ABC-30-avatar/);
  const continuationDir = join(repo, ".git", "issue-tracker-workspaces", "continuations");
  const savedName = readdirSync(continuationDir).find((name) =>
    readFileSync(join(continuationDir, name), "utf8").includes("original private answer"),
  );
  assert.ok(savedName);
  const savedPath = join(continuationDir, savedName);
  const saved = JSON.parse(readFileSync(savedPath, "utf8"));
  assert.equal(statSync(savedPath).mode & 0o777, 0o600);
  assert.ok(saved.answers.some((answer: { text: string }) => answer.text === "original private answer"));
  const about = `${saved.reference}\nissue-continuation:${savedName.replace(/\.json$/, "")}`;
  assert.ok(!about.includes("original private answer"));
  const forgedContext = join(home, "forged-recovery.json");
  writeFileSync(
    forgedContext,
    JSON.stringify({
      events: [],
      answers: [{ about, title: "other question", options: ["已恢复，继续", "稍后再说"], choice: 0 }],
    }),
  );
  const forged = spawnSync(
    process.execPath,
    [join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts")],
    { cwd: repo, encoding: "utf8", env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: forgedContext } },
  );
  assert.match(forged.stderr, /Invalid continuation answer/);
  writeFileSync(
    forgedContext,
    JSON.stringify({
      events: [{ id: "new", source: "issue-tracker", type: "issue.ready", detail: JSON.stringify({ id: next.id }) }],
      answers: [{ about, title: "请核对工作项和访问权限", options: ["已恢复，继续", "稍后再说"], choice: 0 }],
    }),
  );
  const mixed = spawnSync(
    process.execPath,
    [join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts")],
    { cwd: repo, encoding: "utf8", env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: forgedContext } },
  );
  assert.match(mixed.stderr, /Continuation mixed with a new dispatch/);
  const validFresh = ["new-one", "new-two"].map((id) => ({
    id,
    source: "issue-tracker",
    type: "issue.ready",
    detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
  }));
  writeFileSync(
    forgedContext,
    JSON.stringify({
      events: validFresh,
      answers: [{ about, title: "请核对工作项和访问权限", options: ["已恢复，继续", "稍后再说"], choice: 0 }],
    }),
  );
  const validMixed = spawnSync(
    process.execPath,
    [join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts")],
    {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: forgedContext },
    },
  );
  const validResult = resultFrom(readMessage(validMixed.stdout), {});
  const recoveryAbout = validResult.result.ask?.[0]?.about;
  assert.ok(recoveryAbout);
  assert.ok(recoveryAbout.startsWith(saved.reference));
  const token = recoveryAbout.split("issue-continuation:")[1];
  const resumed = JSON.parse(readFileSync(join(continuationDir, `${token}.json`), "utf8"));
  assert.equal(resumed.pendingTimers.length, 2);
  rmSync(trackerDown);
  await owner.answer(recovery.id, { choice: 0 });
  await waitForCard("开发问题");
  const callsAfter = readFileSync(piLog, "utf8")
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line));
  assert.equal(callsAfter.at(-1)[callsAfter.at(-1).indexOf("--session-id") + 1], session);
  const context = JSON.parse(readFileSync(developmentContext, "utf8"));
  assert.ok(
    context.answers.some(
      (answer: { card: number; text: string }) =>
        answer.card === question.id && answer.text === "original private answer",
    ),
  );
  assert.ok(context.answers.some((answer: { card: number }) => answer.card === recovery.id));
  rmSync(alignmentOutput);
});

for (const generationChange of [false, true])
  test(
    generationChange
      ? "an old development continuation cannot resume after material-conflict generation advances"
      : "an old development answer cannot reopen work after a newer agreement is accepted on the same materials",
    async () => {
      const id = generationChange ? "STALE-GENERATION-199" : "STALE-ANSWER-199";
      const next = { ...item, id, rootId: id };
      const developments = () =>
        readFileSync(itemLaunchLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.phase === "development" && entry.cwd.endsWith(`/hasaki-worktree-${next.id}-avatar`));
      try {
        writeFileSync(itemPath, JSON.stringify(next));
        const proposal = (title: string, text: string) =>
          `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
            ask: [{ key: "issue-confirm", title, text, options: ["确认整份约定", "继续讨论"] }],
          })}\n\`\`\``;
        const send = async (id: string) => {
          await source.event({
            id,
            type: "issue.ready",
            subject: next.id,
            summary: "ready",
            detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
          });
        };
        const waitCard = async (title: string) => {
          for (let i = 0; i < 150; i++) {
            await worker.tick();
            const card = (await owner.state()).cards.find(
              (c: { title: string; text: string }) =>
                c.title === title && (title !== "请核对工作项和访问权限" || c.text.includes(next.id)),
            );
            if (card && worker.entries().length === 0) return card;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          throw new Error(`Missing card ${title}`);
        };
        const question = (title: string) =>
          `需要确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title, text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\``;
        writeFileSync(alignmentOutput, proposal("旧约定", "范围：旧\n验收项：旧\n待验项：无"));
        writeFileSync(developmentOutput, question("旧开发问题"));
        await send(`stale-first-${id}`);
        await approveAgreement(await waitCard("旧约定"));
        const oldQuestion = await waitCard("旧开发问题");
        if (!generationChange) {
          writeFileSync(alignmentOutput, proposal("新约定", "范围：新\n验收项：新\n待验项：无"));
          await send("stale-second");
          await approveAgreement(await waitCard("新约定"));
          for (let i = 0; i < 150; i++) {
            await worker.tick();
            if (developments().length === 2 && worker.entries().length === 0) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        }
        const stateDir = join(repo, ".git", "issue-tracker-workspaces");
        const digest = createHash("sha256").update(next.id).digest("hex");
        const generation = join(stateDir, `${digest}.conflict-generation`);
        const agreement = join(stateDir, `${digest}.agreement-current.json`);
        const binding = join(stateDir, `${digest}.development-current.json`);
        const oldAgreement = readFileSync(agreement, "utf8");
        const oldBinding = readFileSync(binding, "utf8");
        const before = developments().length;
        assert.equal(before, generationChange ? 1 : 2);
        if (generationChange) writeFileSync(generation, "1");
        const answer = await owner.answer(oldQuestion.id, { choice: 0 });
        assert.deepEqual(answer, { changed: true, state: "decided" });
        const answerProcessed = async () =>
          (await owner.state()).recentCards.some(
            (card: { id: number; state: string }) => card.id === oldQuestion.id && card.state === "done",
          );
        for (let i = 0; i < 150; i++) {
          await worker.tick();
          if (worker.entries().length === 0 && (await answerProcessed())) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok(await answerProcessed(), `Answer to card ${oldQuestion.id} did not finish processing`);
        assert.equal(developments().length, before);
        assert.equal(readFileSync(binding, "utf8"), oldBinding);
        assert.equal(readFileSync(agreement, "utf8"), oldAgreement);
      } finally {
        writeFileSync(itemPath, JSON.stringify(item));
        for (const path of [alignmentOutput, developmentOutput, cmuxState, piLog, launchLog])
          rmSync(path, { force: true });
      }
    },
  );

test("mixed stale and current answers continue only current development after recovery", async () => {
  const next = { ...item, id: "MIXED-RECOVERY-05", rootId: "MIXED-RECOVERY-05" };
  const stateDir = join(repo, ".git", "issue-tracker-workspaces");
  const routesDir = join(stateDir, "agreement-routes");
  const context = join(home, "mixed-recovery-context.json");
  const receiver = join(dirname(fileURLToPath(import.meta.url)), "../examples/recipes/issue-tracker/receive-run.ts");
  const waitCard = async (title: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (entry: { title: string; state: string }) => entry.title === title && entry.state === "open",
      );
      if (card && worker.entries().length === 0) return card;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Missing card ${title}`);
  };
  const invoke = () =>
    spawnSync(process.execPath, [receiver], {
      cwd: repo,
      env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context },
      encoding: "utf8",
    });
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    for (const version of ["A", "B"]) {
      const title = `混合约定 ${version}`;
      writeFileSync(
        alignmentOutput,
        `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: `范围：${version}\n验收项：${version}\n待验项：无`, options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
      );
      writeFileSync(
        developmentOutput,
        `需要确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: `混合开发问题 ${version}`, text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\``,
      );
      await source.event({
        id: `mixed-recovery-${version}`,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
      await approveAgreement(await waitCard(title));
      await waitCard(`混合开发问题 ${version}`);
    }
    const answers = ["A", "B"].map((version, index) => {
      const title = `混合开发问题 ${version}`;
      const name = readdirSync(routesDir).find((entry) => {
        const route = JSON.parse(readFileSync(join(routesDir, entry), "utf8"));
        return route.itemId === next.id && route.kind === "development" && route.title === title;
      });
      assert.ok(name);
      const route = JSON.parse(readFileSync(join(routesDir, name), "utf8"));
      return {
        card: 900001 + index,
        title,
        options: route.options,
        choice: 0,
        about: `${route.reference}\nissue-route:${name.replace(/\.json$/, "")}`,
      };
    });
    writeFileSync(context, JSON.stringify({ events: [], answers }));
    writeFileSync(trackerDown, "down");
    const launches = readFileSync(launchLog, "utf8");
    const worktree = join(home, `hasaki-worktree-${next.id}-avatar`);
    const before = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    const outage = invoke();
    assert.match(outage.stdout, /请核对工作项和访问权限/);
    assert.equal(readFileSync(launchLog, "utf8"), launches);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    const token = /issue-continuation:([a-f0-9]{64})/.exec(outage.stdout)?.[1];
    assert.ok(token);
    const saved = JSON.parse(readFileSync(join(stateDir, "continuations", `${token}.json`), "utf8"));
    assert.deepEqual(saved.answers, [answers[1]]);
    rmSync(trackerDown);
    writeFileSync(developmentOutput, "当前开发已完成");
    writeFileSync(developmentEdit, "mixed recovery edit");
    const recoveryAbout = /issue-tracker-dispatch:[a-f0-9]{64}\\nissue-continuation:[a-f0-9]{64}/
      .exec(outage.stdout)?.[0]
      .replace("\\n", "\n");
    assert.ok(recoveryAbout);
    writeFileSync(
      context,
      JSON.stringify({
        events: [],
        answers: [
          {
            card: 900003,
            title: "请核对工作项和访问权限",
            options: ["已恢复，继续", "稍后再说"],
            choice: 0,
            about: recoveryAbout,
          },
        ],
      }),
    );
    const resumed = invoke();
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.match(resumed.stdout, /当前开发已完成/, resumed.stderr);
    assert.notEqual(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), before);
    assert.equal(readFileSync(join(worktree, "file"), "utf8"), "mixed recovery edit");
    assert.equal(
      readFileSync(launchLog, "utf8")
        .slice(launches.length)
        .split("\n")
        .filter((line) => line === "development").length,
      1,
    );
    const received = JSON.parse(readFileSync(developmentContext, "utf8"));
    assert.ok(received.answers.some((answer: { card: number }) => answer.card === answers[1].card));
    assert.ok(!received.answers.some((answer: { card: number }) => answer.card === answers[0].card));
  } finally {
    for (const path of [trackerDown, alignmentOutput, developmentOutput, developmentEdit])
      rmSync(path, { force: true });
    writeFileSync(itemPath, JSON.stringify(item));
  }
});

test("identical agreement text after material change has a new identity and rejects old answers", async () => {
  const originalPi = readFileSync(pi, "utf8");
  const next = { ...item, id: "STALE-IDENTITY-198", rootId: "STALE-IDENTITY-198" };
  const developmentsForItem = () =>
    readFileSync(itemLaunchLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.phase === "development" && entry.cwd.endsWith(`/hasaki-worktree-${next.id}-avatar`));
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    const proposal = (title: string, text: string) =>
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({
        ask: [{ key: "issue-confirm", title, text, options: ["确认整份约定", "继续讨论"] }],
      })}\n\`\`\``;
    const send = async (id: string) => {
      await source.event({
        id,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
    };
    const waitCard = async (title: string) => {
      for (let i = 0; i < 150; i++) {
        await worker.tick();
        const card = (await owner.state()).cards.find(
          (c: { title: string; text: string; state: string }) =>
            c.state === "open" && c.title === title && (title !== "请核对工作项和访问权限" || c.text.includes(next.id)),
        );
        if (card && worker.entries().length === 0) return card;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Missing card ${title}`);
    };
    const question = (title: string) =>
      `需要确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title, text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\``;
    writeFileSync(alignmentOutput, proposal("旧约定", "范围：旧\n验收项：旧\n待验项：无"));
    writeFileSync(developmentOutput, question("旧开发问题"));
    await send("same-first");
    await approveAgreement(await waitCard("旧约定"));
    const oldQuestion = await waitCard("旧开发问题");
    const stateDir = join(repo, ".git", "issue-tracker-workspaces");
    const digest = createHash("sha256").update(next.id).digest("hex");
    const currentPath = join(stateDir, `${digest}.agreement-current.json`);
    const oldIdentity = readFileSync(currentPath, "utf8");
    writeFileSync(itemPath, JSON.stringify({ ...next, description: "requirements: changed substantially" }));
    writeFileSync(
      pi,
      readFileSync(pi, "utf8").replace(
        ".tracker.item.description!=='requirements'",
        ".tracker.item.description.startsWith('requirements')===false",
      ),
    );
    writeFileSync(alignmentOutput, proposal("旧约定", "范围：旧\n验收项：旧\n待验项：无"));
    await send("same-second");
    await approveAgreement(await waitCard("旧约定"));
    await waitCard("旧开发问题");
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      if (developmentsForItem().length === 2 && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const before = developmentsForItem().length;
    assert.equal(before, 2);
    const newIdentity = readFileSync(currentPath, "utf8");
    assert.notEqual(newIdentity, oldIdentity);
    const calls = readFileSync(piLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const developments = calls.filter((args: string[]) => args.includes(`${next.id} · 开发`));
    assert.equal(developments.length, 2);
    assert.equal(
      developments[0][developments[0].indexOf("--session-id") + 1],
      developments[1][developments[1].indexOf("--session-id") + 1],
    );
    const worktree = join(home, `hasaki-worktree-${next.id}-avatar`);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
    const binding = join(stateDir, `${digest}.development-current.json`);
    const currentBinding = readFileSync(binding, "utf8");
    const launches = developmentsForItem().length;
    await owner.answer(oldQuestion.id, { choice: 0 });
    for (let i = 0; i < 150; i++) {
      await worker.tick();
      if (
        worker.entries().length === 0 &&
        (await owner.state()).runs.some((run: { events: { summary: string }[] }) =>
          run.events.some((event) => event.summary === "旧开发问题"),
        )
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(developmentsForItem().length, before);
    assert.equal(readFileSync(currentPath, "utf8"), newIdentity);
    assert.equal(readFileSync(binding, "utf8"), currentBinding);
    assert.equal(developmentsForItem().length, launches);
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), head);
  } finally {
    writeFileSync(pi, originalPi);
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, developmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

test("replacement final agreement closes only the bound old final card", async () => {
  const id = "REPLACE-FINAL-19";
  const next = { ...item, id, rootId: id };
  const proposal = (title: string) =>
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：头像\n验收项：显示头像\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``;
  const waitCard = async (title: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (entry: { title: string; state: string }) => entry.title === title && entry.state === "open",
      );
      if (card && worker.entries().length === 0) return card;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Missing card ${title}`);
  };
  const send = (event: string) =>
    source.event({
      id: event,
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
    });
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(alignmentOutput, proposal("旧约定 19"));
    await send("replacement-old-19");
    const old = await chooseDesign(await waitCard("旧约定 19"));
    writeFileSync(
      alignmentOutput,
      `待你处理：普通问题\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: "普通问题 19", text: "请选择", options: ["是", "否"], replaces: [old.id] }] })}\n\`\`\``,
    );
    await send("replacement-model-19");
    await waitCard("普通问题 19");
    assert.equal((await owner.state()).cards.find((card: { id: number }) => card.id === old.id)?.state, "open");
    await source.event({ id: "replacement-unrelated-19", type: "issue.ready", subject: "OTHER-19", summary: "ready" });
    const other = hub.claimNext("receiver", "replacement-unrelated-19", Date.now() + 5000);
    assert.ok(other);
    hub.finish(
      other.run,
      other.token,
      { outcome: "done", ask: [{ title: old.title, text: old.text, options: old.options }] },
      Date.now() + 5000,
    );
    const unrelated = (await owner.state()).cards.find(
      (card: { id: number; title: string }) => card.id !== old.id && card.title === old.title,
    );
    assert.ok(unrelated);
    writeFileSync(alignmentOutput, proposal("新约定 19"));
    await send("replacement-new-19");
    const replacementDesign = await waitCard("新约定 19");
    assert.equal((await owner.state()).cards.find((card: { id: number }) => card.id === old.id)?.state, "open");
    const replacement = await chooseDesign(replacementDesign);
    const routes = join(repo, ".git", "issue-tracker-workspaces", "agreement-routes");
    const savedRoutes = readdirSync(routes).map((name) => JSON.parse(readFileSync(join(routes, name), "utf8")));
    for (const title of ["旧约定 19", "新约定 19"]) {
      const agreement = savedRoutes.find(
        (entry) => entry.itemId === id && entry.kind === "agreement" && entry.title === title,
      );
      assert.ok(agreement);
      assert.equal(agreement.baseAgreement, null);
    }
    const state = await owner.state();
    const cards = state.cards;
    assert.equal(state.recentCards.find((card: { id: number }) => card.id === old.id).state, "closed");
    assert.equal(cards.find((card: { id: number }) => card.id === unrelated.id).state, "open");
    assert.equal(cards.find((card: { id: number }) => card.id === replacement.id).state, "open");
    assert.equal((await owner.answer(old.id, { choice: 0 })).changed, false);
  } finally {
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, developmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

test("old agreement answer cannot start development after replacement publication", async () => {
  const id = "REPLACE-FINAL-RACE-19";
  const next = { ...item, id, rootId: id };
  const proposal = (title: string) =>
    `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: "范围：头像\n验收项：显示头像\n待验项：无", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``;
  const waitCard = async (title: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      const card = (await owner.state()).cards.find(
        (entry: { title: string; state: string }) => entry.title === title && entry.state === "open",
      );
      if (card && worker.entries().length === 0) return card;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Missing card ${title}`);
  };
  const send = (event: string) =>
    source.event({
      id: event,
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
    });
  try {
    writeFileSync(itemPath, JSON.stringify(next));
    writeFileSync(alignmentOutput, proposal("旧约定 19"));
    await send("replacement-race-old-19");
    const old = await chooseDesign(await waitCard("旧约定 19"));
    await source.event({
      id: "replacement-race-unrelated-19",
      type: "issue.ready",
      subject: "RACE-OTHER-19",
      summary: "ready",
    });
    const other = hub.claimNext("receiver", "replacement-race-unrelated-19", Date.now() + 5000);
    assert.ok(other);
    hub.finish(
      other.run,
      other.token,
      { outcome: "done", ask: [{ title: old.title, text: old.text, options: old.options }] },
      Date.now() + 5000,
    );
    const unrelated = (await owner.state()).cards.find(
      (card: { id: number; title: string }) => card.id !== old.id && card.title === old.title,
    );
    assert.ok(unrelated);
    writeFileSync(alignmentOutput, proposal("新约定 19"));
    await send("replacement-race-new-19");
    const design = await waitCard("新约定 19");
    let release!: () => void;
    let arrived!: () => void;
    const atBarrier = new Promise<void>((resolve) => (arrived = resolve));
    const barrier = new Promise<void>((resolve) => (release = resolve));
    resultBarrier = async () => {
      resultBarrier = undefined;
      arrived();
      await barrier;
    };
    await owner.answer(design.id, { choice: 1 });
    let heldTick: Promise<unknown> | undefined;
    for (let i = 0; i < 200; i++) {
      const tick = worker.tick();
      const held = await Promise.race([tick.then(() => false), atBarrier.then(() => true)]);
      if (held) {
        heldTick = tick;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(heldTick);
    assert.equal((await owner.answer(old.id, { choice: 0 })).changed, true);
    release();
    await heldTick;
    let replacement: { id: number } | undefined;
    for (let i = 0; i < 200; i++) {
      await worker.tick();
      replacement = (await owner.state()).cards.find(
        (card: { id: number; title: string; state: string }) =>
          card.id !== design.id && card.title === design.title && card.state === "open",
      );
      if (replacement && answerRuns(old.id).some((run) => run.state === "done") && worker.entries().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(replacement);
    assert.ok(answerRuns(old.id).some((run) => run.state === "done"));
    assert.ok(
      !existsSync(itemLaunchLog) ||
        !readFileSync(itemLaunchLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .some((entry) => entry.phase === "development" && entry.cwd.endsWith(`/hasaki-worktree-${id}-avatar`)),
    );
    const state = await owner.state();
    const cards = state.cards;
    assert.equal(state.recentCards.find((card: { id: number }) => card.id === old.id).state, "done");
    assert.equal(cards.find((card: { id: number }) => card.id === unrelated.id).state, "open");
    assert.equal(cards.find((card: { id: number }) => card.id === replacement.id).state, "open");
    assert.equal((await owner.answer(old.id, { choice: 0 })).changed, false);
  } finally {
    writeFileSync(itemPath, JSON.stringify(item));
    for (const path of [alignmentOutput, developmentOutput, cmuxState, piLog, launchLog]) rmSync(path, { force: true });
  }
});

for (const unbound of [false, true])
  test(`${unbound ? "an unbound" : "an older"} confirmation cannot replace a newer agreement with matching materials`, async () => {
    const next = { ...item, id: unbound ? "ABC-397" : "ABC-197", rootId: unbound ? "ABC-397" : "ABC-197" };
    const proposal = (title: string, scope: string) =>
      `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title, text: `范围：${scope}\n验收项：显示\n待验项：无`, options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``;
    const waitCard = async (title: string) => {
      for (let i = 0; i < 200; i++) {
        await worker.tick();
        const card = (await owner.state()).cards.find(
          (entry: { title: string; state: string }) => entry.title === title && entry.state === "open",
        );
        if (card && worker.entries().length === 0) return card;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Missing card ${title}`);
    };
    const send = async (id: string) =>
      source.event({
        id,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
    try {
      writeFileSync(itemPath, JSON.stringify(next));
      const developmentTitle = `新开发问题-${next.id}`;
      writeFileSync(
        developmentOutput,
        `需要确认\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ title: developmentTitle, text: "请选择", options: ["继续", "稍后"] }] })}\n\`\`\``,
      );
      writeFileSync(alignmentOutput, proposal("旧确认", "旧"));
      await send(`old-confirmation-first-${next.id}`);
      const oldConfirmation = await chooseDesign(await waitCard("旧确认"));
      if (unbound) {
        const routes = join(repo, ".git", "issue-tracker-workspaces", "agreement-routes");
        for (const name of readdirSync(routes)) {
          const path = join(routes, name);
          const saved = JSON.parse(readFileSync(path, "utf8"));
          if (saved.itemId === next.id && saved.kind === "agreement" && saved.title === "旧确认") {
            delete saved.baseAgreement;
            writeFileSync(path, JSON.stringify(saved));
          }
        }
      }
      writeFileSync(alignmentOutput, proposal("新确认", "新"));
      await send(`old-confirmation-second-${next.id}`);
      await approveAgreement(await waitCard("新确认"));
      await waitCard(developmentTitle);
      const stateDir = join(repo, ".git", "issue-tracker-workspaces");
      const digest = createHash("sha256").update(next.id).digest("hex");
      const agreement = join(stateDir, `${digest}.agreement-current.json`);
      const binding = join(stateDir, `${digest}.development-current.json`);
      const currentAgreement = readFileSync(agreement, "utf8");
      const currentBinding = readFileSync(binding, "utf8");
      const launches = readFileSync(launchLog, "utf8");
      const alignment = join(stateDir, `${digest}.alignment.json`);
      const materials = join(stateDir, `${digest}.materials.json`);
      const savedAlignment = readFileSync(alignment, "utf8");
      const savedMaterials = readFileSync(materials, "utf8");
      const cmuxBefore = readFileSync(cmuxState, "utf8");
      assert.equal((await owner.answer(oldConfirmation.id, { choice: 0 })).changed, false);
      assert.equal(readFileSync(alignment, "utf8"), savedAlignment);
      assert.equal(readFileSync(materials, "utf8"), savedMaterials);
      assert.equal(readFileSync(cmuxState, "utf8"), cmuxBefore);
      assert.equal(readFileSync(agreement, "utf8"), currentAgreement);
      assert.equal(readFileSync(binding, "utf8"), currentBinding);
      assert.equal(readFileSync(launchLog, "utf8"), launches);
    } finally {
      writeFileSync(itemPath, JSON.stringify(item));
      for (const path of [alignmentOutput, developmentOutput, cmuxState, piLog, launchLog])
        rmSync(path, { force: true });
    }
  });

for (const legacy of [false, true])
  test(`lost commit progress response preserves the ${legacy ? "legacy " : ""}installed commit and resumes after authorization returns`, async () => {
    const id = legacy ? "ABC-1700" : "ABC-700";
    const next = { ...item, id, rootId: id };
    let foreignCardId: number | undefined;
    try {
      await source.event({ id: `foreign-${id}`, type: "issue.ready", subject: `FOREIGN-${id}`, summary: "ready" });
      const foreignJob = hub.claimNext("receiver", `foreign-${id}`, Date.now());
      assert.ok(foreignJob);
      assert.deepEqual(
        foreignJob.context.events.map((event) => event.subject),
        [`FOREIGN-${id}`],
      );
      hub.finish(foreignJob.run, foreignJob.token, {
        outcome: "done",
        ask: [{ title: "请核对工作项和访问权限", text: `foreign ${id}`, options: ["已恢复，继续", "稍后再说"] }],
      });
      const foreignCard = hub.all<{ id: number }>("SELECT id FROM cards WHERE run_id=?", [foreignJob.run])[0];
      assert.ok(foreignCard);
      foreignCardId = foreignCard.id;
      assert.equal(
        (await owner.state()).cards.find(
          (card: { title: string; state: string }) => card.title === "请核对工作项和访问权限" && card.state === "open",
        )?.id,
        foreignCard.id,
      );
      writeFileSync(itemPath, JSON.stringify(next));
      writeFileSync(
        alignmentOutput,
        `范围已整理\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-confirm", title: "确认回写恢复", text: "范围：头像\n验收项：检查通过\n待验项：真机", options: ["确认整份约定", "继续讨论"] }] })}\n\`\`\``,
      );
      writeFileSync(developmentOutput, "已完成开发");
      writeFileSync(developmentEdit, "recovery edit");
      await source.event({
        id: `progress-recovery-${id}`,
        type: "issue.ready",
        subject: next.id,
        summary: "ready",
        detail: JSON.stringify({ id: next.id, excluded: [], unassigned: [] }),
      });
      const waitCard = async (title: string, previousId?: number) => {
        for (let i = 0; i < 250; i++) {
          await worker.tick();
          const matching = hub.all<{ id: number }>("SELECT id FROM cards WHERE lane=? AND title=? AND state=?", [
            id,
            title,
            "open",
          ]);
          const card = (await owner.state()).cards.find(
            (c: { id: number }) => c.id !== previousId && matching.some((entry) => entry.id === c.id),
          );
          if (card && worker.entries().length === 0) return card;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(`missing card ${title} for ${id}`);
      };
      const card = await waitCard("确认回写恢复");
      writeFileSync(join(home, "lose-progress"), "commit");
      await approveAgreement(card);
      const recovery = await waitCard("请核对工作项和访问权限");
      assert.notEqual(recovery.id, foreignCard.id);
      const worktree = join(home, `hasaki-worktree-${id}-avatar`);
      if (legacy) makeLegacyApproval(id);
      const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
      assert.equal(execFileSync("git", ["show", "HEAD:file"], { cwd: worktree, encoding: "utf8" }), "recovery edit");
      const deliveries = join(repo, ".git", "issue-tracker-workspaces", "deliveries");
      const deliveryProofs = () =>
        readdirSync(deliveries)
          .map((name) => ({
            run: name.replace(/\.json$/, ""),
            proof: JSON.parse(readFileSync(join(deliveries, name), "utf8")),
          }))
          .filter(({ proof }) => proof.itemId === id && proof.commit === commit);
      const initialProofs = deliveryProofs();
      assert.equal(initialProofs.length, 1, "installed commit must be recorded before failed progress writeback");
      const recorded = JSON.parse(readFileSync(join(home, "progress-ledger.json"), "utf8"));
      assert.ok(
        Object.values(recorded).some(
          (entry: any) => entry.data.target.id === id && entry.data.activity.content.startsWith(`本地提交：${commit}`),
        ),
      );
      assert.equal(existsSync(join(home, "lose-progress")), false);
      writeFileSync(trackerDown, "denied");
      await owner.answer(recovery.id, { choice: 0 });
      const retry = await waitCard("请核对工作项和访问权限", recovery.id);
      assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), commit);
      rmSync(trackerDown);
      writeFileSync(
        itemPath,
        JSON.stringify({
          ...next,
          description: "material drift after local delivery",
          children: [{ ...item, id: `${id}-new-child`, rootId: id, parentId: id, type: "TASK", ownerId: null }],
        }),
      );
      writeFileSync(join(worktree, "file"), "later ordinary edit");
      execFileSync("git", ["add", "file"], { cwd: worktree });
      const indexBefore = execFileSync("git", ["write-tree"], { cwd: worktree, encoding: "utf8" }).trim();
      const statusBefore = execFileSync("git", ["status", "--porcelain=v1"], { cwd: worktree, encoding: "utf8" });
      const launches = readFileSync(launchLog, "utf8");
      await owner.answer(retry.id, { choice: 0 });
      for (let i = 0; i < 250; i++) {
        await worker.tick();
        const attempts = readFileSync(progressLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.data.target.id === next.id);
        if (attempts.length === 3 && worker.entries().length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const attempts = readFileSync(progressLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.data.target.id === next.id);
      assert.equal(attempts.length, 3);
      const recoveredProofs = deliveryProofs();
      assert.ok(recoveredProofs.length > initialProofs.length);
      for (const { run, proof } of recoveredProofs) {
        const turn = JSON.parse(
          readFileSync(join(repo, ".git", "issue-tracker-workspaces", "turns", `${run}.json`), "utf8"),
        ).key;
        assert.equal(proof.turnKey, turn);
        assert.equal(proof.intentKey, initialProofs[0].proof.intentKey);
      }
      assert.deepEqual(attempts[1], attempts[2]);
      const entry = new URL("../examples/recipes/issue-tracker/receive-run.ts", import.meta.url);
      const context = join(home, `delivered-${id}.json`);
      writeFileSync(
        context,
        JSON.stringify({
          events: [
            {
              id: `redispatch-${id}`,
              source: "issue-tracker",
              type: "issue.ready",
              subject: id,
              detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
            },
          ],
          answers: [],
        }),
      );
      const redispatch = spawnSync(process.execPath, [fileURLToPath(entry)], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: context },
      });
      assert.equal(redispatch.status, 0, redispatch.stderr);
      assert.match(redispatch.stdout, /已本地交付/);
      assert.equal(readFileSync(launchLog, "utf8"), launches);
      const ledger = Object.values(JSON.parse(readFileSync(join(home, "progress-ledger.json"), "utf8"))).filter(
        (entry: any) => entry.data.target.id === next.id,
      );
      assert.equal(ledger.length, 2);
      assert.notEqual(attempts[0].metadata.idempotencyKey, attempts[1].metadata.idempotencyKey);
      assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), commit);
      assert.equal(readFileSync(join(worktree, "file"), "utf8"), "later ordinary edit");
      assert.equal(execFileSync("git", ["write-tree"], { cwd: worktree, encoding: "utf8" }).trim(), indexBefore);
      assert.equal(
        execFileSync("git", ["status", "--porcelain=v1"], { cwd: worktree, encoding: "utf8" }),
        statusBefore,
      );
      assert.equal(JSON.parse(readFileSync(itemPath, "utf8")).status, "TODO");
    } finally {
      for (const path of [
        alignmentOutput,
        developmentOutput,
        developmentEdit,
        trackerDown,
        join(home, "lose-progress"),
      ])
        rmSync(path, { force: true });
      writeFileSync(itemPath, JSON.stringify(item));
      if (foreignCardId !== undefined) await owner.resolve(foreignCardId, "测试结束");
    }
  });

test("native interruption waits for an explicit supplement and keeps the original session and edits", (t) => {
  const id = "ABC-NATIVE";
  const config = readFileSync(configPath, "utf8");
  const state = join(repo, ".git", "issue-tracker-workspaces");
  const context = join(home, "native-context.json");
  const receiver = fileURLToPath(new URL("../examples/recipes/issue-tracker/receive-run.ts", import.meta.url));
  const launch = (run: number, stage = "alignment") =>
    join(state, `${createHash("sha256").update(`issue-receiver-run:${run}`).digest("hex")}.${stage}-launch.json`);
  const execute = (run: number, input: object, outcome: object, stage = "alignment") => {
    writeFileSync(context, JSON.stringify(input));
    const response = spawnSync(process.execPath, [receiver], {
      cwd: repo,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        AGENT_AUTOLOOP_RUN: String(run),
        AGENT_AUTOLOOP_CONTEXT: context,
        FAKE_TERMINAL_LAUNCH: launch(run, stage),
        FAKE_TERMINAL_OUTCOME: JSON.stringify(outcome),
      },
    });
    assert.equal(response.status, 0, response.error?.message ?? response.stderr);
    const parsed = readMessage(response.stdout);
    if (parsed.outcome === "nothing") {
      assert.equal(existsSync(launch(run, stage)), false);
      return;
    }
    assert.equal(parsed.outcome, "done", response.stdout);
    assert.ok(!parsed.receipt?.later, "must not schedule a retry");
    if (!parsed.receipt?.ask) {
      assert.match(response.stdout, /检查通过，本地提交/);
      return;
    }
    assert.ok(Array.isArray(parsed.receipt?.ask), response.stdout);
    return parsed.receipt.ask[0];
  };
  t.after(() => {
    writeFileSync(configPath, config);
    writeFileSync(itemPath, JSON.stringify(item));
    rmSync(developmentEdit, { force: true });
  });
  writeFileSync(
    configPath,
    JSON.stringify({ ...JSON.parse(config), interactiveAlignment: true, interactiveDevelopment: true }),
  );
  writeFileSync(itemPath, JSON.stringify({ ...item, id, rootId: id }));
  const dispatch = {
    events: [
      {
        id,
        source: "issue-tracker",
        type: "issue.ready",
        subject: id,
        detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
      },
    ],
    answers: [],
  };
  const pause = execute(81001, dispatch, { kind: "interrupted" });
  assert.equal(pause.title, "需求对齐已暂停");
  assert.match(pause.text, /已打断，等待继续/);
  const original = JSON.parse(readFileSync(launch(81001), "utf8"));
  assert.deepEqual(JSON.parse(readFileSync(launch(81001) + ".owner-card", "utf8")), { run: 81001, about: pause.about });
  assert.deepEqual(execute(81001, dispatch, { kind: "failed" }), pause);
  writeFileSync(join(original.cwd, "file"), "uncommitted");
  const text = "只修改预览\n$(touch injected)";
  const answer = { events: [], answers: [{ ...pause, card: 81, choice: null, text }] };
  const sessionPath = join(state, `${createHash("sha256").update(id).digest("hex")}.alignment.json`);
  const saved = JSON.parse(readFileSync(sessionPath, "utf8"));
  writeFileSync(
    sessionPath,
    JSON.stringify({ ...saved, entry: { ...saved.entry, session: alignmentSession("other") } }),
  );
  const blocked = execute(81002, answer, { kind: "completed", text: "不应运行" });
  assert.equal(blocked.title, pause.title);
  assert.match(blocked.text, /原会话/);
  assert.equal(existsSync(launch(81002)), false);
  const handoff = `${launch(81001)}.owner-card`;
  const replacement = { run: 81002, about: blocked.about };
  assert.deepEqual(JSON.parse(readFileSync(handoff, "utf8")), replacement);
  const competing = JSON.stringify({ run: 81000, about: "another card" });
  writeFileSync(handoff, competing);
  assert.deepEqual(execute(81002, answer, { kind: "failed" }), blocked);
  assert.equal(readFileSync(handoff, "utf8"), competing);
  writeFileSync(handoff, JSON.stringify({ run: 81001, about: pause.about }));
  assert.deepEqual(execute(81002, answer, { kind: "failed" }), blocked);
  assert.deepEqual(JSON.parse(readFileSync(handoff, "utf8")), replacement);
  writeFileSync(sessionPath, JSON.stringify(saved));
  const resumed = { events: [], answers: [{ ...blocked, card: 82, choice: 0, text: "先做小图" }] };
  const response = {
    kind: "completed",
    text: '待确认\n\n```agent-autoloop\n{"ask":[{"key":"issue-confirm","title":"确认预览","text":"范围：预览\\n验收项：显示预览\\n待验项：无","options":["确认整份约定","继续讨论"]}]}\n```',
  };
  const design = execute(81003, resumed, response);
  assert.equal(design.title, "确认预览");
  const next = JSON.parse(readFileSync(launch(81003), "utf8"));
  assert.equal(next.identity.session, original.identity.session);
  assert.equal(next.resume, true);
  assert.equal(next.cwd, original.cwd);
  assert.equal(execute(81003, resumed, response).title, "确认预览");
  assert.equal(execute(81004, resumed, response), undefined);
  assert.equal(readFileSync(join(original.cwd, "file"), "utf8"), "uncommitted");
  assert.ok(!next.args.join(" ").includes("injected"));
  assert.deepEqual(
    JSON.parse(readFileSync(next.material, "utf8")).answers.map((a: { text: string }) => a.text),
    [text, "先做小图"],
  );
  const approval = execute(81005, { events: [], answers: [{ ...design, card: 83, choice: 1 }] }, response);
  const development = execute(
    81006,
    { events: [], answers: [{ ...approval, card: 84, choice: 0 }] },
    { kind: "disconnected" },
    "development",
  );
  assert.equal(development.title, "开发已暂停");
  assert.match(development.text, /连接异常.*待核实/);
  const developmentLaunch = launch(81006, "development");
  assert.deepEqual(JSON.parse(readFileSync(developmentLaunch + ".owner-card", "utf8")), {
    run: 81006,
    about: development.about,
  });
  const retry = execute(
    81007,
    { events: [], answers: [{ ...development, card: 85, choice: 0, text: "保留改动" }] },
    { kind: "failed" },
    "development",
  );
  assert.match(retry.text, /已中断/);
  const firstB = JSON.parse(readFileSync(developmentLaunch, "utf8"));
  const secondB = JSON.parse(readFileSync(launch(81007, "development"), "utf8"));
  assert.notEqual(firstB.identity.session, original.identity.session);
  assert.equal(secondB.identity.session, firstB.identity.session);
  assert.equal(secondB.cwd, firstB.cwd);
  assert.equal(secondB.resume, true);
  assert.equal(JSON.parse(readFileSync(secondB.material, "utf8")).answers.answers.at(-1).text, "保留改动");
  writeFileSync(developmentEdit, "uncommitted");
  const finish = { events: [], answers: [{ ...retry, card: 86, choice: 0 }] };
  const completed = { kind: "completed", text: "已完成开发" };
  execute(81008, finish, completed, "development");
  const history = readFileSync(launch(81008, "development") + ".history", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).kind);
  assert.deepEqual(history, ["resumed", "delivered"]);
  execute(81009, dispatch, completed);
  const writes = readFileSync(progressLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.data.target.id === id);
  assert.equal(writes.filter((entry) => entry.data.activity.content.startsWith("本地提交：")).length, 1);
});
