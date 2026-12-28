/** Reads the one kind of PNG that the offline renderer writes: 8-bit RGB, not interlaced. */
import { inflateSync } from 'node:zlib';

export interface RgbPicture { width: number; height: number; pixels: Uint8Array }

/** Null for anything else, and for a file that is cut or damaged. */
export function readRgb(file: Uint8Array): RgbPicture | null {
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength), data: Buffer[] = [];
  if (b.length < 45 || b.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n' || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  const width = b.readUInt32BE(16), height = b.readUInt32BE(20), line = width * 3;
  if (!width || !height || line * height > 2 ** 30 || b.toString('hex', 24, 29) !== '0802000000') return null;
  let whole = false;
  for (let at = 8; at + 12 <= b.length && !whole; at += b.readUInt32BE(at) + 12) {
    const kind = b.toString('latin1', at + 4, at + 8), end = at + 8 + b.readUInt32BE(at);
    if (kind === 'IDAT') data.push(b.subarray(at + 8, end));
    whole = kind === 'IEND';
  }
  if (!whole) return null;
  let raw: Buffer;
  try { raw = inflateSync(Buffer.concat(data), { maxOutputLength: (line + 1) * height }); } catch { return null; }
  if (raw.length !== (line + 1) * height) return null;
  const out = new Uint8Array(line * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (line + 1)]!;
    if (filter > 4) return null;
    for (let x = 0; x < line; x++) {
      const left = x < 3 ? 0 : out[y * line + x - 3]!, up = y ? out[(y - 1) * line + x]! : 0, corner = y && x >= 3 ? out[(y - 1) * line + x - 3]! : 0;
      const p = left + up - corner, l = Math.abs(p - left), u = Math.abs(p - up), c = Math.abs(p - corner);
      const guess = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : l <= u && l <= c ? left : u <= c ? up : corner;
      out[y * line + x] = raw[y * (line + 1) + 1 + x]! + guess;
    }
  }
  return { width, height, pixels: out };
}
