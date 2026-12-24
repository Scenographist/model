/** Runs the search against the grid baseline over many seeds: node bin/run.mjs src/spatial/alternatives/measure.ts */
import type { P2 } from '../geometry/exact.ts';
import { SCENE_SCHEMA, type RouteScene } from '../routes/contract.ts';
import { findAlternatives, type Problem } from './index.ts';

const rect = (x0: number, z0: number, x1: number, z1: number): P2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const solid = (id: string, outline: P2[], locked = false) => ({ id, role: locked ? 'wall' as const : 'object' as const, outline, base: 0, top: 1, opaque: true, locked });
/** One room with a column. Cases need clearance around it and pull objects towards preferred places. */
const scene: RouteScene = { schema: SCENE_SCHEMA, id: 'measure', revision: 1, units: 'm', scaleSource: 'authored', portals: [], routes: [], rooms: [{ id: 'room', outline: rect(0, 0, 10, 8) }], solids: [solid('column', rect(4.5, 3.5, 5.5, 4.5), true), solid('a', rect(1, 1, 2, 2)), solid('b', rect(2.5, 1, 3.5, 2))] };
const near = (object: string, limit: number) => ({ id: `${object}-column`, kind: 'separation' as const, objects: [object, 'column'] as const, minM: limit });
const problem = (objects: readonly string[], budget: number, seed: number): Problem => ({
  scene, revision: 1, seed, budget, outputs: {}, freedoms: objects.map((object) => ({ object, zone: rect(0, 0, 10, 8), maxMoveM: 12 })),
  limits: [...objects.map((o) => near(o, 1.2)), { id: 'a-b', kind: 'separation', objects: ['a', 'b'], minM: 1 }],
  goals: [...objects.map((object, i) => ({ id: `place-${object}`, kind: 'placement' as const, object, at: (i ? [5.3, 6.9] : [7.1, 4.6]) as P2, weight: 1, scale: 1 })), { id: 'move', kind: 'movement', weight: 0.1, scale: 1 }],
});
for (const objects of [['a'], ['a', 'b']]) for (const budget of [25, 100, 400]) {
  const runs = Array.from({ length: 20 }, (_, i) => findAlternatives(problem(objects, budget, i + 1))), e = runs[0]!.effort!.baseline;
  const gain = runs.flatMap((r) => (r.improvement === null ? [] : [r.improvement])).sort((x, y) => x - y), rate = (k: 'baseline' | 'search') => runs.reduce((s, r) => s + r.effort![k].rate!, 0) / runs.length;
  console.log(`${objects.length} moving, ${budget} tries: feasible ${(100 * rate('baseline')).toFixed(0)} % grid, ${(100 * rate('search')).toFixed(0)} % search; best grid loss ${e.bestLoss?.toFixed(3) ?? 'none'}; search better in ${gain.filter((g) => g > 1e-9).length} of ${runs.length}, median gain ${gain[Math.floor(gain.length / 2)]?.toFixed(3) ?? 'none'}, worst ${gain[0]?.toFixed(3) ?? 'none'}`);
}
