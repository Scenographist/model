// Bounded reader for a zip held in memory. Nothing is written to disk, nothing is
// executed, and only the members a manifest names are ever inflated.
import { crc32, inflateRawSync } from "node:zlib";
import { requireThat } from "./ports.ts";

export const ARCHIVE_LIMITS = { bytes: 64 * 1024 ** 2, entries: 256, memberBytes: 4 * 1024 ** 2, totalBytes: 64 * 1024 ** 2, ratio: 100 } as const;

export interface ArchiveMember { path: string; bytes: number; crc32: number; read(): Buffer }

const SAFE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9 ._-]{0,199}$/;
/** Relative, ASCII, no traversal, no drive, no hidden or trailing-dot segment. */
export const safeMemberPath = (path: string): boolean =>
  path.length > 0 && path.length <= 512 && path.split("/").every((part) => SAFE_SEGMENT.test(part) && !part.endsWith(".") && !part.endsWith(" "));

export function readArchive(buffer: Buffer): Map<string, ArchiveMember> {
  requireThat(buffer.length <= ARCHIVE_LIMITS.bytes, "archive-too-large");
  let end = -1;
  for (let p = buffer.length - 22; p >= Math.max(0, buffer.length - 22 - 0xffff); p--)
    if (buffer.readUInt32LE(p) === 0x06054b50 && p + 22 + buffer.readUInt16LE(p + 20) === buffer.length) { end = p; break; }
  requireThat(end >= 0, "archive-malformed");
  const count = buffer.readUInt16LE(end + 10), start = buffer.readUInt32LE(end + 16);
  requireThat(buffer.readUInt16LE(end + 4) === 0 && buffer.readUInt16LE(end + 8) === count &&
    start + buffer.readUInt32LE(end + 12) === end, "archive-malformed");
  requireThat(count <= ARCHIVE_LIMITS.entries, "archive-too-many-entries");

  const members = new Map<string, ArchiveMember>();
  const names = new Set<string>();
  const spans: [number, number][] = [];
  let p = start, total = 0;
  for (let n = 0; n < count; n++) {
    requireThat(p + 46 <= end && buffer.readUInt32LE(p) === 0x02014b50, "archive-malformed");
    const flags = buffer.readUInt16LE(p + 8), method = buffer.readUInt16LE(p + 10), crc = buffer.readUInt32LE(p + 16);
    const packed = buffer.readUInt32LE(p + 20), size = buffer.readUInt32LE(p + 24);
    const nameLength = buffer.readUInt16LE(p + 28);
    const next = p + 46 + nameLength + buffer.readUInt16LE(p + 30) + buffer.readUInt16LE(p + 32);
    requireThat(next <= end, "archive-malformed");
    const mode = buffer.readUInt16LE(p + 4) >> 8 === 3 ? buffer.readUInt32LE(p + 38) >>> 16 : 0;
    const local = buffer.readUInt32LE(p + 42);
    const raw = buffer.subarray(p + 46, p + 46 + nameLength).toString("latin1");
    const directory = raw.endsWith("/");
    const path = directory ? raw.slice(0, -1) : raw;
    requireThat(safeMemberPath(path), "archive-unsafe-path");
    requireThat((flags & 0x41) === 0, "archive-encrypted");
    requireThat(method === 0 || method === 8, "archive-method");
    const type = mode & 0o170000;
    requireThat(type === 0 || type === (directory ? 0o040000 : 0o100000), "archive-special-file");
    requireThat(!names.has(path.toLowerCase()), "archive-duplicate-member");
    names.add(path.toLowerCase());
    total += size;
    requireThat(size <= ARCHIVE_LIMITS.memberBytes && total <= ARCHIVE_LIMITS.totalBytes, "archive-expansion");
    requireThat(size === 0 || (packed > 0 && size / packed <= ARCHIVE_LIMITS.ratio), "archive-expansion");

    requireThat(local + 30 <= start && buffer.readUInt32LE(local) === 0x04034b50, "archive-malformed");
    const localName = buffer.readUInt16LE(local + 26), data = local + 30 + localName + buffer.readUInt16LE(local + 28);
    // The local header must name the same member, or two readers would see two archives.
    requireThat(buffer.subarray(local + 30, local + 30 + localName).toString("latin1") === raw &&
      buffer.readUInt16LE(local + 8) === method && data + packed <= start, "archive-malformed");
    spans.push([local, data + packed]);
    if (!directory) members.set(path, {
      path, bytes: size, crc32: crc,
      read() {
        const stored = buffer.subarray(data, data + packed);
        let out: Buffer;
        try {
          out = method === 0 ? Buffer.from(stored) : inflateRawSync(stored, { maxOutputLength: Math.max(1, size) });
        } catch {
          out = Buffer.alloc(0);
        }
        requireThat(out.length === size && crc32(out) === crc, "archive-corrupt-member");
        return out;
      },
    });
    p = next;
  }
  requireThat(p === end, "archive-malformed");
  spans.sort((a, b) => a[0] - b[0]);
  requireThat(spans.every((span, i) => i === 0 || span[0] >= (spans[i - 1] as [number, number])[1]), "archive-overlap");
  return members;
}
