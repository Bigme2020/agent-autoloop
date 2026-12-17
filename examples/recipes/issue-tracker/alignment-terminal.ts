import { spawn } from "node:child_process";
import {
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
  writeFileSync(`${path}.tmp`, JSON.stringify({ status, transcript }), { mode: 0o600, flag: "wx" });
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
  let oversized = false;
  child.on("error", () => {});
  child.on("close", (code) => {
    closed = true;
    status = code;
  });
  child.stdio[4]?.on("data", (chunk) => {
    if (!oversized) transcript += chunk.toString();
    if (transcript.length > 4 * 1024 * 1024) {
      oversized = true;
      transcript = "";
    }
  });
  let sent: string | undefined;
  const control = child.stdio[4];
  control?.on("error", () => {});
  while (!closed) {
    if (external && existsSync(`${external}.stop`)) {
      const stoppedAt = Number(readFileSync(`${external}.stop`, "utf8"));
      const signal = Date.now() - stoppedAt >= 10_000 ? "SIGKILL" : "SIGTERM";
      if (sent !== signal && control && "write" in control && control.writable) {
        sent = signal;
        control.write(`${signal}\n`);
      }
    }
    await delay(50);
  }
  const proof = JSON.parse(transcript);
  if (typeof proof.transcript !== "string" || proof.status !== status)
    throw new Error("Missing restricted supervisor exit confirmation");
  publish(sent && status !== 0 ? null : status, proof.transcript);
}
