import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
import {
  confirmOwnerCard,
  ownerAgreementText,
  ownerCardCurrent,
  ownerScreenshotText,
  waitForOwnerCard,
} from "./owner-confirmation.ts";
import { dirname } from "node:path";
import { readMessage } from "../../../worker/contract.ts";
import { stopFencePath } from "./stop-fence.ts";

let hungUp = false;
process.on("SIGHUP", () => {
  hungUp = true;
});
const path = process.argv[2];
const launch = JSON.parse(readFileSync(path, "utf8"));
const itemFence =
  typeof launch.identity?.itemId === "string" ? stopFencePath(dirname(path), launch.identity.itemId) : undefined;
const fenceContents = () => {
  try {
    return itemFence ? readFileSync(itemFence, "utf8") : undefined;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    return null;
  }
};
const initialFence = fenceContents();
const itemStopped = () => initialFence !== undefined || fenceContents() !== undefined;
const external = typeof launch.external === "string" ? launch.external : undefined;
const stagedResult = `${path}.verified`;
const temporary = `${path}.result.tmp`;
const publish = (status: number | null, transcript: string) => {
  writeFileSync(temporary, JSON.stringify({ status, transcript, hungUp }), { mode: 0o600, flag: "wx" });
  renameSync(temporary, stagedResult);
  publishVerified();
};
function publishVerified() {
  // Both observers see completion at the result rename, even if this process dies immediately afterward.
  if (external) {
    try {
      symlinkSync(`${path}.result`, `${external}.done`);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST") ||
        readlinkSync(`${external}.done`) !== `${path}.result`
      )
        throw error;
    }
  }
  renameSync(stagedResult, `${path}.result`);
}
const script = fileURLToPath(import.meta.url);
const supervisorScript = fileURLToPath(new URL("./alignment-supervisor.ts", import.meta.url));
function recover(token: string, group: number | undefined) {
  const recovery = spawnSync(
    launch.launcher,
    [
      launch.args[0],
      process.execPath,
      supervisorScript,
      token,
      "--recover",
      String(group ?? 0),
      ...launch.args.slice(1),
    ],
    {
      stdio: ["ignore", "ignore", "inherit", "ignore", "pipe"],
      env: { PATH: process.env.PATH, SHELL: "/bin/sh", PI_MCP_CONFIG_MODE: "exclusive" },
      encoding: "utf8",
      timeout: 15000,
    },
  );
  if (recovery.error || recovery.status !== 1 || recovery.output[4]?.trim() !== '{"status":1}')
    throw new Error(
      `Missing restricted supervisor recovery confirmation (${recovery.error?.message ?? recovery.status}, ${JSON.stringify(recovery.output[4])})`,
    );
}
const watcherClaim = process.argv[3];
if (watcherClaim && external) {
  const disconnected = once(process.stdin, "end");
  process.stdin.resume();
  process.stdout.write("ready\n");
  await disconnected;
  let owner: string;
  try {
    owner = readlinkSync(`${external}.claim`);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") process.exit(0);
    throw error;
  }
  if (owner !== watcherClaim || existsSync(`${path}.result`)) process.exit(0);
  if (!existsSync(stagedResult) && existsSync(temporary)) {
    const bytes = readFileSync(temporary, "utf8");
    let complete = false;
    try {
      const { status, transcript, hungUp } = JSON.parse(bytes) ?? {};
      complete =
        (status === null || Number.isSafeInteger(status)) &&
        typeof transcript === "string" &&
        typeof hungUp === "boolean" &&
        bytes === JSON.stringify({ status, transcript, hungUp });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (complete) renameSync(temporary, stagedResult);
    else unlinkSync(temporary);
  }
  if (existsSync(stagedResult)) {
    publishVerified();
    process.exit(0);
  }
  // The runner sends authorization only after both identity files exist.
  if (existsSync(`${path}.group`)) {
    const pid = Number(readFileSync(`${path}.supervisor`, "utf8"));
    const group = Number(readFileSync(`${path}.group`, "utf8"));
    const token = readFileSync(`${path}.owner`, "utf8");
    if (![pid, group].every((n) => Number.isSafeInteger(n) && n > 1) || !/^[a-f0-9-]{36}$/.test(token))
      throw new Error("Invalid alignment owner");
    for (;;) {
      const snapshot = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8", timeout: 1000 });
      if (
        !snapshot.error &&
        !snapshot.stderr &&
        (snapshot.status === 1 || (snapshot.status === 0 && snapshot.stdout.trim().startsWith("Z")))
      )
        break;
      await delay(1000);
    }
    for (;;) {
      try {
        recover(token, group);
        break;
      } catch (error) {
        process.stderr.write(`${error}\n`);
        await delay(5000);
      }
    }
  }
  appendFileSync(
    `${path}.history`,
    `${JSON.stringify({ ...launch.identity, kind: "failed", at: new Date().toISOString() })}\n`,
    { mode: 0o600 },
  );
  publish(null, "");
  process.exit(0);
}
if (external) {
  const claim = `started:${randomUUID()}`;
  const diagnostic = openSync(`${path}.watcher.log`, "a", 0o600);
  const watcher = spawn(process.execPath, [script, path, claim], {
    detached: true,
    stdio: ["pipe", "pipe", diagnostic],
  });
  closeSync(diagnostic);
  if (!watcher.stdin || !watcher.stdout) throw new Error("Missing alignment recovery watcher pipes");
  watcher.stdin.on("error", () => {});
  const [ready] = await once(watcher.stdout, "data");
  if (String(ready) !== "ready\n") throw new Error("Alignment recovery watcher is unavailable");
  watcher.stdout.destroy();
  if ("unref" in watcher.stdin && typeof watcher.stdin.unref === "function") watcher.stdin.unref();
  watcher.unref();
  try {
    symlinkSync(claim, `${external}.claim`);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    if (readlinkSync(`${external}.claim`) === "aborted") unlinkSync(launch.material);
    process.exit(0);
  }
}
closeSync(openSync(`${path}.started`, "wx", 0o600));
const stopPath = `${external ?? path}.stop`;
if (existsSync(stopPath)) {
  unlinkSync(launch.material);
  publish(null, "");
} else {
  const input = openSync(launch.material, "r");
  unlinkSync(launch.material);
  const token = randomUUID();
  writeFileSync(`${path}.owner`, token, { mode: 0o600, flag: "wx" });
  let supervisorPid: number | undefined;
  let group: number | undefined;
  const child = spawn(
    launch.launcher,
    [launch.args[0], process.execPath, supervisorScript, token, ...launch.args.slice(1)],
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
        if (
          Number.isSafeInteger(message.ready) &&
          message.ready > 1 &&
          supervisorPid === undefined &&
          Number.isSafeInteger(message.group) &&
          message.group > 1
        ) {
          supervisorPid = message.ready;
          group = message.group;
          writeFileSync(`${path}.supervisor`, String(supervisorPid), { mode: 0o600, flag: "wx" });
          writeFileSync(`${path}.group.tmp`, String(group), { mode: 0o600, flag: "wx" });
          renameSync(`${path}.group.tmp`, `${path}.group`);
          if (output && "write" in output) output.write("start\n");
        } else if (typeof message.status === "number") {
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
    if (group !== undefined && (invalid || hungUp || existsSync(stopPath))) {
      const stoppedAt = invalid || hungUp ? 0 : Number(readFileSync(stopPath, "utf8"));
      const signal = Date.now() - stoppedAt >= 10_000 ? "SIGKILL" : "SIGTERM";
      if (sent !== signal && control && "write" in control && control.writable) {
        sent = signal;
        control.write(`${signal}\n`);
      }
    }
    await delay(50);
  }
  if (proof === undefined || proof !== status) {
    if (supervisorPid !== undefined) {
      const snapshot = spawnSync("/bin/ps", ["-p", String(supervisorPid), "-o", "stat="], { encoding: "utf8" });
      if (
        snapshot.error ||
        snapshot.stderr ||
        !(snapshot.status === 1 || (snapshot.status === 0 && snapshot.stdout.trim().startsWith("Z")))
      ) {
        throw new Error("Cannot prove original alignment supervisor exited");
      }
      if (group === undefined) throw new Error("Missing original alignment process group");
    }
    recover(token, group);
    appendFileSync(
      `${path}.history`,
      `${JSON.stringify({ ...launch.identity, kind: "failed", at: new Date().toISOString() })}\n`,
      { mode: 0o600 },
    );
    publish(null, "");
    process.exit(0);
  }
  const outcome = invalid ? "failed" : sent ? "cancelled" : transcript && status === 0 ? "exited" : "failed";
  appendFileSync(
    `${path}.history`,
    `${JSON.stringify({ ...launch.identity, kind: outcome, at: new Date().toISOString() })}\n`,
    {
      mode: 0o600,
    },
  );
  publish(sent && status !== 0 ? null : status, invalid ? "" : transcript);
  const completion = transcript ? JSON.parse(transcript) : undefined;
  const receipt = typeof completion?.text === "string" ? readMessage(completion.text) : undefined;
  const screenshot =
    receipt?.outcome !== "failed" &&
    Array.isArray(receipt?.receipt?.ask) &&
    receipt.receipt.ask.some(
      (ask: unknown) => !!ask && typeof ask === "object" && "key" in ask && ask.key === "issue-screenshot",
    );
  if (
    outcome === "exited" &&
    !hungUp &&
    launch.ownerHandoff === true &&
    process.env.ISSUE_TRACKER_OWNER_CONFIRM_CONFIG &&
    (launch.identity?.stage === "alignment" || (launch.identity?.stage === "development" && screenshot))
  ) {
    const stopped = () => hungUp || existsSync(stopPath) || (launch.identity?.stage === "development" && itemStopped());
    const card = await waitForOwnerCard(path, stopped);
    if (card && launch.identity?.stage === "development") {
      try {
        await confirmOwnerCard(
          card,
          stopped,
          (text, screenshotReader) =>
            typeof launch.identity?.itemId === "string"
              ? ownerScreenshotText(dirname(path), launch.identity.itemId, card.about, text, screenshotReader)
              : undefined,
          "screenshot",
          { state: dirname(path), item: launch.identity.itemId },
        );
      } catch {
        process.stderr.write("终端确认不可用，请使用截图验收卡。\n");
      }
    } else if (card && launch.identity?.stage === "alignment") {
      process.stdout.write("等待确认：请查看需求确认卡。\n");
      try {
        await confirmOwnerCard(
          card,
          () =>
            hungUp ||
            existsSync(stopPath) ||
            typeof launch.identity?.itemId !== "string" ||
            !ownerCardCurrent(dirname(path), launch.identity.itemId, card.about),
          (text) =>
            typeof launch.identity?.itemId === "string"
              ? ownerAgreementText(dirname(path), launch.identity.itemId, card.about, text)
              : undefined,
        );
      } catch {
        process.stderr.write("终端确认不可用，请使用需求确认卡。\n");
      }
    }
  }
}
