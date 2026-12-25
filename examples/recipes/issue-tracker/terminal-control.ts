import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HubError } from "../../../protocol/client.ts";
import { stopFencePath } from "./stop-fence.ts";
import { alignmentSurfaceState } from "./alignment-surface.ts";
import {
  continuationAbout,
  continuationScope,
  developmentPausedOptions,
  pausedOptions,
  pauseStage,
} from "./continuation-card.ts";

type Identity = { itemId: string; stage: "alignment" | "development"; session: string; round: string };
type Control = { kind: "pause"; id: string } | { kind: "supplement"; id: string; text: string };
export type TerminalRequest = { launch: string; identity: Identity } & (
  | { kind: "status" }
  | Control
  | { kind: "stop"; run: number; condition: { issued: number; events: number[] } }
  | { kind: "resume"; run: number; card: number; version: number; text?: string }
);
export type TerminalConfig = {
  stateDirectory: string;
  cmux?: string;
  timeoutMs?: number;
  hubUrl?: string;
  ownerKeyFile?: string;
};

function privatePath(path: string, directory = false) {
  const file = lstatSync(path);
  if (
    !isAbsolute(path) ||
    !process.getuid ||
    file.uid !== process.getuid() ||
    (file.mode & 0o077) !== 0 ||
    !(directory ? file.isDirectory() : file.isFile())
  )
    throw new Error("请核对文件路径、所有者和访问权限");
}
function read(path: string) {
  privatePath(path);
  return readFileSync(path, "utf8");
}
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const nonempty = (value: unknown) => typeof value === "string" && value.trim().length > 0;
function sameIdentity(expected: Identity, actual: Identity) {
  return (
    expected.itemId === actual?.itemId &&
    expected.stage === actual.stage &&
    expected.session === actual.session &&
    expected.round === actual.round
  );
}
function result(path: string) {
  if (!exists(`${path}.result`)) return;
  const exit = JSON.parse(read(`${path}.result`));
  const frame = exit.status === 0 && exit.transcript ? JSON.parse(exit.transcript) : undefined;
  return { kind: frame?.kind, hungUp: exit.hungUp === true };
}
function live(path: string) {
  if (!exists(`${path}.native`) || exists(`${path}.closed`) || exists(`${path}.next`)) return false;
  const pid = Number(read(`${path}.native`));
  if (!positive(pid) || pid === 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function status(
  path: string,
  identity: Identity,
  surface: { window: string; workspace: string; id: string },
  command: string,
) {
  if (exists(`${path}.next`)) return "superseded";
  const history = exists(`${path}.history`)
    ? read(`${path}.history`)
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  if (!history.every((entry) => sameIdentity(identity, entry))) throw new Error("终端历史与本轮不符");
  const last = history.at(-1)?.kind;
  const exit = result(path);
  const closed = exists(`${path}.closed`);
  if (closed) privatePath(`${path}.closed`);
  if (exit?.kind === "completed") return last === "waiting-confirmation" ? "waiting-confirmation" : "completed";
  if (exit?.kind === "paused" || exit?.kind === "interrupted") return exit.kind as "paused" | "interrupted";
  if (exit?.hungUp)
    return closed && alignmentSurfaceState(command, surface) === "missing" ? "interrupted" : "pending-verification";
  if (last === "cancelled") return closed ? "stopped" : "pending-verification";
  if (exit || closed) return closed || exit?.kind === "failed" ? "interrupted" : "pending-verification";
  if (!last) return "starting";
  if (last === "interrupted" || last === "paused") return last as "paused" | "interrupted";
  if (
    (last !== "started" && last !== "resumed") ||
    !history.some((entry) => entry.kind === "started") ||
    !live(path) ||
    alignmentSurfaceState(command, surface) !== "present"
  )
    return "pending-verification";
  // A round can settle while cmux is answering the three queries.
  return live(path) && !exists(`${path}.result`) ? "running" : "pending-verification";
}

async function publish(path: string, request: Control, timeoutMs = 5000) {
  const { id, kind } = request;
  if (
    typeof id !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
    !positive(timeoutMs) ||
    timeoutMs > 30000 ||
    (kind === "supplement" ? !nonempty(request.text) : "text" in request)
  )
    throw new Error("请核对请求编号、补充内容和等待时间");
  const directory = `${path}.controls`;
  privatePath(directory, true);
  const base = join(directory, id);
  const file = `${base}.json`;
  const ack = `${base}.ack`;
  const bytes = JSON.stringify({ kind, id, ...(kind === "supplement" && { text: request.text }) });
  if (!exists(file)) {
    const exit = result(path);
    if (!live(path) || (exit && !(kind === "supplement" && exit.kind === "completed")) || exists(ack))
      throw new Error("本轮已结束或无法核实，请刷新状态");
    const temp = `${base}.${randomUUID()}.tmp`;
    writeFileSync(temp, bytes, { mode: 0o600, flag: "wx" });
    try {
      // A competing publisher may win. Never replace its payload or its acknowledgement.
      linkSync(temp, file);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    } finally {
      rmSync(temp);
    }
  }
  if (read(file) !== bytes) throw new Error("这个请求编号已用于不同内容");
  const deadline = performance.now() + timeoutMs;
  while (!exists(ack)) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) return "pending" as const;
    await delay(Math.min(50, remaining));
  }
  const { status } = JSON.parse(read(ack));
  if (status !== "received" && status !== "rejected") throw new Error("无法识别终端回执");
  return status as "received" | "rejected";
}

