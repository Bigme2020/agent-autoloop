import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { alignmentSurfaceDisappeared } from "./alignment-surface.ts";

export class TerminalInterruption extends Error {
  readonly reason: "interrupted" | "paused" | "disconnected" | "failed";
  constructor(reason: TerminalInterruption["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

export function terminalSlot(directory: string, session: string) {
  return join(directory, `native-${createHash("sha256").update(session).digest("hex")}`);
}

export async function runInTerminal({
  command,
  path,
  cwd,
  launcher,
  args,
  material,
  identity,
  entry,
  ownerHandoff,
  resume,
}: {
  command: string;
  path: string;
  cwd: string;
  launcher: string;
  args: string[];
  material: Buffer | string;
  identity: { itemId: string; stage: "alignment" | "development"; round: string; session: string };
  entry: { window: string; workspace: string; surface: string };
  ownerHandoff?: boolean;
  resume?: boolean;
}): Promise<string | null> {
  const external = process.env.AGENT_AUTOLOOP_EXTERNAL;
  if (!existsSync(path)) {
    const slot = terminalSlot(dirname(path), identity.session);
    const previous = existsSync(slot) ? readlinkSync(slot) : undefined;
    const reuse = previous && !existsSync(`${previous}.closed`);
    if (previous && existsSync(`${previous}.native`)) resume = true;
    if (reuse) {
      const original = JSON.parse(readFileSync(previous, "utf8"));
      if (
        !existsSync(`${previous}.native`) ||
        !existsSync(`${previous}.result`) ||
        original.cwd !== cwd ||
        original.launcher !== launcher ||
        original.identity.itemId !== identity.itemId ||
        original.identity.stage !== identity.stage ||
        original.identity.session !== identity.session ||
        original.surface.window !== entry.window ||
        original.surface.workspace !== entry.workspace ||
        original.surface.id !== entry.surface ||
        JSON.stringify(original.args.slice(0, -1)) !== JSON.stringify(args.slice(0, -1))
      )
        throw new Error("原终端仍在，执行状态或权限不一致，请核对原会话");
    }
    if (external && !existsSync(external)) writeFileSync(external, "claim-v1", { mode: 0o600, flag: "wx" });
    const staged = `${path}.materials`;
    writeFileSync(staged, material, { mode: 0o600 });
    writeFileSync(
      path,
      JSON.stringify({
        launcher,
        args,
        cwd,
        material: staged,
        surface: { window: entry.window, workspace: entry.workspace, id: entry.surface },
        identity,
        ...(ownerHandoff && { ownerHandoff }),
        ...(resume && { resume }),
        ...(reuse && { previous }),
        slot,
        external,
      }),
      { flag: "wx", mode: 0o600 },
    );
    if (reuse) {
      symlinkSync(path, `${previous}.next`);
    } else {
      if (previous) unlinkSync(slot);
      symlinkSync(path, slot);
      const runner = [process.execPath, fileURLToPath(new URL("./alignment-terminal.ts", import.meta.url)), path]
        .map((word) => `'${word.replaceAll("'", "'\\''")}'`)
        .join(" ");
      const terminal = spawnSync(
        command,
        [
          "respawn-pane",
          "--window",
          entry.window,
          "--workspace",
          entry.workspace,
          "--surface",
          entry.surface,
          "--command",
          `${runner}; result=$?; if [ -t 0 ]; then printf '\\n终端会话已结束，按回车关闭。\\n'; IFS= read -r ignored; fi; exit "$result"`,
        ],
        { timeout: 15000 },
      );
      if (terminal.status !== 0 && !existsSync(`${path}.started`)) {
        try {
          writeFileSync(`${path}.started`, "aborted", { mode: 0o600, flag: "wx" });
          writeFileSync(`${path}.closed`, "", { mode: 0o600 });
          rmSync(staged, { force: true });
          throw new Error("Cannot launch terminal session");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        }
      }
    }
  }
  const { previous } = JSON.parse(readFileSync(path, "utf8"));
  const deadline = Date.now() + 600_000;
  while (!existsSync(`${path}.result`)) {
    if (previous && existsSync(`${previous}.closed`) && !existsSync(`${path}.started`)) {
      rmSync(`${path}.materials`, { force: true });
      throw new TerminalInterruption("disconnected");
    }
    if (Date.now() >= deadline) {
      try {
        writeFileSync(`${external ?? path}.stop`, String(Date.now()), { mode: 0o600, flag: "wx" });
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
    }
    await delay(100);
  }
  const exit = JSON.parse(readFileSync(`${path}.result`, "utf8"));
  if (existsSync(`${path}.native`)) {
    if (exit.status !== 0) throw new TerminalInterruption(exit.hungUp ? "disconnected" : "failed");
    const frame = JSON.parse(exit.transcript);
    if (frame.kind === "paused" || frame.kind === "interrupted" || frame.kind === "failed")
      throw new TerminalInterruption(frame.kind);
  }
  if (exit.status !== 0 && JSON.parse(readFileSync(path, "utf8")).resume)
    throw new Error("原会话未能打开，请检查会话文件和工作目录。");
  if (exit.hungUp === true && !(exit.status === 0 && exit.transcript)) {
    const { surface } = JSON.parse(readFileSync(path, "utf8"));
    if (typeof surface?.window !== "string" || typeof surface.workspace !== "string" || typeof surface.id !== "string")
      throw new Error("Missing original terminal surface");
    if (alignmentSurfaceDisappeared(command, surface)) return null;
    throw new Error("Terminal disconnected");
  }
  if (exit.status !== 0 || typeof exit.transcript !== "string") throw new Error("Terminal session failed");
  const transcript = JSON.parse(exit.transcript);
  if (transcript.kind === "paused") return null;
  if (transcript.kind !== "completed" || typeof transcript.text !== "string")
    throw new Error("Invalid terminal completion");
  return transcript.text;
}
