/**
 * Runs only inside the strict sandbox, on one quarantined file. It prints one
 * line of JSON: a verdict with codes and counts, never a name or any content.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { crc32, inflateSync } from 'node:zlib';

interface Bounded {
  readZip(b: Uint8Array, o: object): { path: string; data: Buffer }[];
  gunzipBounded(b: Uint8Array, o: object): Buffer;
  decodeUtf8(b: Uint8Array): string;
  parseJson(t: string): unknown;
  isExecutable(b: Uint8Array): boolean;
}
interface Job {
  extension: string;
  sha256: string;
  limits: { archiveEntries: number; expandedBytes: number; depth: number; ratio: number; pixels: number };
}

class Refused extends Error {}
const refuse = (code: string): never => {
  throw new Refused(code);
};

const modulePath = '/project/bounded-input.mjs';
const bounded = (await import(modulePath)) as Bounded;
const job = JSON.parse(readFileSync('/project/job.json', 'utf8')) as Job;
const bytes = Buffer.concat(readdirSync('/project/input').sort().map((f) => readFileSync(`/project/input/${f}`)));
const used = { entries: 0, expandedBytes: 0, depth: 0 };

const starts = (b: Buffer, ...magic: number[]): boolean => magic.every((m, i) => b[i] === m);
const TEXT = ['txt', 'md', 'csv', 'tsv'];

/** Chunks with a small fixed size. Text, profiles and private chunks can carry anything, so they are refused. */
const CHUNKS: Readonly<Record<string, number>> = { IHDR: 13, PLTE: 768, IDAT: Infinity, IEND: 0, tRNS: 256, gAMA: 4, cHRM: 32, sRGB: 1, pHYs: 9, bKGD: 6, tIME: 7, sBIT: 4 };
const CHANNELS: Readonly<Record<number, readonly [number, readonly number[]]>> = { 0: [1, [1, 2, 4, 8, 16]], 2: [3, [8, 16]], 3: [1, [1, 2, 4, 8]], 4: [2, [8, 16]], 6: [4, [8, 16]] };

/** Bytes the pixel data must inflate to. */
function rawSize(head: Buffer): number {
  const [w, h, depth, colour, interlace] = [head.readUInt32BE(0), head.readUInt32BE(4), head[8]!, head[9]!, head[12]!];
  const [channels, depths] = CHANNELS[colour] ?? refuse('malformed') as never;
  if (!depths.includes(depth) || head[10] !== 0 || head[11] !== 0 || interlace > 1) refuse('malformed');
  const pass = (x: number, y: number): number => (x > 0 && y > 0 ? y * (1 + Math.ceil((x * channels * depth) / 8)) : 0);
  if (!interlace) return pass(w, h);
  return [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]].reduce((n, [x0, y0, dx, dy]) => n + pass(Math.ceil((w - x0!) / dx!), Math.ceil((h - y0!) / dy!)), 0);
}

