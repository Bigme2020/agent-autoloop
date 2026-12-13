import { existsSync } from "node:fs";
import { stopFencePath, withStopFence } from "./stop-fence.ts";

export function installCommitUnderStopFence(input: {
  stateDirectory: string;
  itemId: string;
  markerPath?: string;
  head: string;
  commit: string;
  journalUnchanged: () => boolean;
  currentRef: () => string;
  advanceRef: (expected: string, next: string) => void;
  validateRecoveryIndex: () => void;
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
      if (!input.journalUnchanged() || (current !== input.head && current !== input.commit))
        throw new Error("Invalid commit installation state");
      if (current === input.head) input.advanceRef(input.head, input.commit);
      if (input.currentRef() !== input.commit) throw new Error("Task ref changed");
      if (current === input.commit) {
        input.validateRecoveryIndex();
        throw new Error("Unsafe commit index repair");
      }
      input.installIndex(false);
      return false;
    },
    repairAfterStop,
  );
}
