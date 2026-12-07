import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { object } from "./agent.ts";
import { lock, type Launch } from "./launch.ts";
import { sandboxCommand } from "./project.ts";

function groupAlive(pid: number) {
  return execFileSync("ps", ["-ax", "-o", "pgid=", "-o", "stat="], { encoding: "utf8" })
    .split("\n")
    .some((line) => {
      const [group, state] = line.trim().split(/\s+/);
      return Number(group) === pid && state && !state.startsWith("Z");
    });
}

function signalGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!object(error) || error.code !== "ESRCH") throw error;
  }
}

function save(path: string, value: Record<string, string | number>) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

async function run(
  config: Launch,
  emit: (event: Record<string, string>) => void,
  cancelled: AbortSignal,
  disconnected: AbortSignal,
  address: string,
  proceed: () => Promise<boolean>,
) {
  const release = lock(config.dir, "execution");
  const sessions = join(config.dir, "sessions");
  try {
    mkdirSync(sessions, { recursive: true, mode: 0o700 });
    const stopping = AbortSignal.any([cancelled, disconnected]);
    if (stopping.aborted) return;
    const cwd = config.cwd ?? config.dir;
    const args = [
      "--mode",
      "json",
      "--session-dir",
      sessions,
      ...(config.resumeFile ? ["--session", config.resumeFile] : ["--session-id", config.session]),
      "--no-extensions",
      "--no-approve",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-mcp",
      ...(config.repairing ? ["--no-tools"] : ["--tools", config.sandbox ? "read,edit,write" : "read"]),
      ...(config.model ? ["--model", config.model] : []),
      ...(config.effort ? ["--thinking", config.effort] : []),
      "--",
      config.prompt,
    ];
    const invocation = config.sandbox ? sandboxCommand(cwd, sessions, config.pi, args) : { command: config.pi, args };
    const pi = spawn(
      "/bin/sh",
      [
        "-c",
        'IFS= read -r gate && [ "$gate" = go ] || exit 1; "$@"; exit "$?"',
        config.marker,
        invocation.command,
        ...invocation.args,
      ],
      {
        cwd,
        detached: true,
        env: { ...process.env, AGENT_AUTOLOOP_CONTEXT: config.context },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const pid = pi.pid;
    const exited = once(pi, "close");
    void exited.catch(() => {});
    pi.stdin.on("error", () => pi.stdin.destroy());
    if (!pid) {
      await exited;
      throw new Error("无法在 cmux 终端启动 Pi");
    }
    let stopped = false;
    let force: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (stopped || !groupAlive(pid)) return;
      stopped = true;
      signalGroup(pid, "SIGTERM");
      force = setTimeout(() => {
        if (groupAlive(pid)) signalGroup(pid, "SIGKILL");
      }, 3_000);
    };
    stopping.addEventListener("abort", stop, { once: true });
    if (stopping.aborted) stop();
    let said = "";
    let complete = false;
    let lastError = "";
    pi.stderr.on("data", (chunk: Buffer) => {
      lastError = `${lastError}${chunk}`.slice(-500);
      process.stderr.write(chunk);
    });
    const messages = createInterface({ input: pi.stdout, terminal: false, crlfDelay: Infinity });
    try {
      // The worker can verify the group even if the terminal and its relay both die.
      save(`${config.artifacts}.process.json`, { pid, marker: config.marker, producerPid: process.pid, address });
      if (!(await proceed()) || stopping.aborted) return;
      pi.stdin.end("go\n");
      emit({ type: "session", session: config.session });
      console.log(`Pi 正在处理飞书任务 ${config.subject}。会话 ${config.session}`);
      for await (const line of messages) {
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (!object(event)) continue;
        const message = event.message;
        if (event.type === "message_end" && object(message) && message.role === "assistant") {
          said =
            message.stopReason === "error" || message.stopReason === "aborted" || !Array.isArray(message.content)
              ? ""
              : message.content
                  .flatMap((block: unknown) =>
                    object(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : [],
                  )
                  .join("\n");
        }
        if (event.type === "agent_end" && !event.willRetry) complete = true;
      }
      const [code] = await exited;
      if (cancelled.aborted) return;
      if (code !== 0 || !complete || !said.trim()) throw new Error(lastError.trim() || "Pi 没有完成这轮飞书任务");
      console.log(said);
    } finally {
      try {
        if (groupAlive(pid)) {
          stop();
          while (groupAlive(pid)) await delay(50);
        }
      } finally {
        if (force) clearTimeout(force);
        stopping.removeEventListener("abort", stop);
      }
    }
    if (!cancelled.aborted) {
      const result = { session: config.session, text: said };
      save(`${config.artifacts}.receipt.json`, result);
      emit({ type: "receipt", ...result });
    }
  } finally {
    release();
  }
}

async function terminal(address: string) {
  const socket = createConnection({ path: address, allowHalfOpen: true });
  const cancelled = new AbortController();
  const disconnected = new AbortController();
  const status = AbortSignal.any([cancelled.signal, disconnected.signal]);
  const cancel = () => cancelled.abort();
  const disconnect = () => disconnected.abort();
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, cancel);
  process.on("SIGHUP", disconnect);
  socket.on("end", disconnect).on("close", disconnect).on("error", disconnect);
  const emit = (event: Record<string, string>) => {
    if (!socket.destroyed && !socket.writableEnded) socket.write(JSON.stringify(event) + "\n");
  };
  try {
    await once(socket, "connect");
    const lines = createInterface({ input: socket, terminal: false, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (line === "cancel") cancel();
    });
    const request = once(lines, "line", { signal: status });
    emit({
      type: "terminal",
      workspace: process.env.CMUX_WORKSPACE_ID ?? "",
      surface: process.env.CMUX_SURFACE_ID ?? "",
    });
    const [descriptor] = await request;
    await run(JSON.parse(descriptor), emit, cancelled.signal, disconnected.signal, address, async () => {
      const approved = once(lines, "line", { signal: status });
      emit({ type: "ready" });
      const [control] = await approved;
      return control === "go";
    });
    lines.close();
  } catch (error) {
    if (!status.aborted) {
      const message = error instanceof Error ? error.message : "终端里的 Pi 无法启动";
      emit({ type: "error", message });
      console.error(message);
      process.exitCode = 1;
    }
  } finally {
    socket.end();
  }
}

await terminal(process.argv[2]);
