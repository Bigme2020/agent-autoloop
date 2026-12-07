import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { object } from "./agent.ts";
import { prepareProject, readPolicy } from "./project.ts";
import type { Turn } from "../../worker/agents.ts";

const exec = promisify(execFile);
const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;

export type Launch = {
  subject: string;
  hash: string;
  session: string;
  requireSession: boolean;
  resumeFile?: string;
  dir: string;
  context: string;
  prompt: string;
  cmux: string;
  pi: string;
  model?: string;
  effort?: string;
  policy?: string;
  access: Turn["access"];
  cwd?: string;
  sandbox?: boolean;
  artifacts: string;
  marker: string;
};

export function lock(dir: string, kind: "dispatch" | "execution") {
  const db = new DatabaseSync(join(dir, `${kind}.sqlite`));
  try {
    db.exec("BEGIN IMMEDIATE");
    return () => db.close();
  } catch (error) {
    db.close();
    throw new Error("飞书任务的 Pi 会话还在使用中", { cause: error });
  }
}

function rows(value: unknown) {
  if (!Array.isArray(value) || !value.every(object)) throw new Error("cmux 返回的列表无法核对");
  return value;
}

async function target(config: Launch, command: string, signal: AbortSignal) {
  async function call(...args: string[]): Promise<unknown> {
    return JSON.parse(
      (await exec(config.cmux, ["--json", "--id-format", "uuids", ...args], { timeout: 15_000, signal })).stdout,
    );
  }
  async function list(key: string, ...args: string[]) {
    const value = await call(...args);
    if (!object(value)) throw new Error("cmux 返回的数据无法核对");
    return rows(value[key]);
  }
  const windows = rows(await call("list-windows"));
  const marker = `agent-autoloop:${config.hash}`;
  const matches: { window: string; workspace: string }[] = [];
  for (const row of windows) {
    if (typeof row.id !== "string") throw new Error("找不到 cmux 窗口编号");
    for (const space of await list("workspaces", "list-workspaces", "--window", row.id)) {
      if (space.description === marker && typeof space.id === "string")
        matches.push({ window: row.id, workspace: space.id });
    }
  }
  if (matches.length > 1) throw new Error("有多个 cmux 工作区使用同一个飞书任务编号");
  if (matches.length === 1) {
    const { window, workspace } = matches[0];
    const binding = join(config.dir, "surface");
    const surface = existsSync(binding) ? readFileSync(binding, "utf8") : null;
    const placement = ["--window", window, "--workspace", workspace];
    if (surface) {
      for (const pane of await list("panes", "list-panes", ...placement)) {
        if (typeof pane.id !== "string") continue;
        const surfaces = await list("surfaces", "list-pane-surfaces", ...placement, "--pane", pane.id);
        if (surfaces.some((row) => row.id === surface)) {
          await call("respawn-pane", ...placement, "--surface", surface, "--command", command);
          return { workspace, surface };
        }
      }
    }
    const replacement = await call(
      "new-surface",
      ...placement,
      "--type",
      "terminal",
      "--focus",
      "false",
      "--command",
      command,
    );
    if (!object(replacement) || typeof replacement.surface_id !== "string") throw new Error("cmux 未返回飞书终端编号");
    return { workspace, surface: replacement.surface_id };
  }
  const window = (windows.find((row) => row.key === true) ?? windows[0])?.id;
  if (typeof window !== "string") throw new Error("请先打开 cmux 窗口");
  const created = await call(
    "workspace-group",
    "create",
    "--window",
    window,
    "--name",
    "自动",
    "--idempotency-key",
    "agent-autoloop-automatic",
  );
  if (!object(created) || !object(created.group) || typeof created.group.id !== "string")
    throw new Error("找不到 cmux 的「自动」分组");
  const result = await call(
    "new-workspace",
    "--name",
    `飞书 · ${config.subject}`,
    "--cwd",
    config.dir,
    "--window",
    window,
    "--group",
    created.group.id,
    "--description",
    marker,
    "--focus",
    "false",
    "--command",
    command,
  );
  if (!object(result) || typeof result.workspace_id !== "string") throw new Error("cmux 未返回飞书工作区编号");
  return { workspace: result.workspace_id, surface: undefined };
}

function writeAtomic(path: string, text: string) {
  writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

function originalSession(dir: string, session: string) {
  const folder = join(dir, "sessions");
  if (!existsSync(folder)) return;
  const files = readdirSync(folder, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith(`_${session}.jsonl`),
  );
  if (files.length !== 1) return;
  const path = join(folder, files[0].name);
  try {
    const data = readFileSync(path, "utf8");
    const newline = data.indexOf("\n");
    const header: unknown = JSON.parse(data.split("\n", 1)[0]);
    if (object(header) && header.type === "session" && header.id === session)
      return { path, header, entries: newline < 0 ? "" : data.slice(newline + 1) };
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(object(error) && error.code === "ENOENT")) throw error;
  }
}

