import { lockWorkspace } from "./workspace-lock.ts";

export function lockStopNotification(directory: string, itemId: string): (() => void) | null {
  try {
    return lockWorkspace(directory, `stop-notification:${itemId}`);
  } catch (error) {
    if (error instanceof Error && "errcode" in error && error.errcode === 5) return null;
    throw error;
  }
}
