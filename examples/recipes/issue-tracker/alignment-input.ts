import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function stageAlignmentInput(source: string, account: string) {
  if (process.platform !== "darwin" || !/^[_a-z][a-z0-9_-]*$/.test(account)) {
    throw new Error("Invalid restricted alignment account");
  }
  const directory = mkdtempSync("/private/tmp/autoloop-alignment-");
  const path = join(directory, "materials.json");
  const remove = () => rmSync(directory, { recursive: true, force: true });
  try {
    writeFileSync(path, readFileSync(source), { mode: 0o600, flag: "wx" });
    const acl = spawnSync("/bin/chmod", ["+a", `user:${account} allow read`, path]);
    if (acl.error || acl.status !== 0) throw new Error("Cannot grant restricted alignment input access");
    chmodSync(directory, 0o711);
    return { path, remove };
  } catch (error) {
    remove();
    throw error;
  }
}