async function launch(config: Omit<Launch, "artifacts" | "marker" | "resumeFile">) {
  const turn = process.env.AGENT_AUTOLOOP_TURN;
  if (!turn || !/^[1-9]\d*$/.test(turn)) throw new Error("缺少飞书轮次编号");
  const artifacts = join(dirname(config.context), `terminal-${turn}`);
  const marker = `autoloop-pi:${randomBytes(16).toString("hex")}`;
  mkdirSync(config.dir, { recursive: true, mode: 0o700 });
  const dir = realpathSync(config.dir);
  const release = lock(dir, "dispatch");
  const mailbox = mkdtempSync("/tmp/autoloop-pi-");
  const address = join(mailbox, "run.sock");
  const controller = new AbortController();
  const server = createServer();
  let socket: Socket | undefined;
  server.on("connection", (candidate) => {
    if (socket) candidate.destroy();
    else {
      socket = candidate;
      socket.on("error", () => socket?.destroy());
    }
  });
  let handshake: ReturnType<typeof setTimeout> | undefined;
  let sent = false;
  let stopping = false;
  const stop = () => {
    stopping = true;
    if (sent) socket?.end("cancel\n");
    else controller.abort();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    lock(dir, "execution")();
    const original = originalSession(dir, config.session);
    if (config.requireSession && !original) {
      const summary = "待你处理：找不到原来的 Pi 会话";
      console.log(
        JSON.stringify({
          type: "receipt",
          text: `${summary}\n请恢复任务目录内的原会话文件，再直接回复原飞书消息。当前回复资料已保留。`,
        }),
      );
      return;
    }
    let runConfig: Launch = { ...config, dir, artifacts, marker, resumeFile: original?.path };
    if (config.policy) {
      const policy = readPolicy(config.policy);
      if (config.access === "edit" && (policy.launcher !== "macos-sandbox-exec" || process.platform !== "darwin"))
        throw new Error("项目编辑需要配置 macOS 写入隔离");
      const context: unknown = JSON.parse(readFileSync(config.context, "utf8"));
      if (
        !object(context) ||
        !Array.isArray(context.answers) ||
        !context.answers.every(object) ||
        !Array.isArray(context.events) ||
        !context.events.every(object)
      )
        throw new Error("无法核对项目确认回答");
      const project = prepareProject({ config: policy, taskDir: dir, answers: context.answers });
      if (project.kind === "ask") {
        const file = join(dir, `${project.question.about}.json`);
        const events = context.events.filter((event) => event.type === "mention.received");
        if (events.length) {
          const previous: unknown = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
          if (!Array.isArray(previous) || !previous.every(object)) throw new Error("无法读取项目请求资料");
          const received = new Map([...previous, ...events].map((event) => [event.id, event]));
          writeAtomic(file, JSON.stringify([...received.values()]));
        }
        const text = `待你处理：请选择项目\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [project.question] })}\n\`\`\``;
        console.log(JSON.stringify({ type: "receipt", text }));
        return;
      }
      runConfig = { ...runConfig, cwd: project.cwd, sandbox: config.access === "edit" };
      if (context.answers.some((answer) => answer.about === project.about)) {
        const file = join(dir, `${project.about}.json`);
        if (existsSync(file))
          runConfig.prompt += `\nProject request context: ${file}\n这里是发出项目确认卡片时保留的事件资料。遇到飞书消息，用事件 id 查对应快照。`;
      }
    }
    const cwd = runConfig.cwd ?? dir;
    if (original && original.header.cwd !== cwd) {
      // Pi opens an explicit session using its header cwd, even when the caller starts in another directory.
      writeAtomic(original.path, `${JSON.stringify({ ...original.header, cwd })}\n${original.entries}`);
    }
    chmodSync(mailbox, 0o700);
    const connected = once(server, "connection", { signal: controller.signal });
    void connected.catch(() => {});
    server.listen(address);
    await once(server, "listening");
    const command = [
      process.execPath,
      "--disable-warning=ExperimentalWarning",
      join(import.meta.dirname, "terminal.ts"),
      address,
    ]
      .map(quote)
      .join(" ");
    const workspace = await target({ ...config, dir, artifacts, marker }, command, controller.signal);
    handshake = setTimeout(() => {
      controller.abort();
      socket?.destroy();
    }, 10_000);
    await connected;
    if (!socket || stopping) return;
    const lines = createInterface({ input: socket, terminal: false, crlfDelay: Infinity });
    let receivedResult = false;
    for await (const line of lines) {
      const data: unknown = JSON.parse(line);
      if (!object(data)) throw new Error("无法核对 cmux 终端的回执");
      if (!sent) {
        if (
          data.type !== "terminal" ||
          data.workspace !== workspace.workspace ||
          typeof data.surface !== "string" ||
          !data.surface ||
          (workspace.surface && data.surface !== workspace.surface)
        )
          throw new Error("cmux 终端与当前飞书任务不匹配");
        writeFileSync(join(dir, "surface"), data.surface, { mode: 0o600 });
        socket.write(JSON.stringify(runConfig) + "\n");
        sent = true;
      } else if (data.type === "ready" && !stopping) {
        clearTimeout(handshake);
        socket.write("go\n");
      } else if (data.type === "session" && data.session === config.session) {
        console.log(JSON.stringify(data));
      } else if (data.type === "receipt" && typeof data.text === "string") {
        console.log(JSON.stringify(data));
        receivedResult = true;
      } else if (data.type === "error" && typeof data.message === "string") {
        throw new Error(data.message);
      }
    }
    if (!stopping && !receivedResult) throw new Error("cmux 终端断开，Pi 没有留下回执");
  } finally {
    clearTimeout(handshake);
    socket?.destroy();
    server.close();
    rmSync(mailbox, { recursive: true, force: true });
    release();
  }
}

if (import.meta.main) {
  try {
    await launch(JSON.parse(process.argv[2]));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "飞书任务未能在 cmux 启动");
    process.exitCode = 1;
  }
}
