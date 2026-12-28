import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frozen, listed, productReader } from '../../scripts/plan-parity.ts';
import type { SourceRecords } from '../../src/scene/graph/index.ts';
import { assess, type RouteScene, type Solid } from '../../src/spatial/routes/index.ts';
import { needsProduct, product } from '../product/support.ts';
import { project } from '../scene/graph/support.ts';

type V = { x: number; y: number; z: number };
interface Live { revision: number; bounds: { width: number; depth: number }; objects: { id: string; kind: string; locked: boolean; position: V; size: { width: number; depth: number; height: number } }[]; settings: { 'lens-experience': { routes: { id: string; points: { x: number; z: number }[] }[] } } }
const round = (n: number): number => Math.round(n * 1e9) / 1e9;
const rect = (x: number, z: number, w: number, d: number): [number, number][] => [[x - w / 2, z - d / 2], [x + w / 2, z - d / 2], [x + w / 2, z + d / 2], [x - w / 2, z + d / 2]].map(([a, b]) => [round(a!), round(b!)]);
/** Nothing in the scene is turned, which the exact reader in Python checks. */
function routes(live: Live): RouteScene {
  const solids = live.objects.filter((o) => o.kind !== 'camera').map((o): Solid => ({ id: o.id, role: 'object', outline: rect(o.position.x, o.position.z, o.size.width, o.size.depth), base: round(o.position.y - o.size.height / 2), top: round(o.position.y + o.size.height / 2), opaque: true, locked: o.locked }));
  return { schema: 'sceno.model.route-scene/v1', id: 'forest', revision: live.revision, units: 'm', scaleSource: 'authored', rooms: [{ id: 'forest', outline: rect(0, 0, live.bounds.width, live.bounds.depth) }], solids, portals: [], routes: [] };
}

test('the route witness says the same about the forest as the exact reader in Python', () => {
  assert.equal(listed.length, 2);
  for (const s of listed) {
    const live = frozen(s).live as Live, scene = routes(live);
    const path = (id: string): [number, number][] => live.settings['lens-experience'].routes.find((r) => r.id === id)!.points.map((p) => [p.x, p.z]);
    const goal = path('route-goal'), clue = path('route-clue'), footprint = { diameterM: 0.9, marginM: 0, heightM: 1.9 };
    const answer = (q: object, claim: string) => assess(scene, { revision: s.revision, ...q }).claims.find((c) => c.claim === claim)!;
    assert.equal(answer({ travel: { from: goal[0], to: goal.at(-1), footprint } }, 'clearance').answer, s.expected.goal);
    assert.equal(answer({ travel: { from: clue[0], to: clue.at(-1), footprint } }, 'clearance').answer, s.expected.clue);
    const target = { id: 'clue-stone', points: [-0.3, 0.3].flatMap((x) => [0.01, 0.79].flatMap((y) => [5.8, 6.2].map((z) => [x, y, z] as const))) };
    const hidden = answer({ sight: { eye: [goal[0]![0], 1.6, goal[0]![1]], target } }, 'visibility');
    assert.deepEqual([hidden.answer, [...new Set(hidden.witnesses.flatMap((w) => w.ids))]], ['no', [s.expected.hiddenBy]]);
    assert.notEqual(answer({ sight: { eye: [clue.at(-1)![0], 1.6, clue.at(-1)![1]], target } }, 'visibility').answer, 'no');
  }
});

test('the scene graph and the product read the same frozen bytes, and the pinned product has no plan to compare', needsProduct, async () => {
  const graphs = { forest: '542fab15860b748cb076e81149e1f3ea0ceb55f0585cab5b182a03cf2d60fd39', 'forest-blocked': '5da38d703fbb5e4d97eeefb54604827fda78bfdc1e901c1808003727995b38c2' } as Record<string, string>;
  const record = await productReader(product(), {});
  assert.equal(record.plans, null);
  for (const s of listed) {
    const records = frozen(s), live = records.live as Live, graph = await project(records as unknown as SourceRecords);
    assert.equal(graph.sceneDigest, graphs[s.name]);
    const ids = live.objects.map((o) => o.id).sort();
    assert.deepEqual(graph.entities.filter((e) => ids.includes(e.nativeKey) && !['zone', 'route', 'cue'].includes(e.kind)).map((e) => e.nativeKey).filter((k, i, a) => a.indexOf(k) === i).sort(), ids);
    assert.deepEqual(record.scenes[s.name], { sha256: s.sha256, revision: s.revision, objects: ids });
  }
});
