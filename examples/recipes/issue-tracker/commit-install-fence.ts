import { existsSync } from "node:fs";
import { stopFencePath, withStopFence } from "./stop-fence.ts";

export function installCommitUnderStopFence(input: {
  stateDirectory: string;
  itemId: string;
  markerPath?: string;
  head: string;
  commit: string;
  mode?: "install" | "installed-writeback";
  journalUnchanged: () => boolean;
  currentRef: () => string;
  advanceRef: (expected: string, next: string) => void;
  validateRecoveryIndex: () => void;
  proveInstalled: () => boolean;
  markInstalled: () => void;
  installIndex: (stopped: boolean) => void;
}): boolean {
  const markerPath = input.markerPath ?? stopFencePath(input.stateDirectory, input.itemId);
  const repairAfterStop = existsSync(markerPath);
  return withStopFence(
    input.stateDirectory,
    input.itemId,
    () => {
      const current = input.currentRef();
      if (existsSync(markerPath)) {
        if (!input.journalUnchanged() || current !== input.commit) throw new Error("Invalid stopped commit repair");
        input.validateRecoveryIndex();
        throw new Error("Unsafe stopped commit index repair");
      }
      if (!input.journalUnchanged()) throw new Error("Invalid commit installation state");
      if (input.mode === "installed-writeback") {
        if (current !== input.commit || !input.proveInstalled()) throw new Error("Invalid installed commit writeback");
        input.markInstalled();
        return false;
      }
      if (current !== input.head && current !== input.commit) throw new Error("Invalid commit installation state");
      if (current === input.commit) {
        if (input.proveInstalled()) {
          input.markInstalled();
          return false;
        }
        input.validateRecoveryIndex();
        throw new Error("Unsafe commit index repair");
      }
      if (current === input.head) input.advanceRef(input.head, input.commit);
      if (input.currentRef() !== input.commit) throw new Error("Task ref changed");
      input.installIndex(false);
      return false;
    },
    repairAfterStop,
  );
}
