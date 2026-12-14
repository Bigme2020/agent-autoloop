import { existsSync } from "node:fs";
import { readStopFencePending, stopFencePath, withStopFence, withStopFenceAsync } from "./stop-fence.ts";
import { installIndex, installIndexAsync } from "./index-lock.ts";

export async function installUnattemptedCommitUnderStopFence(input: {
  stateDirectory: string;
  itemId: string;
  head: string;
  commit: string;
  freshIndex: { index: string; digest: string; prepared: Buffer };
  persistIndexAttempt: (token: string) => void;
  journalUnchanged: () => boolean;
  currentRef: () => string;
  beforeAdvance: (reflogDigest: string) => void;
  prepareRef: (
    markerPath: string,
  ) => Promise<{ reflogDigest: string; commit: () => Promise<void>; abort: () => Promise<void> }>;
  markInstalled: () => void;
}): Promise<boolean> {
  return withStopFenceAsync(input.stateDirectory, input.itemId, async (markerPath) => {
    if (!input.journalUnchanged() || input.currentRef() !== input.head)
      throw new Error("Invalid commit installation state");
    const installed = await installIndexAsync({
      ...input.freshIndex,
      persistAttempt: input.persistIndexAttempt,
      beforeReplace: async () => {
        const transaction = await input.prepareRef(markerPath);
        let committed = false;
        try {
          if (!input.journalUnchanged() || input.currentRef() !== input.head)
            throw new Error("Invalid commit installation state");
          input.beforeAdvance(transaction.reflogDigest);
          if (!input.journalUnchanged() || input.currentRef() !== input.head)
            throw new Error("Invalid commit installation state");
          await transaction.commit();
          committed = true;
          if (input.currentRef() !== input.commit) throw new Error("Task ref changed");
        } finally {
          if (!committed) await transaction.abort().catch(() => {});
        }
      },
    });
    if (!installed) throw new Error("Workspace index changed");
    input.markInstalled();
    return false;
  });
}

export function installCommitUnderStopFence(input: {
  stateDirectory: string;
  itemId: string;
  markerPath?: string;
  head: string;
  commit: string;
  mode: "install" | "installed-writeback";
  expectedRef: string;
  beforeAdvance?: () => void;
  journalUnchanged: () => boolean;
  currentRef: () => string;
  advanceRef: (expected: string, next: string) => void;
  validateRecoveryIndex: () => void;
  proveInstalled: () => boolean;
  markInstalled: () => void;
  freshIndex?: { index: string; digest: string; prepared: Buffer };
  persistIndexAttempt?: (token: string) => void;
}): boolean {
  const markerPath = input.markerPath ?? stopFencePath(input.stateDirectory, input.itemId);
  const repairAfterStop = existsSync(markerPath);
  return withStopFence(
    input.stateDirectory,
    input.itemId,
    () => {
      const current = input.currentRef();
      if (current !== input.expectedRef) throw new Error("Invalid commit installation state");
      if (existsSync(markerPath)) {
        if (!input.journalUnchanged() || current !== input.commit) throw new Error("Invalid stopped commit repair");
        input.validateRecoveryIndex();
        if (!input.freshIndex || readStopFencePending(markerPath))
          throw new Error("Unsafe stopped commit index repair");
        const repaired = installIndex({
          ...input.freshIndex,
          persistAttempt: input.persistIndexAttempt,
          beforeReplace: () => {
            if (
              !existsSync(markerPath) ||
              readStopFencePending(markerPath) ||
              !input.journalUnchanged() ||
              input.currentRef() !== input.commit
            )
              throw new Error("Invalid stopped commit repair");
            input.validateRecoveryIndex();
          },
        });
        if (!repaired) throw new Error("Workspace index changed");
        return true;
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
        if (!input.freshIndex) throw new Error("Unsafe commit index repair");
        const repaired = installIndex({
          ...input.freshIndex,
          persistAttempt: input.persistIndexAttempt,
          beforeReplace: () => {
            if (!input.journalUnchanged() || input.currentRef() !== input.commit)
              throw new Error("Invalid commit installation state");
            input.validateRecoveryIndex();
          },
        });
        if (!repaired) throw new Error("Workspace index changed");
        input.markInstalled();
        return false;
      }
      if (!input.freshIndex) throw new Error("Unsafe commit index installation");
      const installed = installIndex({
        ...input.freshIndex,
        persistAttempt: input.persistIndexAttempt,
        beforeReplace: () => {
          if (!input.journalUnchanged() || input.currentRef() !== input.expectedRef || input.expectedRef !== input.head)
            throw new Error("Invalid commit installation state");
          input.beforeAdvance?.();
          if (!input.journalUnchanged() || input.currentRef() !== input.head)
            throw new Error("Invalid commit installation state");
          input.advanceRef(input.head, input.commit);
          if (input.currentRef() !== input.commit) throw new Error("Task ref changed");
        },
      });
      if (!installed) throw new Error("Workspace index changed");
      input.markInstalled();
      return false;
    },
    repairAfterStop,
  );
}
