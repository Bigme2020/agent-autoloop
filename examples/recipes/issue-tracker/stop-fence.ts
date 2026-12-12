import { randomUUID, createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { lockWorkspace } from "./workspace-lock.ts";

export const stopFencePath = (stateDirectory: string, itemId: string) =>
  join(stateDirectory, `${createHash("sha256").update(itemId).digest("hex")}.stopped.json`);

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
        if (!legacy && (binding.run === undefined || marker.run === binding.run)) {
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
        ...(binding.run === undefined ? {} : { run: binding.run }),
      };
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
      const fd = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify(marker));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, target);
      const directory = openSync(dirname(target), "r");
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
      return target;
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
