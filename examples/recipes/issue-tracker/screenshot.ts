import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { inflateSync } from "node:zlib";

export function readScreenshotSource(reader: unknown, root: string, source: string): Buffer {
  if (typeof reader !== "string" || !isAbsolute(reader) || realpathSync(reader) !== reader || !process.getuid)
    throw new Error("Invalid screenshot reader");
  const uid = process.getuid();
  let path = reader;
  let file = true;
  while (true) {
    const stat = lstatSync(path);
    if (
      (file ? !stat.isFile() || !(stat.mode & 0o111) || !!(stat.mode & 0o6000) : !stat.isDirectory()) ||
      (stat.uid !== uid && stat.uid !== 0) ||
      (stat.mode & 0o022) !== 0
    )
      throw new Error("Untrusted screenshot reader");
    const parent = dirname(path);
    if (parent === path) break;
    path = parent;
    file = false;
  }
  const result = spawnSync(reader, [root, source], {
    cwd: "/",
    env: {},
    timeout: 30_000,
    maxBuffer: 20 * 1024 * 1024 + 1,
  });
  if (result.error || result.status !== 0 || !result.stdout.length || result.stdout.length > 20 * 1024 * 1024)
    throw new Error("Screenshot reader failed");
  return result.stdout;
}

export function readScreenshot(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const max = 20 * 1024 * 1024;
    if (!stat.isFile() || stat.size === 0 || stat.size > max) throw new Error("Invalid screenshot file");
    const bytes = Buffer.allocUnsafe(max + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (!length || length > max) throw new Error("Invalid screenshot file");
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

export function readableScreenshot(image: Buffer): boolean {
  if (!image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return false;
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  let palette = false;
  let color = -1;
  let ended = false;
  const data: Buffer[] = [];
  while (offset + 12 <= image.length) {
    const size = image.readUInt32BE(offset);
    if (size > image.length - offset - 12) return false;
    const type = image.subarray(offset + 4, offset + 8);
    const body = image.subarray(offset + 8, offset + 8 + size);
    let crc = 0xffffffff;
    for (const byte of image.subarray(offset + 4, offset + 8 + size)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    if ((crc ^ 0xffffffff) >>> 0 !== image.readUInt32BE(offset + 8 + size)) return false;
    const name = type.toString("ascii");
    if (offset === 8 && name !== "IHDR") return false;
    if (name === "IHDR") {
      if (offset !== 8 || size !== 13) return false;
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      color = body[9];
      channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color] ?? 0;
      if (!width || !height || !channels || body[8] !== 8 || body[10] || body[11] || body[12]) return false;
    } else if (name === "PLTE") {
      if (!size || size > 768 || size % 3 !== 0 || data.length) return false;
      palette = true;
    } else if (name === "IDAT") {
      data.push(body);
    } else if (name === "IEND") {
      if (size || !data.length || (color === 3 && !palette)) return false;
      ended = true;
      offset += size + 12;
      break;
    } else if ((type[0] & 32) === 0) return false;
    offset += size + 12;
  }
  const row = width * channels + 1;
  const expected = row * height;
  if (!ended || offset !== image.length || !Number.isSafeInteger(expected) || expected > 128 * 1024 * 1024)
    return false;
  try {
    const decoded = inflateSync(Buffer.concat(data), { maxOutputLength: expected });
    if (decoded.length !== expected) return false;
    for (let y = 0; y < height; y++) if (decoded[y * row] > 4) return false;
    return true;
  } catch {
    return false;
  }
}
