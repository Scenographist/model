/**
 * Five small authored scenes, one per discipline, each with a passing and a
 * failing case. All dimensions are original to this repository. Expected
 * values are the hand calculations written next to them.
 */
import type { Domain, Expectation, FixtureInput, FixtureInvariant, FixtureManifest, InvariantKind, Requirement, Unit } from './contract.ts';
import { conflictPlan, noScalePlan, sceneFromPlan, threeRoomPlan } from './doorway.ts';
import { object, size, v3, type Scene } from './scene-type.ts';

/** A manifest before its digests and version are fixed by the lock. */
export type Draft = Pick<FixtureManifest, 'caseId' | 'domain' | 'familyId' | 'seed' | 'units' | 'idMap' | 'losses' | 'allowed' | 'invariants' | 'requirements' | 'expected'> & { input: FixtureInput; origin: string; author: string; method: string };

const LENGTH_TOLERANCE = 0.001;
const inv = (id: string, kind: InvariantKind, subjects: string[], value: number, derivation: string, unit: Unit = 'm', tolerance = kind === 'clear-width' ? LENGTH_TOLERANCE : 1e-6): FixtureInvariant => ({ id, kind, subjects, value, unit, tolerance, derivation });
const accept: Expectation = { verdict: 'accept', violated: [], refusal: null };
const reject = (...violated: string[]): Expectation => ({ verdict: 'reject', violated, refusal: null });
const HAND = { author: 'evaluation-session', method: 'closed-form hand calculation from authored coordinates' };
const own = (scene: Scene) => scene.objects.map((o) => ({ source: `authored#${o.id}`, id: o.id }));

function scene(id: string, discipline: Scene['discipline'], bounds: Scene['bounds'], objects: Scene['objects'], settings: Scene['settings'] = {}): Scene {
  return { id, projectId: 'fixture-project', title: id, discipline, bounds, revision: 1, settings, objects };
}
type Common = Pick<Draft, 'domain' | 'familyId' | 'seed' | 'invariants'>;
function sceneCase(caseId: string, s: Scene, common: Common, requirements: Requirement[], expected: Expectation): Draft {
  return { ...common, ...HAND, caseId, input: { kind: 'scene', scene: s }, origin: 'footprint centre on the floor', units: 'm', idMap: own(s), losses: [], allowed: ['translate', 'rotate-y', 'reorder', 'display'], requirements, expected };
}

// ---- Exhibition: the doorway plan and the Scene derived from it ------------------

const PLAN_WIDTHS = [
  inv('width-op-ab', 'clear-width', ['w-ab-s', 'w-ab-n'], 1.0, '3.5 - 2.5'),
  inv('width-op-ac', 'clear-width', ['w-ac-w', 'w-ac-e'], 0.6, '2.2 - 1.6'),
  inv('width-op-bc2', 'clear-width', ['w-bc-1', 'w-bc-2'], 1.0, '7.6 - 6.6'),
  inv('width-op-bc', 'clear-width', ['w-bc-2', 'w-bc-3'], 1.2, '10.6 - 9.4'),
];
const DOORWAY = { author: 'product S11 (#416), restated by evaluation-session', method: 'closed-form values published in evals/spatial/doorway-fixture.ts, recalculated by hand' };
function planCase(caseId: string, input: FixtureInput & { kind: 'spatial-plan' }, invariants: FixtureInvariant[], requirements: Requirement[], expected: Expectation): Draft {
  const p = input.plan;
  return {
    ...DOORWAY, caseId, input, domain: 'exhibition', familyId: p.familyId, seed: 416, origin: 'north-west corner of room A; x east, z south', units: p.units, invariants, requirements, expected, losses: [],
    idMap: [...p.rooms, ...p.walls, ...p.openings, ...p.objects, ...p.route.stops, ...p.route.segments, ...p.constraints].map((x) => ({ source: `${p.id}#${x.id}`, id: x.id })),
    allowed: ['translate', 'rotate-y', 'reorder', 'display'],
  };
}
const atLeast = (id: string, subjects: [string, string], metres: number): Requirement => ({ id, kind: 'min-clear-width', subjects, metres });

