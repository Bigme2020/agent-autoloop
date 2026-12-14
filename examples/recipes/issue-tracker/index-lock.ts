import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

// Call these only while holding the item's stop fence, including during recovery.
export function prepareOwnedIndex(index: string, prepared: Buffer, persistAttempt: (token: string) => void): string {
  const token = randomBytes(32).toString("hex");
  const path = ownedIndexPath(index, token);
  const fd = openSync(path, "wx", 0o666);
  try {
    writeFileSync(fd, prepared);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncIndexDirectory(index);
  persistAttempt(token);
  return token;
}

function ownedIndexPath(index: string, token: string): string {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid index attempt");
  return `${index}.autoloop-${token}`;
}

function syncIndexDirectory(index: string): void {
  const directory = openSync(dirname(index), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

export function linkOwnedIndex(index: string, token: string): void {
  linkSync(ownedIndexPath(index, token), `${index}.lock`);
  syncIndexDirectory(index);
}

export function cleanupOwnedIndex(index: string, token: string): void {
  const path = ownedIndexPath(index, token);
  let prepared;
  try {
    prepared = lstatSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  try {
    const lock = lstatSync(`${index}.lock`);
    if (prepared.isFile() && lock.isFile() && prepared.dev === lock.dev && prepared.ino === lock.ino)
      unlinkSync(`${index}.lock`);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  unlinkSync(path);
  syncIndexDirectory(index);
}

export async function installIndexAsync({
  index,
  digest,
  prepared,
  beforeReplace,
  persistAttempt,
}: {
  index: string;
  digest: string;
  prepared: Buffer;
  beforeReplace: () => Promise<void>;
  persistAttempt: (token: string) => void;
}): Promise<boolean> {
  const lock = `${index}.lock`;
  const token = prepareOwnedIndex(index, prepared, persistAttempt);
  try {
    linkOwnedIndex(index, token);
    if (createHash("sha256").update(readFileSync(index)).digest("hex") !== digest) return false;
    await beforeReplace();
    renameSync(lock, index);
    syncIndexDirectory(index);
    return true;
  } finally {
    cleanupOwnedIndex(index, token);
  }
}

export function installIndex({
  index,
  digest,
  prepared,
  beforeReplace = () => {},
  persistAttempt = () => {},
}: {
  index: string;
  digest: string;
  prepared: Buffer;
  beforeReplace?: () => void;
  persistAttempt?: (token: string) => void;
}): boolean {
  const lock = `${index}.lock`;
  const token = prepareOwnedIndex(index, prepared, persistAttempt);
  try {
    linkOwnedIndex(index, token);
    if (createHash("sha256").update(readFileSync(index)).digest("hex") !== digest) return false;
    beforeReplace();
    renameSync(lock, index);
    syncIndexDirectory(index);
    return true;
  } finally {
    cleanupOwnedIndex(index, token);
  }
}
