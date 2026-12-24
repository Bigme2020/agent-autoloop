import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";

// Only the leaf accepts developer files. The receiver owns both directory entries.
export function evidenceInbox(root: unknown, item: string, project: string | undefined, agreement: string) {
  if (root === undefined) return;
  if (typeof root !== "string" || !isAbsolute(root) || realpathSync(root) !== root || !/^[\w-][\w.-]*$/.test(item))
    throw new Error("Invalid evidence configuration");
  const parent = statSync(root);
  if (parent.uid !== process.getuid?.() || parent.mode & 0o022) throw new Error("Unsafe evidence root");
  const key = createHash("sha256")
    .update(JSON.stringify([item, project, agreement]))
    .digest("hex");
  const path = join(root, key);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (realpathSync(path) !== path || statSync(path).uid !== parent.uid) throw new Error("Unsafe evidence directory");
  return path;
}

export function archiveEvidence(inbox: string, home: string, item: string, commit: string, approved?: Buffer) {
  const parent = join(home, "product-evidence", item);
  const target = join(parent, commit);
  if (existsSync(target)) return;
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(parent, ".collect-"));
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    if (approved) writeFileSync(join(temporary, "已确认截图.png"), approved, { mode: 0o600 });
    for (const entry of readdirSync(inbox, { withFileTypes: true })) {
      const name = entry.name;
      if (!entry.isFile() || /^[.]|[\x00-\x1f\\]/.test(name) || !/\.(png|jpe?g|webp|gif|webm|mp4|txt)$/i.test(name))
        continue;
      const fd = openSync(join(inbox, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || !stat.size) continue;
        const destination = join(temporary, name);
        if (existsSync(destination)) continue;
        const output = openSync(destination, "wx", 0o600);
        let duplicate = approved?.length === stat.size;
        try {
          let offset = 0;
          while (offset < stat.size) {
            const count = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - offset), null);
            if (!count) throw new Error("Product evidence changed");
            const chunk = buffer.subarray(0, count);
            if (approved && duplicate) duplicate = chunk.equals(approved.subarray(offset, offset + count));
            writeFileSync(output, chunk);
            offset += count;
          }
        } finally {
          closeSync(output);
        }
        if (duplicate) rmSync(destination);
      } finally {
        closeSync(fd);
      }
    }
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true, recursive: true });
  }
}