function exhibition(): Draft[] {
  const plan = threeRoomPlan(), d = sceneFromPlan(plan);
  const main = [atLeast('r-op-ab', ['w-ab-s', 'w-ab-n'], 0.9), atLeast('r-op-bc2', ['w-bc-1', 'w-bc-2'], 0.9), atLeast('r-op-bc', ['w-bc-2', 'w-bc-3'], 0.9)];
  const side = atLeast('r-op-ac', ['w-ac-w', 'w-ac-e'], 0.9);
  const sceneInvariants = [
    ...PLAN_WIDTHS,
    inv('plinth-to-locked', 'centre-distance', ['plinth', 'ex-locked'], Math.sqrt(23.36), 'sqrt((10 - 8)^2 + (5.4 - 1)^2), equal heights'),
    inv('objects', 'object-count', [], 11, '8 wall pieces + 3 objects', 'count', 0),
  ];
  const derived = (caseId: string, requirements: Requirement[], expected: Expectation): Draft => ({
    ...DOORWAY, caseId, input: { kind: 'scene', scene: d.scene }, domain: 'exhibition', familyId: plan.familyId, seed: 416, origin: 'footprint centre on the floor', units: 'm', idMap: d.idMap, losses: d.losses,
    allowed: ['translate', 'rotate-y', 'reorder', 'display'], invariants: sceneInvariants, requirements, expected,
  });
  return [
    planCase('exhibition-plan-three-room', { kind: 'spatial-plan', plan }, [
      ...PLAN_WIDTHS,
      inv('intended-route', 'polyline-length', ['stop:s1', 'opening:op-ab', 'stop:s2', 'opening:op-bc', 'stop:s3', 'opening:op-bc', 'opening:op-ab', 'stop:s1-repeat'], 14 + Math.sqrt(10) + 2 * Math.sqrt(20), '3 + 3 + sqrt(10) + sqrt(20) + sqrt(20) + 5 + 3', 'm', LENGTH_TOLERANCE),
      inv('reroute', 'polyline-length', ['stop:s1', 'opening:op-ab', 'stop:s2', 'opening:op-bc2', 'stop:s3', 'opening:op-bc2', 'opening:op-ab', 'stop:s1-repeat'], 9 + Math.sqrt(12.61) + 2 * Math.sqrt(5.21) + Math.sqrt(10.21), '3 + 3 + sqrt(12.61) + 2 sqrt(5.21) + sqrt(10.21) + 3', 'm', LENGTH_TOLERANCE),
    ], [...main, side], reject('r-op-ac')),
    planCase('exhibition-plan-conflict', { kind: 'spatial-plan', plan: conflictPlan() }, PLAN_WIDTHS, [], { verdict: 'refuse', violated: [], refusal: { reason: 'incompatible-constraints', cites: ['op-ab', 'op-ac'] } }),
    planCase('exhibition-plan-no-scale', { kind: 'spatial-plan', plan: noScalePlan() }, [inv('objects', 'object-count', [], 3, 'counting needs no scale', 'count', 0)], [], { verdict: 'refuse', violated: [], refusal: { reason: 'missing-scale', cites: [] } }),
    derived('exhibition-scene-main-route', main, accept),
    derived('exhibition-scene-side-door', [...main, side], reject('r-op-ac')),
  ];
}

// ---- Architecture: a door void in a wall ------------------------------------------

function architecture(): Draft[] {
  const make = (id: string, doorX: number) => scene(id, 'architecture', size(6, 3, 4), [
    object('wall-1', 'wall', v3(0, 1.5, 0), size(4, 3, 0.2)),
    object('door-1', 'opening', v3(doorX, 1.05, 0), size(1, 2.1, 0.2), { parentId: 'wall-1', params: { type: 'door', hinge: 'left', swing: 'in' } }),
  ]);
  const common: Common = { domain: 'architecture', familyId: 'fixture-fam-arch-door', seed: 21, invariants: [
    inv('wall-net-volume', 'net-volume', ['wall-1', 'door-1'], 1.98, '4 x 3 x 0.2 - 1 x 2.1 x 0.2 = 2.4 - 0.42', 'm3'),
  ] };
  const inside: Requirement = { id: 'r-door-in-wall', kind: 'opening-inside-host', subjects: ['door-1', 'wall-1'] };
  return [
    // door spans 0.5 to 1.5; the wall ends at 2
    sceneCase('architecture-door-in-wall', make('fixture-arch-ok', 1), { ...common, invariants: [...common.invariants, inv('door-offset', 'centre-distance', ['door-1', 'wall-1'], Math.sqrt(1.2025), 'sqrt(1^2 + (1.5 - 1.05)^2)')] }, [inside], accept),
    // door spans 1.3 to 2.3; the wall still ends at 2
    sceneCase('architecture-door-past-wall-end', make('fixture-arch-bad', 1.8), { ...common, invariants: [...common.invariants, inv('door-offset', 'centre-distance', ['door-1', 'wall-1'], Math.sqrt(3.4425), 'sqrt(1.8^2 + 0.45^2)')] }, [inside], reject('r-door-in-wall')),
  ];
}

// ---- Games: a passage between collision volumes --------------------------------------

