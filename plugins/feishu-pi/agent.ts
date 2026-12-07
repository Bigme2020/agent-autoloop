import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tail, type Adapter, type Turn } from "../../worker/agents.ts";

export const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function taskIdentity(turn: Turn) {
  const context: unknown = JSON.parse(readFileSync(turn.contextFile, "utf8"));
  if (!object(context) || !Array.isArray(context.events)) throw new Error("找不到飞书任务资料");
  const events: unknown[] = context.events;
  if (events.some((event) => !object(event) || event.source !== "feishu-mentions"))
    throw new Error("飞书任务来源不匹配");
  const subjects = new Set(events.map((event) => (object(event) ? event.subject : undefined)));
  const subject: unknown = [...subjects][0];
  if (subjects.size !== 1 || typeof subject !== "string" || !/^om_[a-zA-Z0-9_-]{1,87}$/.test(subject))
    throw new Error("飞书任务需要一个有效的消息编号");
  const hash = createHash("sha256").update(`feishu-mentions:${subject}`).digest("hex");
  const session = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const requireSession =
    events.some((event) => object(event) && event.type === "mention.received") &&
    !events.some((event) => object(event) && event.id === subject);
  return { subject, hash, session, requireSession };
}

export default {
  command(turn) {
    const { hash, subject, session, requireSession } = taskIdentity(turn);
    const policy = turn.command?.[2];
    if (turn.access === "full" || (turn.access === "edit" && !policy))
      throw new Error("飞书任务只支持只读权限或有项目配置的编辑权限");
    const requiresPriorTurn = turn.resume === session || requireSession;
    const config = {
      subject,
      hash,
      session,
      requireSession: requiresPriorTurn,
      dir: join(turn.cwd, hash),
      context: turn.contextFile,
      prompt: turn.prompt,
      cmux: turn.command?.[0] ?? process.env.FEISHU_PI_CMUX ?? "cmux",
      pi: turn.command?.[1] ?? process.env.FEISHU_PI_COMMAND ?? "pi",
      policy,
      access: turn.access,
      repairing: turn.repairing,
      model: turn.model,
      effort: turn.effort,
    };
    return [process.execPath, join(import.meta.dirname, "launch.ts"), JSON.stringify(config)];
  },
  repairReceipt: true,
  recover(folder, turn) {
    function load(kind: "process" | "receipt"): Record<string, unknown> | undefined {
      try {
        const value: unknown = JSON.parse(readFileSync(join(folder, `terminal-${turn}.${kind}.json`), "utf8"));
        return object(value) ? value : undefined;
      } catch (error) {
        if (error instanceof SyntaxError || (object(error) && error.code === "ENOENT")) return undefined;
        throw error;
      }
    }
    const proc = load("process");
    const receipt = load("receipt");
    const producer =
      proc &&
      typeof proc.producerPid === "number" &&
      Number.isSafeInteger(proc.producerPid) &&
      proc.producerPid > 1 &&
      typeof proc.address === "string" &&
      /^\/tmp\/autoloop-pi-[\w-]+\/run\.sock$/.test(proc.address)
        ? { pid: proc.producerPid, marker: proc.address }
        : undefined;
    return {
      producer,
      process:
        object(proc) &&
        typeof proc.pid === "number" &&
        Number.isSafeInteger(proc.pid) &&
        proc.pid > 1 &&
        typeof proc.marker === "string" &&
        /^autoloop-pi:[a-f0-9]{32}$/.test(proc.marker)
          ? { pid: proc.pid, marker: proc.marker }
          : undefined,
      result:
        object(receipt) &&
        typeof receipt.session === "string" &&
        typeof receipt.text === "string" &&
        receipt.text.trim()
          ? { session: receipt.session, text: receipt.text, finished: true }
          : undefined,
    };
  },
  read(stdout, code, stderr) {
    let session: string | undefined;
    let text: string | undefined;
    for (const line of stdout.split("\n")) {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (!object(value)) continue;
      if (value.type === "session" && typeof value.session === "string") session = value.session;
      if (value.type === "receipt" && typeof value.text === "string") text = value.text;
    }
    if (code !== null && (code !== 0 || !text)) return { session, error: tail(stderr) || "Pi 没有留下完整回执" };
    return { session, text };
  },
} satisfies Adapter;
