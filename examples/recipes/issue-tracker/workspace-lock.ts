import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function lockWorkspace(directory: string, itemId: string): () => void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const id = createHash("sha256").update(itemId).digest("hex");
  const db = new DatabaseSync(join(directory, `${id}.lock.db`));
  try {
    db.exec("BEGIN IMMEDIATE");
  } catch (error) {
    db.close();
    throw error;
  }
  return () => {
    try {
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  };
}
