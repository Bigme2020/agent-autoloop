import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { inflateSync } from "node:zlib";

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
