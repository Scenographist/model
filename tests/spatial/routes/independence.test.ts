// Random layouts. The planner proposes in floats; dense sampling, written here
// and sharing nothing with it, looks for a counterexample.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { P2 } from '../../../src/spatial/geometry/exact.ts';
import { wayClearance } from '../../../src/spatial/routes/clearance.ts';
import { rng, between } from '../geometry/support.ts';
import { FROM, TO, body, door, pair, rect, solid } from './support.ts';

const boxDistance = (p: P2, [a, , c]: readonly P2[]) => Math.hypot(Math.max(a![0] - p[0], 0, p[0] - c![0]), Math.max(a![1] - p[1], 0, p[1] - c![1]));
const R = 0.3, H = 0.05;
/** Flood fill on a fine lattice with a slightly smaller body. If it cannot get through, nothing can. */
function lattice(boxes: readonly (readonly P2[])[], radius: number): boolean {
  const n = 8 / H, m = 4 / H, open = (i: number, j: number) => {
    const p: P2 = [i * H, j * H];
    // Outer walls and the shared wall x = 4 with its door z 1.4 to 2.6.
    const wall = Math.min(p[0], 8 - p[0], p[1], 4 - p[1], boxDistance(p, rect(4, 0, 4, 1.4)), boxDistance(p, rect(4, 2.6, 4, 4)));
    return wall >= radius && boxes.every((b) => boxDistance(p, b) >= radius);
  };
  const seen = new Uint8Array((n + 1) * (m + 1)), stack: [number, number][] = [[Math.round(FROM[0] / H), Math.round(FROM[1] / H)]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    if (i < 0 || j < 0 || i > n || j > m || seen[i * (m + 1) + j] || !open(i, j)) continue;
    seen[i * (m + 1) + j] = 1;
    stack.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
  }
  return seen[Math.round(TO[0] / H) * (m + 1) + Math.round(TO[1] / H)] === 1;
}

test('120 random layouts: every yes has a clear path and every no has none', () => {
  const r = rng(24), count = { yes: 0, no: 0, unknown: 0, partial: 0 };
  for (let k = 0; k < 120; k++) {
    const boxes = Array.from({ length: 7 }, () => { const x = between(r, 1.8, 5.8), z = between(r, 0, 3.4); return rect(x, z, x + between(r, 0.1, 0.9), z + between(r, 0.1, 0.9)); });
    const scene = pair({ rooms: pair().rooms, portals: [door(1.2)], solids: boxes.map((b, i) => solid(`b${i}`, b)) });
    const w = wayClearance(scene, FROM, TO, body({ diameterM: 2 * R }));
    count[w.answer]++;
    if (w.answer === 'yes') {
      const p = w.path!;
      assert.deepEqual([p[0], p.at(-1)], [FROM, TO]);
      for (let i = 1; i < p.length; i++) for (let t = 0; t <= 200; t++) {
        const q: P2 = [0, 1].map((a) => p[i - 1]![a]! + (t / 200) * (p[i]![a]! - p[i - 1]![a]!)) as unknown as P2;
        for (const b of boxes) assert.ok(boxDistance(q, b) >= R - 1e-9, `layout ${k} touches`);
        assert.ok(Math.min(q[1], 4 - q[1], q[0], 8 - q[0]) >= R - 1e-9);
        if (Math.abs(q[0] - 4) < 1e-9) assert.ok(q[1] >= 1.7 - 1e-9 && q[1] <= 2.3 + 1e-9);
      }
    } else if (w.answer === 'no') assert.equal(lattice(boxes, R), false, `layout ${k}: a lattice path exists`);
    // The slack covers a lattice step, so a way the lattice finds with room to spare must be found.
    if (lattice(boxes, R + H)) assert.equal(w.answer, 'yes', `layout ${k}: missed a way with room to spare`);
  }
  assert.ok(count.yes > 20 && count.no > 20 && count.unknown < 12, JSON.stringify(count));
});
