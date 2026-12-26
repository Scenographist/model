// One small theatre, worked by hand. Everything that "arrives" here is typed in, not produced by a writer.
import { freeze } from '../../../src/production/journey/takes.ts';
import type { Asset, Change, JourneyScene, Take, Thing } from '../../../src/production/journey/contract.ts';
import type { Delivery, Submission } from '../../../src/production/journey/packet.ts';
import { item, type Item, type Readback } from '../../../src/production/receivers/contract.ts';
import { Z_UP_M, SCENE } from '../../../src/spatial/geometry/frames.ts';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import type { Mat3 } from '../../../src/spatial/geometry/frames.ts';

const thing = (t: Partial<Thing> & Pick<Thing, 'id' | 'kind' | 'position' | 'size'>): Thing => ({ name: t.id, parent: null, rotation: [0, 0, 0], material: null, asset: null, ...t });
const spot = (id: string, x: number, address: number) => thing({ id, kind: 'fixture', position: [x, 4.5, 3], size: [0.3, 0.3, 0.3], asset: 'spot-type', light: { focus: [5, 1, 3], patch: { universe: 1, address, mode: 'Basic', footprint: 3 } } });
/** 10 × 5 × 12 m, a wall across the middle with a 1.2 m door, a crate, a camera on it, and two spots. */
export const SCENE_A: JourneyScene = {
  id: 'theatre', revision: 1, room: [10, 5, 12],
  things: [
    thing({ id: 'wall', kind: 'wall', position: [5, 2, 6], size: [10, 4, 0.2] }),
    thing({ id: 'door', kind: 'opening', parent: 'wall', position: [5, 1.05, 6], size: [1.2, 2.1, 0.2] }),
    thing({ id: 'crate', kind: 'box', position: [2, 0.5, 1.5], size: [1, 1, 1], asset: 'crate-model', material: 'Pine' }),
    thing({ id: 'cam', kind: 'camera', position: [2, 1.2, 5], size: [0.2, 0.2, 0.2], lens: { focalMm: 25, gateMm: [36, 24], target: 'crate' } }),
    spot('spot-1', 3, 1), spot('spot-2', 7, 4),
  ],
  walk: { from: [1, 3], to: [8, 11], body: { diameterM: 0.6, marginM: 0, heightM: 1.8 } },
  film: { fps: 24, frames: 120, cuts: [{ id: 'cut-1', camera: 'cam', start: 0, end: 48 }, { id: 'cut-2', camera: 'cam', start: 48, end: 120 }] },
  cues: [{ id: 'q1', frame: 0, fixture: 'spot-1' }, { id: 'q2', frame: 48, fixture: 'spot-2' }],
  site: { crs: 'EPSG:32632', east: 500000, north: 5700000, elevation: 100, rotationDeg: 90, scale: 1 },
};
export const edit = (id: string, over: Partial<Thing>, s: JourneyScene = SCENE_A): JourneyScene => ({ ...s, things: s.things.map((t) => (t.id === id ? { ...t, ...over } : t)) });
export const takeA = () => freeze(SCENE_A, 'A');
export const change = (a: Take, over: Partial<Change> = {}): Change => ({ base: a.digest, thing: 'crate', field: 'position', to: [2.5, 0.5, 1.5], approvedBy: 'designer', ...over });

/** A quarter turn: the building's x runs north and its y runs west. Scene (4, 1, −2) is (4, 2, 1) in the building. */
export const CONTROL = [{ id: 'peg', at: [4, 1, -2] as P3, map: [499998, 5700004, 101] as P3 }];
export const rehearsal = (t: Take) => ({ take: t.digest, evidence: 'simulated' as const, ran: [{ cue: 'q1', frame: 0 }, { cue: 'q2', frame: 48 }] });

