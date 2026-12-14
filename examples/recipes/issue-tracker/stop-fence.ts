import { randomUUID, createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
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

function durableMarker(target: string, marker: object): void {
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(marker));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, target);
  syncDirectory(target);
}

function pendingConfirmation(target: string, verified: boolean): { attempt?: string; confirmed?: true } {
  if (!verified || !existsSync(target)) return {};
  const marker = JSON.parse(readFileSync(target, "utf8"));
  return typeof marker.attempt === "string" ? { attempt: marker.attempt, confirmed: true } : {};
}

function existingRun(target: string): { run?: number } {
  if (!existsSync(target)) return {};
  const marker = JSON.parse(readFileSync(target, "utf8"));
  return Number.isSafeInteger(marker.run) ? { run: marker.run } : {};
}

export function beginStopAttempt(
  stateDirectory: string,
  binding: { id: string; title: string; run: number },
): { path: string; attempt: { contents: string; previous: string | null } } | null {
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
      }
      const contents = JSON.stringify({
        ...(previous === null ? binding : JSON.parse(previous)),
        attempt: randomUUID(),
        ...(previous === null ? {} : { confirmed: true }),
      });
      durableMarker(path, JSON.parse(contents));
      return { path, attempt: { contents, previous } };
    },
    true,
  );
}

export function bindStopAttempt(
  stateDirectory: string,
  binding: { id: string; run: number },
  attempt: { contents: string; previous: string | null; independentlyConfirmed?: boolean },
): void {
  withStopFence(
    stateDirectory,
    binding.id,
    (path) => {
      const contents = readFileSync(path, "utf8");
      const marker = JSON.parse(contents);
      if (marker.attempt !== JSON.parse(attempt.contents).attempt) throw new Error("Stop attempt ownership lost");
      if (
        (marker.id !== undefined && marker.id !== binding.id) ||
        (marker.run !== undefined && marker.run !== binding.run)
      )
        throw new Error("Conflicting stop fence");
      attempt.independentlyConfirmed = marker.confirmed === true && contents !== attempt.contents;
      durableMarker(path, { ...marker, id: binding.id, run: binding.run });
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
        durableMarker(path, JSON.parse(attempt.previous));
      } else if (accepted || marker.confirmed === true) {
        delete marker.attempt;
        if (
          !attempt.independentlyConfirmed &&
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

export function withStopFence<T>(
  stateDirectory: string,
  itemId: string,
  operation: (markerPath: string) => T,
  allowStopped = false,
): T {
  const unlock = lockWorkspace(stateDirectory, `stop-fence:${itemId}`);
  try {
    const markerPath = stopFencePath(stateDirectory, itemId);
    if (!allowStopped && existsSync(markerPath)) throw new Error("Work item no longer eligible");
    return operation(markerPath);
  } finally {
    unlock();
  }
}