function owner({ ownerKeyFile, hubUrl }: TerminalConfig) {
  if (!ownerKeyFile || !hubUrl || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
    throw new Error("请核对中台和本人密钥配置");
  const url = new URL(hubUrl);
  const local = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || url.href !== `${url.origin}/`) throw new Error("请核对中台地址");
  const key = read(ownerKeyFile).trim();
  if (!key) throw new Error("缺少本人密钥");
  return async (path: string, body?: object) => {
    const reply = await fetch(url.origin + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!reply.ok) throw new HubError(reply.status, `中台返回 ${reply.status}`);
    return reply.json();
  };
}

export async function terminalControl(request: TerminalRequest, config: TerminalConfig) {
  const { identity, launch, kind } = request;
  const { stateDirectory, cmux = "cmux" } = config;
  privatePath(stateDirectory, true);
  if (
    !nonempty(identity?.itemId) ||
    !nonempty(identity.session) ||
    typeof identity.round !== "string" ||
    !/^[a-f0-9]{64}$/.test(identity.round) ||
    (identity.stage !== "alignment" && identity.stage !== "development") ||
    launch !== `${identity.round}.${identity.stage}-launch.json`
  )
    throw new Error("请核对终端启动记录名称和轮次");
  const path = join(stateDirectory, launch);
  const saved = JSON.parse(read(path));
  const { surface } = saved;
  if (
    !sameIdentity(identity, saved.identity) ||
    !nonempty(surface?.window) ||
    !nonempty(surface.workspace) ||
    !nonempty(surface.id)
  )
    throw new Error("终端启动记录与请求不符");
  if (kind === "status") return { status: status(path, identity, surface, cmux) };
  if (kind === "pause" || kind === "supplement") return { status: await publish(path, request, config.timeoutMs) };
  if ((kind !== "stop" && kind !== "resume") || !positive(request.run)) throw new Error("请核对操作和中台轮次编号");
  const { run } = request;
  const turns = join(stateDirectory, "turns");
  privatePath(turns, true);
  const turn = JSON.parse(read(join(turns, `${run}.json`))).key;
  if (
    exists(`${path}.next`) ||
    typeof turn !== "string" ||
    !/^[a-f0-9]{64}$/.test(turn) ||
    (kind === "stop" && turn !== identity.round)
  )
    throw new Error("中台轮次与启动记录不符");
  const call = owner(config);
  if (kind === "stop") {
    const { condition } = request;
    if (
      !positive(condition?.issued) ||
      !Array.isArray(condition.events) ||
      !condition.events.length ||
      !condition.events.every(positive) ||
      !live(path) ||
      result(path)
    )
      throw new Error("请刷新本轮停止条件");
    const reply = await call(`/v1/runs/${run}/cancel`, { condition });
    if (reply?.ok !== true) throw new Error("中台未确认停止请求");
    return { status: "stopping" as const };
  }
  const { card, version, text } = request;
  if (text !== undefined && !nonempty(text)) throw new Error("请填写补充要求或直接继续");
  if (!positive(card) || !positive(version) || saved.ownerHandoff !== true) throw new Error("请核对暂停记录和卡片版本");
  const facts = await call(`/v1/runs/${run}/why`);
  let current;
  for (const fact of facts)
    for (const change of fact.changes)
      if (change.table === "cards" && change.key === String(card)) current = change.row;
  const target = JSON.parse(read(`${path}.owner-card`));
  const match = typeof target.about === "string" && continuationAbout.exec(target.about);
  const options = identity.stage === "alignment" ? pausedOptions : developmentPausedOptions;
  if (
    !match ||
    target.run !== run ||
    current?.id !== card ||
    current.run_id !== run ||
    current.version !== version ||
    current.state !== "open" ||
    current.kind !== "ask" ||
    pauseStage(current.title) !== identity.stage ||
    current.about !== target.about ||
    current.options !== JSON.stringify(options)
  )
    throw new Error("暂停卡已变化，请刷新状态");
  const directory = join(stateDirectory, "continuations");
  privatePath(directory, true);
  const route = JSON.parse(read(join(directory, `${match[2]}.json`)));
  // A failed resume can issue a new card while the terminal still belongs to the original launch.
  const { pauseRound = identity.round, pauseRun } = route;
  const scope = continuationScope(match[1], undefined, identity.stage, route.project);
  const exit = result(path);
  if (
    !exit ||
    exit.kind === "completed" ||
    (exit.hungUp && status(path, identity, surface, cmux) !== "interrupted") ||
    route.reference !== match[1] ||
    !sameIdentity(identity, route.pauseOrigin) ||
    turn !== pauseRound ||
    ((pauseRound !== identity.round || pauseRun !== undefined) && pauseRun !== run) ||
    route.pauseChallenge !== undefined ||
    route.pauseCwd !== saved.cwd ||
    route.pauseReason !== (exit.hungUp ? "disconnected" : (exit.kind ?? "failed")) ||
    read(join(directory, `${scope}.open`)) !== match[2] ||
    exists(stopFencePath(stateDirectory, identity.itemId)) ||
    exists(`${path}.next`)
  )
    throw new Error("暂停记录已变化，请刷新状态");
  const reply = await call(`/v1/cards/${card}/answer`, { choice: 0, text });
  if (reply?.changed !== true || reply.state !== "decided") throw new Error("暂停卡已处理，请刷新状态");
  return { status: "resumed" as const };
}

if (import.meta.main) {
  try {
    const config = JSON.parse(read(process.argv[2]));
    const request = JSON.parse(readFileSync(0, "utf8"));
    process.stdout.write(`${JSON.stringify(await terminalControl(request, config))}\n`);
  } catch (error) {
    process.stderr.write(
      error instanceof HubError ? `${error.message}\n` : "操作未确认，请核对配置、轮次和当前状态。\n",
    );
    process.exitCode = 1;
  }
}