const up = ([x, y, z]: P3): P3 => [x, -z, y];
const box = (a: P3, b: P3): P3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]]);
/** Nothing in this theatre is turned, and no turn stays no turn in every set of axes. */
const UNTURNED: Mat3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const WALL = box([0, 0, 5.9], [10, 4, 6.1]), DOOR = box([4.4, 0, 5.9], [5.6, 2.1, 6.1]), CRATE = box([2, 0, 1], [3, 1, 2]);
/** What take B looks like in each file: the crate has moved 0.5 m along x. */
export const ARRIVES: Readonly<Record<'glb' | 'usd' | 'mvr' | 'ifc', readonly Item[]>> = {
  glb: [item({ id: 'wall', name: 'wall', corners: WALL }), item({ id: 'crate', name: 'crate', corners: CRATE, materials: [{ name: 'Pine', textures: [] }] })],
  usd: [item({ id: 'wall', name: 'wall', corners: WALL }), item({ id: 'crate', name: 'crate', corners: CRATE }), item({ id: 'cam', name: 'cam', position: [2, 1.2, 5], axes: UNTURNED, camera: { focalMm: 25, gateWidthMm: 36 } })],
  mvr: [[3, 1], [7, 4]].map(([x, address], i) => item({ id: `spot-${i + 1}`, name: `spot-${i + 1}`, position: [x!, 4.5, 3], axes: UNTURNED, focus: [5, 1, 3], patch: { universe: 1, address: address!, mode: 'Basic', footprint: 3 } })),
  // 10 × 4 × 0.2 less 1.2 × 2.1 × 0.2.
  ifc: [item({ id: 'wall', name: 'wall', className: 'IFCWALL', corners: WALL, volumeM3: 7.496 }), item({ id: 'door', name: 'door', className: 'IFCOPENINGELEMENT', corners: DOOR, volumeM3: 0.504 })],
};
const FILES: Record<string, string[]> = { glb: ['crate.bin'], usd: ['crate.bin'], mvr: ['spot.gdtf'], ifc: [] };
const APPS: Record<string, Readback['by']> = {
  glb: { name: 'Godot', version: '4.7.2', build: null, options: 'import', plugins: {} }, usd: { name: 'Blender', version: '5.3.1', build: '6dba84d904e6', options: 'import', plugins: {} },
  mvr: { name: 'BlenderDMX', version: '2.3.2', build: '0928495a92a33ff1c4c2a4036d90f0c84669d3e8', options: 'import', plugins: { Blender: '5.3.1+6dba84d904e6' } }, ifc: { name: 'Bonsai', version: 'none approved', build: null, options: 'import', plugins: {} },
};
export const read = (format: 'glb' | 'usd' | 'mvr' | 'ifc', evidence: Readback['evidence'], items: readonly Item[] = ARRIVES[format], over: Partial<Readback> = {}): Readback => {
  const zUp = evidence === 'application' && format !== 'glb';
  return {
    format, evidence, frame: zUp ? Z_UP_M : SCENE, declaredUnit: 'm', fps: null, problems: [], openings: format === 'ifc' ? [{ host: 'wall', opening: 'door' }] : [], files: FILES[format]!.map((path) => ({ path, found: true })),
    by: evidence === 'application' ? APPS[format]! : { name: 'reader', version: '1', build: null, options: '', plugins: {} },
    items: zUp ? items.map((i) => ({ ...i, position: i.position && up(i.position), focus: i.focus && up(i.focus), corners: i.corners?.map(up) ?? null })) : items, ...over,
  };
};
export const CLEAR: Asset['rights'] = { uses: ['games', 'film', 'stage', 'architecture'], until: null, revoked: false };
export const ASSETS: Submission['assets'] = [{ id: 'crate-model', sha256: 'a'.repeat(64), path: 'crate.bin', rights: CLEAR }, { id: 'spot-type', sha256: 'b'.repeat(64), path: 'spot.gdtf', rights: CLEAR }];
export const delivery = (format: 'glb' | 'usd' | 'mvr' | 'ifc', take: Take, over: Partial<Delivery> = {}): Delivery => ({ take: take.digest, writer: 'export', file: read(format, 'file'), application: read(format, 'application'), returned: read(format, 'file'), ...over });
/** As if everything had been run and accepted. No such run exists; this only shows which path leads to "accept". */
export const complete = (a: Take, b: Take, over: Partial<Submission> = {}): Submission => ({
  a, b, approved: ['things.crate.position'], current: b.digest, purpose: 'second review of the crate position', kind: 'rehearsal', assets: ASSETS, now: Date.UTC(2026, 11, 24),
  deliveries: Object.fromEntries((['glb', 'usd', 'mvr', 'ifc'] as const).map((f) => [f, delivery(f, b)])),
  reviewers: Object.fromEntries((['games', 'film', 'stage', 'architecture'] as const).map((i) => [i, { role: `${i} reviewer`, name: 'stand-in', decision: 'accept' }])),
  evidenceA: { rehearsal: rehearsal(a), control: CONTROL }, evidenceB: { rehearsal: rehearsal(b), control: CONTROL }, ...over,
});
