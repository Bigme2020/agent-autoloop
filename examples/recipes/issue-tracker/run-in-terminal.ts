import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { alignmentSurfaceDisappeared } from "./alignment-surface.ts";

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
}): Promise<string | null> {
  const external = process.env.AGENT_AUTOLOOP_EXTERNAL;
  if (!existsSync(path)) {
    if (external) writeFileSync(external, "claim-v1", { mode: 0o600, flag: "wx" });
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
        external,
      }),
      { flag: "wx", mode: 0o600 },
    );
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
        // cmux closes the surface when its command exits. Keep the terminal after the round ends.
        `${runner}; exec /bin/sh -i`,
      ],
      { timeout: 15000 },
    );
    if (terminal.status !== 0) throw new Error("Cannot launch terminal session");
  }
  const deadline = Date.now() + 600_000;
  while (!existsSync(`${path}.result`)) {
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