function games(): Draft[] {
  // Two 2 m boxes either side of x = 0; the gap is what remains between their inner faces.
  const make = (id: string, half: number) => scene(id, 'game', size(12, 4, 12), [
    object('block-l', 'box', v3(-1 - half, 1.25, 0), size(2, 2.5, 4)),
    object('block-r', 'box', v3(1 + half, 1.25, 0), size(2, 2.5, 4)),
    object('trigger', 'volume', v3(0, 1, 0), size(0.4, 2, 1)),
  ]);
  const common = (gap: number, d: string): Common => ({ domain: 'games', familyId: 'fixture-fam-game-passage', seed: 17, invariants: [
    inv('passage', 'clear-width', ['block-l', 'block-r'], gap, d),
    inv('trigger-volume', 'net-volume', ['trigger'], 0.8, '0.4 x 1 x 2', 'm3'),
  ] });
  const capsule: Requirement = { id: 'r-capsule', kind: 'capsule-passes', subjects: ['block-l', 'block-r'], radius: 0.35 };
  return [
    sceneCase('games-passage-open', make('fixture-game-ok', 0.6), common(1.2, '2 x 0.6; the capsule needs 0.70'), [capsule], accept),
    sceneCase('games-passage-blocked', make('fixture-game-bad', 0.3), common(0.6, '2 x 0.3; the capsule needs 0.70'), [capsule], reject('r-capsule')),
  ];
}

// ---- Film: what a camera frames at a distance ------------------------------------------

function film(): Draft[] {
  const make = (id: string, width: number) => scene(id, 'film', size(12, 4, 12), [
    object('cam-a', 'camera', v3(0, 1.5, 4), size(0.3, 0.3, 0.4), { group: 'cameras', params: { sensorFormat: 'Full frame 3:2', sensorWidth: 36, sensorHeight: 24, focalLength: 50, focusDistance: 4, aperture: 4, aspect: '16:9' } }),
    object('flat', 'wall', v3(0, 1.5, 0), size(width, 1.4, 0.02)),
  ]);
  const common: Common = { domain: 'film', familyId: 'fixture-fam-film-frame', seed: 15, invariants: [
    inv('frame-width', 'frame-width', ['cam-a', 'flat'], 2.88, '36 / 50 x 4'),
    // 16:9 crops the 3:2 gate to 36 x 20.25 mm.
    inv('frame-height', 'frame-height', ['cam-a', 'flat'], 1.62, '20.25 / 50 x 4'),
    inv('fov', 'horizontal-fov', ['cam-a'], 39.59775271, '2 atan(36 / 100) = 39.59775271 degrees', 'deg'),
  ] };
  const framed: Requirement = { id: 'r-flat-in-frame', kind: 'subject-in-frame', subjects: ['cam-a', 'flat'] };
  return [
    // near face at 3.99 m: 0.72 x 3.99 = 2.8728 wide, 0.405 x 3.99 = 1.61595 high
    sceneCase('film-flat-in-frame', make('fixture-film-ok', 2.4), common, [framed], accept),
    sceneCase('film-flat-too-wide', make('fixture-film-bad', 3.2), common, [framed], reject('r-flat-in-frame')),
  ];
}

// ---- Stage: a deck and its stair ---------------------------------------------------------

function stage(): Draft[] {
  const make = (id: string, depth: number) => scene(id, 'stage', size(8, 5, 8), [
    object('deck', 'platform', v3(0, 0.3, 0), size(4, 0.6, 3), { params: { deckThickness: 0.1 } }),
    // Steps climb along +z, so the stair stands before the deck's near edge at z = -1.5.
    object('stair', 'stair', v3(0, 0.3, -1.5 - depth / 2), size(1.2, 0.6, depth), { params: { riser: 0.2, going: 0.28 } }),
  ]);
  const common = (depth: number): Common => ({ domain: 'stage', familyId: 'fixture-fam-stage-stair', seed: 7, invariants: [
    inv('deck-height', 'extent-y', ['deck'], 0.6, 'authored deck height'),
    inv('deck-volume', 'net-volume', ['deck'], 7.2, '4 x 3 x 0.6', 'm3'),
    inv('stair-volume', 'net-volume', ['stair'], 0.72 * depth, `1.2 x 0.6 x ${depth}`, 'm3'),
  ] });
  const fits: Requirement = { id: 'r-stair-fits', kind: 'stair-fits', subjects: ['stair'] };
  return [
    // 0.6 / 0.2 = 3 steps x 0.28 = 0.84 m of going
    sceneCase('stage-stair-fits', make('fixture-stage-ok', 0.9), common(0.9), [fits], accept),
    sceneCase('stage-stair-too-short', make('fixture-stage-bad', 0.7), common(0.7), [fits], reject('r-stair-fits')),
  ];
}

export const drafts = (): Draft[] => [...exhibition(), ...architecture(), ...games(), ...film(), ...stage()];
export const DOMAIN_ORDER: readonly Domain[] = ['exhibition', 'architecture', 'games', 'film', 'stage'];
