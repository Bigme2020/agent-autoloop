import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { lockWorkspace } from "./workspace-lock.ts";

export const stopFencePath = (stateDirectory: string, itemId: string) =>
  join(stateDirectory, `${createHash("sha256").update(itemId).digest("hex")}.stopped.json`);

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
