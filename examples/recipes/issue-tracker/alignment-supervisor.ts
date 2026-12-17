import { execFileSync, spawn } from "node:child_process";
import { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const [command, ...args] = process.argv.slice(2);
const control = new Socket({ fd: 4, readable: true, writable: true });
const child = spawn(command, args, { detached: true, stdio: ["inherit", "inherit", "inherit", 3, "pipe"] });
const pid = child.pid;
let stop: "SIGTERM" | "SIGKILL" | undefined;
let pending = "";
control.setEncoding("utf8");
control.on("data", (data: string) => {
  pending += data;
  for (;;) {
    const newline = pending.indexOf("\n");
    if (newline < 0) break;
    const signal = pending.slice(0, newline);
    pending = pending.slice(newline + 1);
    if (signal === "SIGKILL" || (signal === "SIGTERM" && !stop)) stop = signal;
  }
});
control.on("error", () => {
  stop = "SIGKILL";
});
control.on("end", () => {
  stop = "SIGKILL";
});
let transcript = "";
const output = child.stdio[4];
if (output && "setEncoding" in output) output.setEncoding("utf8");
child.stdio[4]?.on("data", (chunk: string) => {
  if (transcript.length <= 4 * 1024 * 1024) transcript += chunk;
});
let closed = false;
let status = 1;
child.on("error", () => {});
child.on("close", (code) => {
  closed = true;
  status = code ?? 1;
});
const alive = () =>
  pid !== undefined &&
  execFileSync("/bin/ps", ["-ax", "-o", "pgid=", "-o", "stat="], { encoding: "utf8" })
    .split("\n")
    .some((row) => {
      const [group, state] = row.trim().split(/\s+/);
      return Number(group) === pid && !state.startsWith("Z");
    });
let sent: typeof stop;
while (!closed || alive()) {
  if (pid && stop && stop !== sent && alive()) {
    try {
      process.kill(-pid, stop);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
    }
    sent = stop;
  }
  await delay(50);
}
await new Promise<void>((resolve) => control.end(JSON.stringify({ status, transcript }), resolve));
control.destroy();
process.exitCode = status;
