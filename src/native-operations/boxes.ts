// Which boxes a box meets (#223), with a loop over the exact reference as the present path.
import { Refusal } from '../core/refusal.ts';
import { sectionsOf, sectionTensor } from '../native/program.ts';
import type { Operation } from '../native/route.ts';
import { aabbOverlap, type Aabb } from '../spatial/geometry/bounds.ts';
import { boxColumns, readFound } from '../spatial/geometry/native-boxes.ts';

export interface BoxAsk { readonly boxes: readonly Aabb[]; readonly asked: readonly Aabb[] }
/** For each box that was asked about, the boxes that it overlaps or touches, in their order. */
export type BoxHits = readonly (readonly { readonly item: number; readonly touching: boolean }[])[];
/** The loop compares every pair. */
const PAIRS = 1_000_000;
function legal({ boxes, asked }: BoxAsk): void {
  if (boxes.length * asked.length > PAIRS) throw new Refusal('WORK_BUDGET', 'too many pairs of boxes for the present path');
  for (const b of [...boxes, ...asked]) if (![...b.min, ...b.max].every(Number.isFinite) || b.min.some((v, i) => v > b.max[i]!)) throw new Refusal('MALFORMED_INPUT', 'a box has a least and a greatest corner');
}
export const boxesMeet: Operation<BoxAsk, BoxHits> = {
  capability: { name: 'boxes.ask', version: 1 },
  check: legal,
  present: (q) => { legal(q); return q.asked.map((a) => q.boxes.flatMap((b, item) => { const { relation } = aabbOverlap(b, a); return relation === 'disjoint' ? [] : [{ item, touching: relation === 'touch' }]; })); },
  tensors: ({ boxes, asked }) => boxColumns(boxes, asked.map((box) => ({ ask: 'overlap' as const, box }))).map(sectionTensor),
  read: (reply, q) => {
    const found = readFound(sectionsOf(reply.tensors));
    if (found.length !== q.asked.length || found.some((f) => f.some(({ item }, i) => !(item < q.boxes.length) || (i > 0 && item <= f[i - 1]!.item)))) throw new Error('an answer to another question');
    return found.map((f) => f.map(({ item, touching }) => ({ item, touching })));
  },
  same: (a, b) => JSON.stringify(a) === JSON.stringify(b),
};
