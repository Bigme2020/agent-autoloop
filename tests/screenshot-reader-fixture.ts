import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function screenshotReaderFixture(): { reader: string; cleanup: () => void } {
  const dir = mkdtempSync(join(realpathSync(process.cwd()), ".screenshot-reader-test-"));
  const reader = join(dir, "reader");
  try {
    execFileSync("cc", [
      "-std=c11",
      "-Wall",
      "-Wextra",
      "-Werror",
      fileURLToPath(new URL("../examples/recipes/issue-tracker/screenshot-reader.c", import.meta.url)),
      "-o",
      reader,
    ]);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return { reader, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
