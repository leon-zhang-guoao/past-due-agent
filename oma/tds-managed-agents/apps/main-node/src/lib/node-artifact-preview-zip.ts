import { inflateRawSync } from "node:zlib";
import { isBundlePath, MAX_BUNDLE_FILES } from "./node-artifact-bundles.js";

const endSignature = 0x06054b50;
const centralSignature = 0x02014b50;
const localSignature = 0x04034b50;
const descriptorSignature = 0x08074b50;
const maxEntries = MAX_BUNDLE_FILES * 2;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Unsupported or invalid preview ZIP");
}

/** Read a bounded single-disk ZIP, without ever extracting to the filesystem.
 * Validate both headers and actual expanded sizes before publishing any bytes. */
export function readPreviewZip(bytes: Buffer, maxBytes: number): Map<string, Buffer> {
  const u16 = (offset: number) => bytes.readUInt16LE(offset);
  const u32 = (offset: number) => bytes.readUInt32LE(offset);
  let end = bytes.length - 22;
  const minEnd = Math.max(0, end - 65535);
  while (end >= minEnd && (u32(end) !== endSignature || end + 22 + u16(end + 20) !== bytes.length)) end--;
  check(end >= minEnd && u16(end + 4) === 0 && u16(end + 6) === 0);
  const count = u16(end + 10);
  const centralStart = u32(end + 16);
  check(count > 0 && count <= maxEntries && count === u16(end + 8) && centralStart + u32(end + 12) === end);

  const entries = [];
  const paths = new Map<string, boolean>();
  let total = 0;
  let fileCount = 0;
  let central = centralStart;
  for (let i = 0; i < count; i++) {
    check(central + 46 <= end && u32(central) === centralSignature && u16(central + 34) === 0);
    const flags = u16(central + 8);
    const method = u16(central + 10);
    const checksum = u32(central + 16);
    const packed = u32(central + 20);
    const size = u32(central + 24);
    const nameLength = u16(central + 28);
    const attributes = u32(central + 38);
    const mode = (attributes >>> 16) & 0o170000;
    const local = u32(central + 42);
    const next = central + 46 + nameLength + u16(central + 30) + u16(central + 32);
    check(next <= end && (flags & ~0x80e) === 0 && (method === 0 || method === 8));
    const name = bytes.subarray(central + 46, central + 46 + nameLength);
    check((flags & 0x800) || name.every((byte) => byte < 128));
    const decoded = utf8.decode(name);
    const directory = decoded.endsWith("/");
    const path = directory ? decoded.slice(0, -1) : decoded;
    const key = path.toLowerCase();
    check(isBundlePath(path) && !paths.has(key) && !(attributes & 0x400));
    check(mode === 0 || mode === (directory ? 0o040000 : 0o100000));
    check(directory ? size === 0 : !(attributes & 0x10) && ++fileCount <= MAX_BUNDLE_FILES);
    check((total += size) <= maxBytes && (method !== 0 || packed === size));
    paths.set(key, directory);
    entries.push({ local, flags, method, checksum, packed, size, name, path, directory });
    central = next;
  }
  check(central === end && fileCount > 0);

  // Reject path collisions and overlapping, hidden, or inconsistent local records.
  for (const path of paths.keys()) {
    const segments = path.split("/");
    for (let i = 1; i < segments.length; i++) check(paths.get(segments.slice(0, i).join("/")) !== false);
  }
  let nextLocal = 0;
  const files = new Map<string, Buffer>();
  for (const entry of entries.sort((a, b) => a.local - b.local)) {
    const { local, flags, method, checksum, packed, size, name, path, directory } = entry;
    check(local === nextLocal && local + 30 <= centralStart && u32(local) === localSignature);
    check(u16(local + 6) === flags && u16(local + 8) === method && u16(local + 26) === name.length);
    const start = local + 30 + name.length + u16(local + 28);
    const finish = start + packed;
    check(finish <= centralStart && bytes.subarray(local + 30, local + 30 + name.length).equals(name));
    const matchesSizes = (offset: number) => u32(offset) === checksum && u32(offset + 4) === packed && u32(offset + 8) === size;
    nextLocal = finish;
    if (flags & 8) {
      check(matchesSizes(local + 14) || (u32(local + 14) === 0 && u32(local + 18) === 0 && u32(local + 22) === 0));
      if (finish + 16 <= centralStart && u32(finish) === descriptorSignature && matchesSizes(finish + 4)) nextLocal += 16;
      else {
        check(finish + 12 <= centralStart && matchesSizes(finish));
        nextLocal += 12;
      }
    } else check(matchesSizes(local + 14));

    const data = bytes.subarray(start, finish);
    const content = method === 0 ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: size + 1 });
    check(content.length === size && crc32(content) === checksum);
    if (!directory) files.set(path, content);
  }
  check(nextLocal === centralStart);
  return files;
}
