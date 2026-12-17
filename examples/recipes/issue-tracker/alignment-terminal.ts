import { spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

let hungUp = false;
process.on("SIGHUP", () => {
  hungUp = true;
});
const path = process.argv[2];
const launch = JSON.parse(readFileSync(path, "utf8"));
const external = typeof launch.external === "string" ? launch.external : undefined;
if (external) {
  try {
    symlinkSync("started", `${external}.claim`);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    if (readlinkSync(`${external}.claim`) === "aborted") unlinkSync(launch.material);
    process.exit(0);
  }
}
closeSync(openSync(`${path}.started`, "wx", 0o600));
const publish = (status: number | null, transcript: string) => {
  writeFileSync(`${path}.tmp`, JSON.stringify({ status, transcript, hungUp }), { mode: 0o600, flag: "wx" });
  renameSync(`${path}.tmp`, `${path}.result`);
  if (external) closeSync(openSync(`${external}.done`, "wx", 0o600));
};
if (external && existsSync(`${external}.stop`)) {
  unlinkSync(launch.material);
  publish(null, "");
} else {
  const input = openSync(launch.material, "r");
  unlinkSync(launch.material);
  const child = spawn(
    launch.launcher,
    [
      launch.args[0],
      process.execPath,
      fileURLToPath(new URL("./alignment-supervisor.ts", import.meta.url)),
      ...launch.args.slice(1),
    ],
    {
      cwd: launch.cwd,
      detached: true,
      stdio: ["inherit", "inherit", "inherit", input, "pipe"],
      env: { PATH: process.env.PATH, SHELL: "/bin/sh", PI_MCP_CONFIG_MODE: "exclusive" },
    },
  );
  closeSync(input);
  let closed = false;
  let status: number | null = null;
  let transcript = "";
  let proof: number | undefined;
  let pending = "";
  let count = 0;
  child.on("error", () => {});
  child.on("close", (code) => {
    closed = true;
    status = code;
  });
  const output = child.stdio[4];
  if (output && "setEncoding" in output) output.setEncoding("utf8");
  let invalid = false;
  output?.on("data", (chunk: string) => {
    try {
      pending += chunk;
      if (pending.length > 9 * 1024 * 1024) throw new Error("Alignment frame too large");
      for (let newline = pending.indexOf("\n"); newline >= 0; newline = pending.indexOf("\n")) {
        const message = JSON.parse(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        if (typeof message.status === "number") {
          proof = message.status;
        } else if (typeof message.frame === "string") {
          const frame = JSON.parse(message.frame);
          if (++count > 2048) throw new Error("Too many alignment frames");
          if (["started", "interrupted", "resumed", "paused", "completed"].includes(frame.kind)) {
            appendFileSync(
              `${path}.history`,
              `${JSON.stringify({ ...launch.identity, kind: frame.kind, at: new Date().toISOString() })}\n`,
              {
                mode: 0o600,
              },
            );
          }
          if ((frame.kind === "completed" && typeof frame.text === "string") || frame.kind === "paused")
            transcript = message.frame;
        }
      }
    } catch {
      invalid = true;
      pending = "";
    }
  });
  let sent: string | undefined;
  const control = child.stdio[4];
  control?.on("error", () => {});
  while (!closed) {
    if (invalid || hungUp || (external && existsSync(`${external}.stop`))) {
      const stoppedAt = invalid || hungUp ? 0 : Number(readFileSync(`${external}.stop`, "utf8"));
      const signal = Date.now() - stoppedAt >= 10_000 ? "SIGKILL" : "SIGTERM";
      if (sent !== signal && control && "write" in control && control.writable) {
        sent = signal;
        control.write(`${signal}\n`);
      }
    }
    await delay(50);
  }
  if (proof === undefined || proof !== status) throw new Error("Missing restricted supervisor exit confirmation");
  const outcome = invalid ? "failed" : sent ? "cancelled" : transcript && status === 0 ? "exited" : "failed";
  appendFileSync(
    `${path}.history`,
    `${JSON.stringify({ ...launch.identity, kind: outcome, at: new Date().toISOString() })}\n`,
    {
      mode: 0o600,
    },
  );
  publish(sent && status !== 0 ? null : status, invalid ? "" : transcript);
}
