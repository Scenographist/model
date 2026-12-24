/**
 * Acceleration structures are judged on two things: that they were built from
 * the geometry being queried, and that pruning loses nothing. A stale tree
 * returns plausible answers for a mesh that no longer exists, so staleness is
 * decided by digest before any query is compared.
 */
import { createHash } from 'node:crypto';
import { aabbOf, aabbOverlap, type Aabb } from './bounds.ts';
import { checkMesh, type Mesh } from './mesh.ts';

/** SHA-256 over vertex bits and indices. Negative zero equals zero; vertex order matters. */
export function meshDigest(m: Mesh): string {
  checkMesh(m);
  const h = createHash('sha256');
  const u = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); h.update(b); };
  u(m.vertices.length);
  for (const v of m.vertices) for (const x of v) { const b = Buffer.alloc(8); b.writeDoubleLE(x + 0); h.update(b); }
  u(m.triangles.length);
  for (const t of m.triangles) for (const i of t) u(i);
  return h.digest('hex');
}

export interface Accelerator {
  readonly name: string;
  /** Digest of the mesh the structure was built from, taken at build time. */
  readonly builtFrom: string | null;
  /** Faces that may meet the box. May include extras; must not miss any. */
  candidates(box: Aabb): readonly number[];
}
export type AcceleratorReport =
  | { status: 'pass'; queries: number; extras: number; brute: number }
  | { status: 'fail'; reason: 'STALE' | 'NO_DIGEST' | 'MISSED_FACE' | 'UNKNOWN_FACE'; detail: string };

/** Compare with brute force over every face box. */
export function verifyAccelerator(a: Accelerator, m: Mesh, queries: readonly Aabb[]): AcceleratorReport {
  if (a.builtFrom === null) return { status: 'fail', reason: 'NO_DIGEST', detail: `${a.name} does not say what it was built from` };
  if (a.builtFrom !== meshDigest(m)) return { status: 'fail', reason: 'STALE', detail: `${a.name} was built from another mesh` };
  const boxes = m.triangles.map((t) => aabbOf(t.map((i) => m.vertices[i]!)));
  let extras = 0, brute = 0;
  for (const [i, q] of queries.entries()) {
    const got = new Set(a.candidates(q));
    for (const f of got) if (!boxes[f]) return { status: 'fail', reason: 'UNKNOWN_FACE', detail: `query ${i} returned face ${f}` };
    const need = boxes.flatMap((b, f) => (aabbOverlap(b, q).relation === 'disjoint' ? [] : [f]));
    const missed = need.find((f) => !got.has(f));
    if (missed !== undefined) return { status: 'fail', reason: 'MISSED_FACE', detail: `query ${i} missed face ${missed}` };
    extras += got.size - need.length;
    brute += need.length;
  }
  return { status: 'pass', queries: queries.length, extras, brute };
}