function png(b: Buffer): void {
  const data: Buffer[] = [];
  let raw = 0;
  let end = false;
  let first = true;
  for (let i = 8; i < b.length; ) {
    if (end || i + 12 > b.length) refuse('trailing-data');
    const size = b.readUInt32BE(i);
    if (i + 12 + size > b.length) refuse('malformed');
    const type = b.toString('latin1', i + 4, i + 8);
    if (crc32(b.subarray(i + 4, i + 8 + size)) !== b.readUInt32BE(i + 8 + size)) refuse('malformed');
    if (first !== (type === 'IHDR')) refuse('malformed');
    if (!Object.hasOwn(CHUNKS, type)) refuse('unsupported-chunk');
    if (size > CHUNKS[type]!) refuse('malformed');
    if (first && (size !== 13 || b.readUInt32BE(i + 8) === 0 || b.readUInt32BE(i + 12) === 0)) refuse('malformed');
    if (first && b.readUInt32BE(i + 8) * b.readUInt32BE(i + 12) > job.limits.pixels) refuse('too-large');
    if (first) raw = rawSize(b.subarray(i + 8, i + 8 + size));
    if (type === 'IDAT') data.push(b.subarray(i + 8, i + 8 + size));
    first = false;
    end = type === 'IEND';
    i += 12 + size;
  }
  if (!end || !data.length) refuse('malformed');
  if (raw > job.limits.expandedBytes - used.expandedBytes) refuse('too-large');
  const packed = Buffer.concat(data);
  // One byte more than allowed is enough to see that there is more.
  const { buffer, engine } = inflateSync(packed, { maxOutputLength: raw + 1, info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
  if (buffer.length !== raw || engine.bytesWritten !== packed.length) refuse('malformed');
  used.expandedBytes += raw;
}

function inspect(b: Buffer, extension: string, depth: number): string {
  if (depth > job.limits.depth) refuse('nesting-limit');
  used.depth = Math.max(used.depth, depth);
  if (bounded.isExecutable(b)) refuse('executable');
  // Weights and pickles can run code when loaded, and no policy admits them here.
  if (b.toString('latin1', 0, 4) === 'GGUF' || (starts(b, 0x80) && b.length > 1 && b[1]! >= 2 && b[1]! <= 5) || starts(b, 0x89, 0x48, 0x44, 0x46)) refuse('model-artifact');
  if (b.length > 9 && b.readBigUInt64LE(0) < BigInt(b.length) && b[8] === 0x7b && b.readBigUInt64LE(0) > 1n && b.subarray(0, 8).includes(0)) refuse('model-artifact');

  const match = (...allowed: string[]): void => {
    if (!allowed.includes(extension)) refuse('misleading-extension');
  };
  if (starts(b, 0x50, 0x4b, 3, 4) || starts(b, 0x50, 0x4b, 5, 6)) {
    match('zip');
    const { archiveEntries, expandedBytes, ratio } = job.limits;
    if (used.entries >= archiveEntries) refuse('too-many-entries');
    if (used.expandedBytes >= expandedBytes) refuse('too-large');
    const left = expandedBytes - used.expandedBytes;
    // Nested archives share one budget.
    const files = bounded.readZip(b, { limits: { zipEntries: archiveEntries - used.entries, zipEntryBytes: left, zipTotalBytes: left, ratio } });
    // The reader drops folders, so the count comes from the archive's own end record, which it has just checked.
    used.entries += b.readUInt16LE(b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])) + 10);
    for (const f of files) used.expandedBytes += f.data.length;
    if (files.some((f) => /(?:^|\/)(?:data\.pkl|vbaproject\.bin)$/i.test(f.path))) refuse('active-content');
    for (const f of files) inspect(f.data, extensionOf(f.path), depth + 1);
    return 'zip';
  }
  if (starts(b, 0x1f, 0x8b)) {
    match('gz');
    if (used.entries >= job.limits.archiveEntries) refuse('too-many-entries');
    const left = job.limits.expandedBytes - used.expandedBytes;
    if (left < 1) refuse('too-large');
    const out = bounded.gunzipBounded(b, { limits: { gzipBytes: left, ratio: job.limits.ratio } });
    used.expandedBytes += out.length;
    used.entries += 1;
    // A bare .gz does not say what is inside, so only plain text and JSON are accepted.
    let json = false;
    try {
      bounded.parseJson(bounded.decodeUtf8(out));
      json = true;
    } catch {
      // Not JSON; checked as text below.
    }
    inspect(out, json ? 'json' : 'txt', depth + 1);
    return 'gzip';
  }
  if (starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    match('png');
    png(b);
    return 'png';
  }
  // PDF, OLE and other known binary signatures have no approved parser here.
  if (b.toString('latin1', 0, 1024).includes('%PDF-') || starts(b, 0xd0, 0xcf, 0x11, 0xe0)) refuse('unsupported-format');
  if (b.includes(0)) refuse(['zip', 'gz', 'png', 'json', ...TEXT].includes(extension) ? 'misleading-extension' : 'unsupported-format');
  const text = bounded.decodeUtf8(b);
  if (/<\s*(?:!doctype\s+html|html|script|svg|iframe|object|embed|foreignobject)\b|<\?(?:xml|php)|javascript\s*:/i.test(text)) refuse('active-content');
  if (extension === 'json') {
    bounded.parseJson(text);
    return 'json';
  }
  if (['zip', 'gz', 'png'].includes(extension)) refuse('misleading-extension');
  if (!TEXT.includes(extension)) refuse('unsupported-format');
  return 'text';
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

let verdict: object;
try {
  if (createHash('sha256').update(bytes).digest('hex') !== job.sha256) refuse('digest-mismatch');
  const format = inspect(bytes, job.extension, 0);
  verdict = { outcome: 'clean', code: 'ok', format, ...used };
} catch (error) {
  const code = error instanceof Refused ? error.message : (error as { code?: unknown } | null)?.code;
  verdict = { outcome: 'refused', code: typeof code === 'string' && /^[a-z0-9-]{1,40}$/.test(code) ? code : 'malformed', format: null, ...used };
}
process.stdout.write(`${JSON.stringify(verdict)}\n`);
