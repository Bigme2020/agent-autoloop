import { execFileSync, spawn } from "node:child_process";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const [token, command, ...args] = process.argv.slice(2);
if (!/^[a-f0-9-]{36}$/.test(token)) throw new Error("Invalid alignment run marker");
const marker = `AGENT_AUTOLOOP_ALIGNMENT_RUN=${token}`;
const recovery = command === "--recover";
const restoring = command === "--resume";
if (restoring) {
  const directory = args[args.indexOf("--session-dir") + 1];
  const session = args[args.indexOf("--session-id") + 1];
  const matches = readdirSync(directory).filter((name) => name.endsWith(`_${session}.jsonl`));
  if (matches.length !== 1) throw new Error("原会话缺失或不唯一，请核对会话目录");
  const file = join(directory, matches[0]);
  const [first, ...entries] = readFileSync(file, "utf8").trim().split("\n");
  const header = JSON.parse(first);
  if (
    header.type !== "session" ||
    header.id !== session ||
    realpathSync(header.cwd) !== realpathSync(".") ||
    !entries.some((line) => JSON.parse(line).type === "message")
  )
    throw new Error("原会话目录或内容不匹配");
  args.splice(args.indexOf("--session-id"), 2, "--session", file);
}
const control = new Socket({ fd: 4, readable: true, writable: true });
const child = recovery
  ? undefined
  : spawn(
      "/bin/sh",
      [
        "-c",
        'IFS= read -r permit <&5 && [ "$permit" = start ] || exit 1; exec 5<&-; exec "$@"',
        "sh",
        ...(restoring ? args : [command, ...args]),
      ],
      {
        detached: true,
        stdio: ["inherit", "inherit", "inherit", 3, "pipe", "pipe"],
        env: { ...process.env, AGENT_AUTOLOOP_ALIGNMENT_RUN: token, AGENT_AUTOLOOP_NATIVE: "1" },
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
    if (signal === "SIGWINCH") child?.kill("SIGWINCH");
    else if (signal.startsWith("{") && output && "write" in output && !stop) output.write(`${signal}\n`);
    else if (signal === "SIGKILL" || (signal === "SIGTERM" && !stop)) stop = signal;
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
output?.on("error", () => {
  stop = "SIGKILL";
});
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
function processMarkers(pids: number[]): Map<number, boolean | undefined> {
  const markers = new Map<number, boolean | undefined>();
  if (!pids.length) return markers;
  if (process.platform === "linux") {
    for (const pid of pids) {
      try {
        markers.set(pid, readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(marker));
      } catch {
        // A missing environment is resolved against a fresh process snapshot.
      }
    }
  } else if (process.platform === "darwin") {
    try {
      // KERN_PROCARGS2 preserves argv and environment boundaries unlike ps e.
      const batch = execFileSync(
        "/usr/bin/perl",
        [
          "-T",
          "-e",
          `use strict;
my $marker = shift @ARGV;
sub marked {
  my ($pid) = @_;
  my $mib = pack('i*', 1, 49, $pid);
  my $size = pack('J', 0);
  return '?' if syscall(202, $mib, 3, 0, $size, 0, 0) != 0;
  my $data = "\\0" x unpack('J', $size);
  return '?' if syscall(202, $mib, 3, $data, $size, 0, 0) != 0;
  $data = substr($data, 0, unpack('J', $size));
  return '?' if length($data) < 5;
  my $argc = unpack('l<', $data);
  return '?' if $argc <= 0;
  pos($data) = 4;
  return '?' unless $data =~ /\\G[^\\0]*\\0+/gc;
  for (1 .. $argc) {
    return '?' unless $data =~ /\\G[^\\0]*\\0/gc;
  }
  while ($data =~ /\\G([^\\0]*)\\0/gc) {
    return '1' if $1 eq $marker;
  }
  return '0';
}
while (<STDIN>) {
  chomp;
  print marked($_);
}`,
          marker,
        ],
        { env: {}, input: `${pids.join("\n")}\n`, encoding: "ascii", stdio: ["pipe", "pipe", "ignore"] },
      );
      if (batch.length === pids.length && /^[01?]+$/.test(batch)) {
        for (const [index, pid] of pids.entries()) {
          if (batch[index] !== "?") markers.set(pid, batch[index] === "1");
        }
      }
    } catch {
      // An unreadable batch cannot establish exit.
    }
  }
  return markers;
}

const uid = process.getuid?.();
function scanProcesses() {
  let unresolved = false;
  let vanished = false;
  const candidates = execFileSync("/bin/ps", ["-ax", "-o", "uid=", "-o", "pid=", "-o", "pgid=", "-o", "stat="], {
    encoding: "utf8",
  })
    .split("\n")
    .flatMap((row) => {
      const [owner, pid, group, state] = row.trim().split(/\s+/);
      if (!state || state.startsWith("Z") || Number(owner) !== uid) return [];
      const candidate = Number(pid);
      if (candidate === process.pid) return [];
      return [{ pid: candidate, group: Number(group) }];
    });
  const markers = processMarkers(candidates.map(({ pid }) => pid));
  const owned = candidates.flatMap(({ pid, group }) => {
    const marked = markers.get(pid);
    if (marked) return [pid];
    if (marked === undefined) {
      // A short-lived process can disappear between ps and the environment lookup.
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ESRCH") {
          // Its descendants may have been created after the snapshot.
          vanished = true;
          return [];
        }
      }
    }
    if (marked === undefined || group === (child?.pid ?? Number(args[0]))) unresolved = true;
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
      if (signalled.has(pid) || processMarkers([pid]).get(pid) !== true) continue;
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
