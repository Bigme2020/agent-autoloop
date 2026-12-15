import { spawnSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { lockStopNotification } from "./stop-notification.ts";
import { lockWorkspace } from "./workspace-lock.ts";

export const stopFencePath = (stateDirectory: string, itemId: string) =>
  join(stateDirectory, `${createHash("sha256").update(itemId).digest("hex")}.stopped.json`);

export function stopFencePending(marker: Record<string, unknown>): boolean {
  return typeof marker.attempt === "string" && marker.attempt.length > 0 && marker.confirmed !== true;
}

export function readStopFencePending(
  path: string,
  read: (path: string) => string = (file) => readFileSync(file, "utf8"),
): boolean {
  try {
    return stopFencePending(JSON.parse(read(path)));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return true;
    throw error;
  }
}

export function writeStopFence(
  stateDirectory: string,
  binding: { id: string; title: string; run?: number; verified?: true },
): string {
  return withStopFence(
    stateDirectory,
    binding.id,
    (target) => {
      if (!existsSync(target) && binding.verified !== true) throw new Error("Unverified stop fence");
      if (existsSync(target)) {
        const existing: unknown = JSON.parse(readFileSync(target, "utf8"));
        if (!existing || typeof existing !== "object" || Array.isArray(existing)) throw new Error("Invalid stop fence");
        const marker = existing as Record<string, unknown>;
        const legacy = marker.id === undefined && marker.run === undefined;
        if (
          (legacy && binding.verified !== true) ||
          (marker.id === binding.id &&
            marker.run === undefined &&
            binding.run !== undefined &&
            binding.verified !== true) ||
          typeof marker.title !== "string" ||
          (legacy && marker.title !== binding.title) ||
          (!legacy && marker.id !== binding.id) ||
          (marker.run !== undefined &&
            (!Number.isSafeInteger(marker.run) || (binding.run !== undefined && marker.run !== binding.run)))
        )
          throw new Error("Conflicting stop fence");
        if (
          !legacy &&
          (binding.run === undefined || marker.run === binding.run) &&
          !(marker.attempt && binding.verified)
        ) {
          const directory = openSync(dirname(target), "r");
          try {
            fsyncSync(directory);
          } finally {
            closeSync(directory);
          }
          return target;
        }
      }
      const marker = {
        id: binding.id,
        title: binding.title,
        ...(binding.run === undefined ? existingRun(target) : { run: binding.run }),
        ...pendingConfirmation(target, binding.verified === true),
      };
      durableMarker(target, marker);
      return target;
    },
    true,
  );
}

function syncDirectory(target: string): void {
  const directory = openSync(dirname(target), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

export function durableMarker(target: string, marker: object | string): void {
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, typeof marker === "string" ? marker : JSON.stringify(marker));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, target);
  syncDirectory(target);
}

function pendingConfirmation(
  target: string,
  verified: boolean,
): { attempt?: string; confirmed?: true; condition?: unknown } {
  if (!verified || !existsSync(target)) return {};
  const marker = JSON.parse(readFileSync(target, "utf8"));
  return typeof marker.attempt === "string"
    ? { attempt: marker.attempt, confirmed: true, condition: marker.condition }
    : {};
}

function existingRun(target: string): { run?: number } {
  if (!existsSync(target)) return {};
  const marker = JSON.parse(readFileSync(target, "utf8"));
  return Number.isSafeInteger(marker.run) ? { run: marker.run } : {};
}

export function beginStopAttempt(
  stateDirectory: string,
  binding: { id: string; title: string; run: number; condition?: { issued: number; events: number[] } },
): { path: string; attempt: { contents: string; previous: string | null } | null } | null {
  return withStopFence(
    stateDirectory,
    binding.id,
    (path) => {
      const previous = existsSync(path) ? readFileSync(path, "utf8") : null;
      if (previous !== null) {
        const marker = JSON.parse(previous);
        if (marker.attempt) return null;
        if (
          (marker.id !== undefined && marker.id !== binding.id) ||
          (marker.run !== undefined && marker.run !== binding.run) ||
          typeof marker.title !== "string"
        )
          throw new Error("Conflicting stop fence");
        const receiptPath = `${path}.cancelled`;
        if (existsSync(receiptPath)) {
          const receipt = readFileSync(receiptPath, "utf8");
          if (
            marker.id !== binding.id ||
            marker.run !== binding.run ||
            (receipt !== `${binding.run}\n` && !new RegExp(`^${binding.run}\\n[0-9a-f-]{36}\\n$`).test(receipt))
          )
            throw new Error("Conflicting cancellation receipt");
          return { path, attempt: null };
        }
      } else if (existsSync(`${path}.cancelled`)) {
        throw new Error("Cancellation receipt has no stop fence");
      }
      const contents = JSON.stringify({
        ...(previous === null
          ? binding
          : { ...JSON.parse(previous), id: binding.id, run: binding.run, condition: binding.condition }),
        attempt: randomUUID(),
        ...(previous === null ? {} : { confirmed: true }),
      });
      durableMarker(path, JSON.parse(contents));
      return { path, attempt: { contents, previous } };
    },
    true,
  );
}

export function finishReceiptedStopAttempt(
  stateDirectory: string,
  id: string,
  contents: string,
  receipt: string,
): boolean {
  return withStopFence(
    stateDirectory,
    id,
    (path) => {
      if (
        !existsSync(path) ||
        readFileSync(path, "utf8") !== contents ||
        !existsSync(`${path}.cancelled`) ||
        readFileSync(`${path}.cancelled`, "utf8") !== receipt
      )
        return false;
      const marker = JSON.parse(contents);
      if (marker.id !== id || typeof marker.attempt !== "string" || receipt !== `${marker.run}\n${marker.attempt}\n`)
        return false;
      delete marker.attempt;
      delete marker.condition;
      durableMarker(path, marker);
      return true;
    },
    true,
  );
}

export function finishStopAttempt(
  stateDirectory: string,
  id: string,
  attempt: { contents: string; previous: string | null; independentlyConfirmed?: boolean },
  accepted: boolean,
): void {
  withStopFence(
    stateDirectory,
    id,
    (path) => {
      if (!existsSync(path)) return;
      const contents = readFileSync(path, "utf8");
      const marker = JSON.parse(contents);
      const original = JSON.parse(attempt.contents);
      if (marker.attempt !== original.attempt) return;
      if (!accepted && contents !== attempt.contents && marker.confirmed !== true) return;
      if (!accepted && contents === attempt.contents && attempt.previous !== null) {
        durableMarker(path, attempt.previous);
      } else if (accepted || marker.confirmed === true) {
        delete marker.attempt;
        delete marker.condition;
        if (
          !attempt.independentlyConfirmed &&
          !(marker.confirmed === true && contents !== attempt.contents) &&
          !(marker.confirmed === true && original.confirmed !== true) &&
          (attempt.previous === null || JSON.parse(attempt.previous).confirmed !== true)
        )
          delete marker.confirmed;
        durableMarker(path, marker);
      } else {
        unlinkSync(path);
        syncDirectory(path);
      }
    },
    true,
  );
}

// Called under the stop fence after the verified original session has exited successfully.
export function archiveRecoveredStop(stateDirectory: string, itemId: string, path: string, contents: string): void {
  const unlock = lockStopNotification(stateDirectory, itemId);
  if (!unlock) throw new Error("工作项停止通知仍在处理中，请稍后重试。");
  try {
    if (readFileSync(path, "utf8") !== contents) throw new Error("Stop fence changed during recovery");
    const archive = `${path}.recovered-${randomUUID()}`;
    durableMarker(archive, contents);
    for (const suffix of [".cancelled", ".notified", ".reported", ".resume"]) {
      if (existsSync(`${path}${suffix}`)) renameSync(`${path}${suffix}`, `${archive}${suffix}`);
    }
    unlinkSync(path);
    syncDirectory(path);
  } finally {
    unlock();
  }
}

export class StopFencePausedError extends Error {
  constructor() {
    super("Work item paused: a Git reference transaction may still be active");
    this.name = "StopFencePausedError";
  }
}

type RefDescriptor = { worktree: string; commonDirectory: string; ref: string };

function git(worktree: string, args: string[], input?: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return spawnSync("git", args, { cwd: worktree, env, input, encoding: "utf8", timeout: 2000, maxBuffer: 1024 * 1024 });
}

function validateRefDescriptor(value: unknown): RefDescriptor {
  if (
    !value ||
    typeof value !== "object" ||
    !("worktree" in value) ||
    !("commonDirectory" in value) ||
    !("ref" in value) ||
    typeof value.worktree !== "string" ||
    typeof value.commonDirectory !== "string" ||
    typeof value.ref !== "string" ||
    !/^refs\/[a-zA-Z0-9._/-]+$/.test(value.ref)
  )
    throw new Error("Invalid ref descriptor");
  const worktree = realpathSync(value.worktree);
  const commonDirectory = realpathSync(value.commonDirectory);
  const result = git(worktree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const top = git(worktree, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
  if (
    result.status !== 0 ||
    top.status !== 0 ||
    realpathSync(result.stdout.trim()) !== commonDirectory ||
    realpathSync(top.stdout.trim()) !== worktree ||
    git(worktree, ["check-ref-format", value.ref]).status !== 0
  )
    throw new Error("Invalid ref descriptor");
  return { worktree, commonDirectory, ref: value.ref };
}

// Call only while holding the item's stop fence and before starting the ref transaction.
export function registerStopFenceRef(markerPath: string, descriptor: RefDescriptor): void {
  const path = `${markerPath}.ref-transaction`;
  if (existsSync(path)) throw new StopFencePausedError();
  durableMarker(path, validateRefDescriptor(descriptor));
}

export function clearStopFenceRef(markerPath: string): void {
  const path = `${markerPath}.ref-transaction`;
  unlinkSync(path);
  syncDirectory(path);
}

function guardRefTransaction(markerPath: string): void {
  const path = `${markerPath}.ref-transaction`;
  if (!existsSync(path)) return;
  try {
    const descriptor = validateRefDescriptor(JSON.parse(readFileSync(path, "utf8")));
    const { worktree, ref } = descriptor;
    const symbolic = git(worktree, ["symbolic-ref", "-q", ref]);
    if (symbolic.status !== 1) throw new Error("Not a direct ref");
    const current = git(worktree, ["show-ref", "--verify", "--hash", ref]);
    const oid = current.stdout.trim();
    if (current.status !== 0 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) throw new Error("Invalid ref");
    const verify = git(
      worktree,
      ["update-ref", "--stdin", "--no-deref"],
      `start\nverify ${ref} ${oid}\nprepare\nabort\n`,
    );
    if (verify.status !== 0 || verify.stdout !== "start: ok\nprepare: ok\nabort: ok\n") throw new Error("Ref is busy");
    unlinkSync(path);
    syncDirectory(path);
  } catch {
    throw new StopFencePausedError();
  }
}

export async function withStopFenceAsync<T>(
  stateDirectory: string,
  itemId: string,
  operation: (markerPath: string) => Promise<T>,
  allowStopped = false,
): Promise<T> {
  const unlock = lockWorkspace(stateDirectory, `stop-fence:${itemId}`);
  try {
    const markerPath = stopFencePath(stateDirectory, itemId);
    guardRefTransaction(markerPath);
    if (!allowStopped && existsSync(markerPath)) throw new Error("Work item no longer eligible");
    return await operation(markerPath);
  } finally {
    unlock();
  }
}

export function withStopFence<T>(
  stateDirectory: string,
  itemId: string,
  operation: (markerPath: string) => T,
  allowStopped = false,
): T {
  const unlock = lockWorkspace(stateDirectory, `stop-fence:${itemId}`);
  try {
    const markerPath = stopFencePath(stateDirectory, itemId);
    guardRefTransaction(markerPath);
    if (!allowStopped && existsSync(markerPath)) throw new Error("Work item no longer eligible");
    return operation(markerPath);
  } finally {
    unlock();
  }
}
