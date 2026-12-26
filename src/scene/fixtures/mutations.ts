/** Deliberate changes to an input. Rigid ones must change no answer; the rest must be noticed. */
import { byText, sha256 } from '../../evaluation/contracts/check.ts';
import type { FixtureInput, RigidTransformation } from './contract.ts';
import { rotate } from './measure.ts';
import type { PlanPoint, Scene, SceneObject, SpatialPlan } from './scene-type.ts';

export type FaultKind = 'unit-scale' | 'missing-identity' | 'renamed-identity' | 'duplicate-identity' | 'zero-size' | 'non-finite' | 'stale-revision';
export interface Mutation {
  id: string;
  kind: RigidTransformation | FaultKind;
  /** What a correct checker must conclude. */
  expect: 'same-answers' | 'detected';
  input: FixtureInput;
}

const onScene = (i: FixtureInput, f: (s: Scene) => void): FixtureInput => { const c = structuredClone(i); if (c.kind === 'scene') f(c.scene); return c; };
function mapPlan(plan: SpatialPlan, f: (p: PlanPoint) => PlanPoint, s: (x: [number, number]) => [number, number] = (x) => x): SpatialPlan {
  return {
    ...structuredClone(plan),
    rooms: plan.rooms.map((r) => ({ ...r, outline: r.outline.map(f) })), walls: plan.walls.map((w) => ({ ...w, outline: w.outline.map(f) })),
    openings: plan.openings.map((o) => ({ ...o, centre: f(o.centre) })), objects: plan.objects.map((o) => ({ ...o, centre: f(o.centre), size: s(o.size) })),
    route: { ...plan.route, stops: plan.route.stops.map((x) => ({ ...x, at: f(x.at) })) },
  };
}

/** Moves everything by (dx, dz) and grows the footprint so nothing leaves it. */
export function translate(i: FixtureInput, dx: number, dz: number): FixtureInput {
  if (i.kind === 'spatial-plan') return { kind: 'spatial-plan', plan: mapPlan(i.plan, (p) => ({ x: p.x + dx, z: p.z + dz })) };
  return onScene(i, (s) => {
    for (const o of s.objects) { o.position.x += dx; o.position.z += dz; }
    s.bounds.width += 2 * Math.abs(dx); s.bounds.depth += 2 * Math.abs(dz);
  });
}
/** Turns everything about the vertical axis through the origin. Plans hold unrotated boxes, so they take quarter turns only. */
export function rotateY(i: FixtureInput, degrees: number): FixtureInput {
  const turn = (p: PlanPoint): PlanPoint => { const { x, z } = rotate({ x: p.x, y: 0, z: p.z }, { x: 0, y: degrees, z: 0 }); return { x, z }; };
  if (i.kind === 'spatial-plan') {
    if (degrees % 90) throw new RangeError('a spatial plan can only be turned by quarter turns');
    return { kind: 'spatial-plan', plan: mapPlan(i.plan, turn, ([w, d]) => (degrees % 180 ? [d, w] : [w, d])) };
  }
  return onScene(i, (s) => {
    for (const o of s.objects) {
      if (o.rotation.x || o.rotation.z) throw new RangeError(`${o.id} is tilted; adding to its y rotation would not turn it about the vertical`);
      Object.assign(o.position, turn(o.position));
      o.rotation.y += degrees;
    }
    const side = Math.hypot(s.bounds.width, s.bounds.depth);
    s.bounds.width = side; s.bounds.depth = side;
  });
}
/** A seeded reordering of lists whose order has no meaning. Route stops and segments keep theirs. */
export function reorder(i: FixtureInput, seed: number): FixtureInput {
  const shuffle = <T extends { id: string }>(xs: readonly T[]): T[] => {
    const out = [...xs].sort((a, b) => byText(sha256(`${seed}:${a.id}`), sha256(`${seed}:${b.id}`)));
    return out.length > 1 && out.every((x, k) => x === xs[k]) ? out.reverse() : out;
  };
  const c = structuredClone(i);
  if (c.kind === 'scene') c.scene.objects = shuffle(c.scene.objects);
  else Object.assign(c.plan, { rooms: shuffle(c.plan.rooms), walls: shuffle(c.plan.walls), openings: shuffle(c.plan.openings), objects: shuffle(c.plan.objects) });
  return c;
}
/** Changes only what a viewer shows. */
export function display(i: FixtureInput): FixtureInput {
  if (i.kind === 'spatial-plan') return structuredClone(i);
  return onScene(i, (s) => { s.title = `${s.title} (relit)`; for (const o of s.objects) { o.material = 'display-only'; o.name = `${o.name} label`; o.notes = 'display change'; } });
}
/** The same numbers read in another unit: 0.001 for millimetres taken as metres, 0.3048 for feet. */
export function rescale(i: FixtureInput, k: number): FixtureInput {
  if (i.kind === 'spatial-plan') return { kind: 'spatial-plan', plan: mapPlan(i.plan, (p) => ({ x: p.x * k, z: p.z * k }), ([w, d]) => [w * k, d * k]) };
  return onScene(i, (s) => {
    for (const o of s.objects) { for (const a of ['x', 'y', 'z'] as const) o.position[a] *= k; for (const a of ['width', 'depth', 'height'] as const) o.size[a] *= k; }
    for (const a of ['width', 'depth', 'height'] as const) s.bounds[a] *= k;
  });
}

