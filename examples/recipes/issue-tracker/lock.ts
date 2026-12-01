import { mkdirSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";

export function lockState(path: string): () => void {
  const lock = join(dirname(path), ".issue-tracker-lock");
  mkdirSync(lock, { mode: 0o700 });
  return () => rmdirSync(lock);
}
