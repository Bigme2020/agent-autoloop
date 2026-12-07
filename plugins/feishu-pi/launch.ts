import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { object } from "./agent.ts";
import { prepareProject, readPolicy } from "./project.ts";

const exec = promisify(execFile);
const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;

export type Launch = {
  subject: string;
  hash: string;
  session: string;
  dir: string;
  context: string;
  prompt: string;
  cmux: string;
  pi: string;
  policy?: string;
  access?: "read" | "edit";
  cwd?: string;
  sandbox?: boolean;
  model?: string;
  effort?: string;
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

async function launch(config: Launch) {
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
    if (sent) socket?.end();
    else controller.abort();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    lock(dir, "execution")();
    let runConfig: Launch = { ...config, dir };
    if (config.policy) {
      const policy = readPolicy(config.policy);
      if (config.access === "edit" && (policy.launcher !== "macos-sandbox-exec" || process.platform !== "darwin"))
        throw new Error("项目编辑需要配置 macOS 写入隔离");
      const context: unknown = JSON.parse(readFileSync(config.context, "utf8"));
      if (!object(context) || !Array.isArray(context.answers) || !context.answers.every(object))
        throw new Error("无法核对项目确认回答");
      const project = prepareProject({ config: policy, taskDir: dir, answers: context.answers });
      if (project.kind === "ask") {
        const text = `待你处理：请选择项目\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [project.question] })}\n\`\`\``;
        console.log(JSON.stringify({ type: "session", session: config.session }));
        console.log(JSON.stringify({ type: "receipt", text }));
        return;
      }
      runConfig = { ...runConfig, cwd: project.cwd, sandbox: config.access === "edit" };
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
    const workspace = await target({ ...config, dir }, command, controller.signal);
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
        clearTimeout(handshake);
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
