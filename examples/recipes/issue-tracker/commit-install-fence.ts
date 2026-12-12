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
  installIndex: () => void;
}): void {
  const markerPath = input.markerPath ?? stopFencePath(input.stateDirectory, input.itemId);
  const repairAfterStop = existsSync(markerPath);
  withStopFence(
    input.stateDirectory,
    input.itemId,
    () => {
      const current = input.currentRef();
      if (existsSync(markerPath)) {
        if (!input.journalUnchanged() || current !== input.commit) throw new Error("Invalid stopped commit repair");
        input.installIndex();
        return;
      }
      if (!input.journalUnchanged() || (current !== input.head && current !== input.commit))
        throw new Error("Invalid commit installation state");
      if (current === input.head) input.advanceRef(input.head, input.commit);
      if (input.currentRef() !== input.commit) throw new Error("Task ref changed");
      input.installIndex();
    },
    repairAfterStop,
  );
}
