import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const [token, command, ...args] = process.argv.slice(2);
if (!/^[a-f0-9-]{36}$/.test(token)) throw new Error("Invalid alignment run marker");
const marker = `AGENT_AUTOLOOP_ALIGNMENT_RUN=${token}`;
const recovery = command === "--recover";
const control = new Socket({ fd: 4, readable: true, writable: true });
const child = recovery
  ? undefined
  : spawn(
      "/bin/sh",
      [
        "-c",
        'IFS= read -r permit <&5 && [ "$permit" = start ] || exit 1; exec 5<&-; exec "$@"',
        "sh",
        command,
        ...args,
      ],
      {
        detached: true,
        stdio: ["inherit", "inherit", "inherit", 3, "pipe", "pipe"],
        env: { ...process.env, AGENT_AUTOLOOP_ALIGNMENT_RUN: token },
      },
    );
const gate = child?.stdio.at(5);
if (gate && "end" in gate) {
  gate.on("error", () => {});
  control.once("end", () => gate.end());
  control.once("error", () => gate.end());
  control.write(`${JSON.stringify({ ready: process.pid, group: child?.pid })}\n`);
}
let stop: "SIGTERM" | "SIGKILL" | undefined = recovery ? "SIGKILL" : undefined;
let pending = "";
let awaitingStart = !recovery;
control.setEncoding("utf8");
control.on("data", (data: string) => {
  pending += data;
  for (;;) {
    const newline = pending.indexOf("\n");
    if (newline < 0) break;
    const signal = pending.slice(0, newline);
    pending = pending.slice(newline + 1);
    if (awaitingStart) {
      awaitingStart = false;
      if (gate && "end" in gate) gate.end(signal === "start" ? "start\n" : "");
      continue;
    }
    if (signal === "SIGKILL" || (signal === "SIGTERM" && !stop)) stop = signal;
  }
});
control.on("error", () => {
  stop = "SIGKILL";
});
control.on("end", () => {
  stop = "SIGKILL";
});
let pendingOutput = "";
const output = child?.stdio[4];
if (output && "setEncoding" in output) output.setEncoding("utf8");
output?.on("data", (chunk: string) => {
  pendingOutput += chunk;
  if (pendingOutput.length > 4 * 1024 * 1024) {
    pendingOutput = "";
    stop = "SIGKILL";
    return;
  }
  for (let newline = pendingOutput.indexOf("\n"); newline >= 0; newline = pendingOutput.indexOf("\n")) {
    control.write(`${JSON.stringify({ frame: pendingOutput.slice(0, newline) })}\n`);
    pendingOutput = pendingOutput.slice(newline + 1);
  }
});
let closed = recovery;
let status = 1;
child?.on("error", () => {});
child?.on("close", (code) => {
  closed = true;
  status = code ?? 1;
});
function processEnvironment(pid: number): string[] | undefined {
  try {
    if (process.platform === "linux") return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    if (process.platform !== "darwin") return undefined;
    // Darwin's KERN_PROCARGS2 gives argc and NUL-delimited strings. ps e flattens argv and env together.
    const raw = execFileSync(
      "/usr/bin/perl",
      [
        "-T",
        "-e",
        `use strict;
my $mib = pack('i*', 1, 49, $ARGV[0]);
my $size = pack('J', 0);
exit 1 if syscall(202, $mib, 3, 0, $size, 0, 0) != 0;
my $data = "\\0" x unpack('J', $size);
exit 1 if syscall(202, $mib, 3, $data, $size, 0, 0) != 0;
print substr($data, 0, unpack('J', $size));`,
        String(pid),
      ],
      { env: {}, stdio: ["ignore", "pipe", "ignore"] },
    );
    if (raw.length < 5) return undefined;
    const argc = raw.readInt32LE();
    const executableEnd = raw.indexOf(0, 4);
    if (argc <= 0 || executableEnd < 0) return undefined;
    let offset = executableEnd + 1;
    while (raw[offset] === 0) offset++;
    for (let i = 0; i < argc; i++) {
      const end = raw.indexOf(0, offset);
      if (end < 0) return undefined;
      offset = end + 1;
    }
    const end = raw.lastIndexOf(0);
    return end < offset ? [] : raw.subarray(offset, end).toString().split("\0");
  } catch {
    return undefined;
  }
}

const uid = process.getuid?.();
function scanProcesses() {
  let unresolved = false;
  let vanished = false;
  const owned = execFileSync("/bin/ps", ["-ax", "-o", "uid=", "-o", "pid=", "-o", "pgid=", "-o", "stat="], {
    encoding: "utf8",
  })
    .split("\n")
    .flatMap((row) => {
      const [owner, pid, group, state] = row.trim().split(/\s+/);
      if (!state || state.startsWith("Z") || Number(owner) !== uid) return [];
      const candidate = Number(pid);
      if (candidate === process.pid) return [];
      const environment = processEnvironment(candidate);
      if (environment?.includes(marker)) return [candidate];
      if (!environment) {
        // A short-lived process can disappear between ps and the environment lookup.
        try {
          process.kill(candidate, 0);
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ESRCH") {
            // Its descendants may have been created after the snapshot.
            vanished = true;
            return [];
          }
        }
      }
      if (!environment || Number(group) === (child?.pid ?? Number(args[0]))) unresolved = true;
      return [];
    });
  return { owned, unresolved, vanished };
}
const signalled = new Set<number>();
let lastStop = stop;
for (;;) {
  const { owned, unresolved, vanished } =
    closed || stop ? scanProcesses() : { owned: [], unresolved: false, vanished: false };
  if (closed && !owned.length && !unresolved && !vanished) break;
  if (stop) {
    if (stop !== lastStop) signalled.clear();
    lastStop = stop;
    for (const pid of owned) {
      if (signalled.has(pid) || !processEnvironment(pid)?.includes(marker)) continue;
      try {
        process.kill(pid, stop);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      }
      signalled.add(pid);
    }
  }
  await delay(50);
}
await new Promise<void>((resolve) => control.end(`${JSON.stringify({ status, group: child?.pid })}\n`, resolve));
control.destroy();
process.exitCode = status;
