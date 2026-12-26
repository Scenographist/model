/** The frames of `docs/native/interface.md`, for tests and measurements. #222 replaces them. */
import { createHash } from 'node:crypto';

const KINDS = { text: 1, f64: 2, f32: 3, u32: 4, u64: 5, bytes: 6 } as const;
export type Kind = keyof typeof KINDS;
export interface Section { readonly tag: number; readonly kind: Kind; readonly data: ArrayBufferView }
export interface Frame { readonly what: number; readonly id: number; readonly steps?: number; readonly sections: readonly Section[] }
const sum = (n: number, ...parts: Uint8Array[]) => { const h = createHash('sha256'); for (const p of parts) h.update(p); return h.digest().subarray(0, n); };
const view = (d: ArrayBufferView) => new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
export const text = (tag: number, s: string): Section => ({ tag, kind: 'text', data: new TextEncoder().encode(s) });

/** Typed arrays have the byte order of the machine, which is little-endian wherever Node runs today. */
export function frame(f: Frame): Uint8Array {
  const head = Buffer.alloc(40 + 24 * f.sections.length);
  head.write('SCENONAT', 'latin1');
  head.writeUInt32LE(1, 8); head.writeUInt32LE(f.what, 12); head.writeBigUInt64LE(BigInt(f.id), 16); head.writeBigUInt64LE(BigInt(f.steps ?? 0), 24); head.writeUInt32LE(f.sections.length, 32);
  head.set(sum(4, head.subarray(0, 36)), 36);
  f.sections.forEach((s, i) => { const at = 40 + 24 * i; head.writeUInt32LE(s.tag, at); head.writeUInt32LE(KINDS[s.kind], at + 4); head.writeBigUInt64LE(BigInt(s.data.byteLength), at + 8); head.set(sum(8, head.subarray(at, at + 16), view(s.data)), at + 16); });
  return Buffer.concat([head, ...f.sections.map((s) => view(s.data))]);
}
export interface Answer { readonly what: number; readonly id: number; readonly steps: number; readonly sections: ReadonlyMap<number, { readonly kind: Kind; readonly bytes: Buffer }> }
export function readFrames(b: Buffer): Answer[] {
  const out: Answer[] = [], names = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [v, k])) as Record<number, Kind>;
  for (let at = 0; at < b.length;) {
    const count = b.readUInt32LE(at + 32), sections = new Map<number, { kind: Kind; bytes: Buffer }>();
    if (b.toString('latin1', at, at + 8) !== 'SCENONAT' || !sum(4, b.subarray(at, at + 36)).equals(b.subarray(at + 36, at + 40))) throw new Error('damaged frame');
    let data = at + 40 + 24 * count;
    for (let i = 0; i < count; i++) {
      const row = b.subarray(at + 40 + 24 * i, at + 64 + 24 * i), n = Number(row.readBigUInt64LE(8)), bytes = b.subarray(data, data + n);
      if (!sum(8, row.subarray(0, 16), bytes).equals(row.subarray(16))) throw new Error('damaged section');
      sections.set(row.readUInt32LE(0), { kind: names[row.readUInt32LE(4)]!, bytes });
      data += n;
    }
    out.push({ what: b.readUInt32LE(at + 12), id: Number(b.readBigUInt64LE(at + 16)), steps: Number(b.readBigUInt64LE(at + 24)), sections });
    at = data;
  }
  return out;
}