function onEntity(i: FixtureInput, id: string, f: (o: SceneObject | SpatialPlan['walls'][number], list: { id: string }[]) => void): FixtureInput {
  const c = structuredClone(i), list: (SceneObject | SpatialPlan['walls'][number])[] = c.kind === 'scene' ? c.scene.objects : c.plan.walls;
  const o = list.find((x) => x.id === id);
  if (!o) throw new RangeError(`no entity ${id}`);
  f(o, list);
  return c;
}
export const removeEntity = (i: FixtureInput, id: string): FixtureInput => onEntity(i, id, (o, list) => { list.splice(list.indexOf(o), 1); });
export const renameEntity = (i: FixtureInput, id: string): FixtureInput => onEntity(i, id, (o) => { o.id = `${id}-2`; });
export const duplicateEntity = (i: FixtureInput, id: string): FixtureInput => onEntity(i, id, (o, list) => { list.push(structuredClone(o)); });
export const collapseEntity = (i: FixtureInput, id: string): FixtureInput => onEntity(i, id, (o) => { if ('size' in o) o.size.width = 0; else o.outline = o.outline.slice(0, 2); });
export const poisonEntity = (i: FixtureInput, id: string): FixtureInput => onEntity(i, id, (o) => { if ('position' in o) o.position.x = Number.NaN; else o.outline[0]!.x = Number.NaN; });
export const staleRevision = (i: FixtureInput): FixtureInput => { const c = structuredClone(i); if (c.kind === 'scene') c.scene.revision += 1; else c.plan.inputRevision += 1; return c; };

/** The standard set for one case. `subject` is an entity its invariants depend on. */
export function standardMutations(i: FixtureInput, seed: number, subject: string): Mutation[] {
  const turns = i.kind === 'scene' ? [90, 37] : [90, 180];
  return [
    { id: 'translate', kind: 'translate', expect: 'same-answers', input: translate(i, 1.25, -0.75) },
    ...turns.map((d): Mutation => ({ id: `rotate-${d}`, kind: 'rotate-y', expect: 'same-answers', input: rotateY(i, d) })),
    { id: 'reorder', kind: 'reorder', expect: 'same-answers', input: reorder(i, seed) },
    { id: 'display', kind: 'display', expect: 'same-answers', input: display(i) },
    { id: 'millimetres-as-metres', kind: 'unit-scale', expect: 'detected', input: rescale(i, 0.001) },
    { id: 'feet-as-metres', kind: 'unit-scale', expect: 'detected', input: rescale(i, 0.3048) },
    { id: 'missing', kind: 'missing-identity', expect: 'detected', input: removeEntity(i, subject) },
    { id: 'renamed', kind: 'renamed-identity', expect: 'detected', input: renameEntity(i, subject) },
    { id: 'duplicated', kind: 'duplicate-identity', expect: 'detected', input: duplicateEntity(i, subject) },
    { id: 'collapsed', kind: 'zero-size', expect: 'detected', input: collapseEntity(i, subject) },
    { id: 'non-finite', kind: 'non-finite', expect: 'detected', input: poisonEntity(i, subject) },
    { id: 'stale', kind: 'stale-revision', expect: 'detected', input: staleRevision(i) },
  ];
}
