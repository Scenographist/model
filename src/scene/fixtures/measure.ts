/**
 * A small reference checker for the fixtures. It measures an input and says
 * what holds. It reads no expected value, and no expected value came from it.
 */
import { problem, type Problem } from '../../evaluation/contracts/check.ts';
import { idsOf, type Expectation, type FixtureInput, type FixtureInvariant, type Requirement } from './contract.ts';
import type { PlanPoint, SceneObject, SpatialPlan, Vec3 } from './scene-type.ts';

const RAD = Math.PI / 180;
/** Scene rotation order: x, then y, then z. */
export function rotate(p: Vec3, r: Vec3): Vec3 {
  let { x, y, z } = p;
  let c = Math.cos(r.x * RAD), s = Math.sin(r.x * RAD);
  [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos(r.y * RAD); s = Math.sin(r.y * RAD);
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(r.z * RAD); s = Math.sin(r.z * RAD);
  [x, y] = [x * c - y * s, x * s + y * c];
  return { x, y, z };
}

function corners(o: SceneObject): Vec3[] {
  const { width, height, depth } = o.size;
  return [-1, 1].flatMap((a) => [-1, 1].flatMap((b) => [-1, 1].map((c) => {
    const p = rotate({ x: (a * width) / 2, y: (b * height) / 2, z: (c * depth) / 2 }, o.rotation);
    return { x: p.x + o.position.x, y: p.y + o.position.y, z: p.z + o.position.z };
  })));
}

/** Convex hull in plan, counter-clockwise. */
function hull(points: readonly PlanPoint[]): PlanPoint[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.z - b.z);
  const cross = (o: PlanPoint, a: PlanPoint, b: PlanPoint) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const half = (xs: readonly PlanPoint[]) => {
    const h: PlanPoint[] = [];
    for (const q of xs) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, q) <= 0) h.pop();
      h.push(q);
    }
    return h.slice(0, -1);
  };
  return [...half(p), ...half([...p].reverse())];
}
const edges = (p: readonly PlanPoint[]): [PlanPoint, PlanPoint][] => p.map((a, i) => [a, p[(i + 1) % p.length]!]);

function pointToSegment(p: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
  const t = l2 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
}
/** Separating axes: convex shapes overlap unless some edge normal separates them. */
function overlap(a: readonly PlanPoint[], b: readonly PlanPoint[]): boolean {
  return [...edges(a), ...edges(b)].every(([p, q]) => {
    const n = { x: q.z - p.z, z: p.x - q.x };
    const span = (s: readonly PlanPoint[]) => { const d = s.map((v) => v.x * n.x + v.z * n.z); return [Math.min(...d), Math.max(...d)] as const; };
    const [a0, a1] = span(a), [b0, b1] = span(b);
    return a1 > b0 && b1 > a0;
  });
}
function footprintDistance(a: readonly PlanPoint[], b: readonly PlanPoint[]): number {
  if (overlap(a, b)) return 0;
  return Math.min(...a.flatMap((p) => edges(b).map(([q, r]) => pointToSegment(p, q, r))), ...b.flatMap((p) => edges(a).map(([q, r]) => pointToSegment(p, q, r))));
}

class Unmeasurable extends Error {}
const need = <T>(v: T | undefined, what: string): T => { if (v === undefined) throw new Unmeasurable(what); return v; };

const objectOf = (input: FixtureInput, id: string): SceneObject => need(input.kind === 'scene' ? input.scene.objects.find((o) => o.id === id) : undefined, id);
function footprint(input: FixtureInput, id: string): PlanPoint[] {
  if (input.kind === 'scene') return hull(corners(objectOf(input, id)).map(({ x, z }) => ({ x, z })));
  const wall = input.plan.walls.find((w) => w.id === id);
  if (wall) return hull(wall.outline);
  const o = need(input.plan.objects.find((x) => x.id === id), id), [w, d] = o.size;
  return hull([-1, 1].flatMap((a) => [-1, 1].map((b) => ({ x: o.centre.x + (a * w) / 2, z: o.centre.z + (b * d) / 2 }))));
}
/** Every footprint in the input, for comparing shapes. */
export const corners2d = (input: FixtureInput): PlanPoint[][] => (input.kind === 'scene' ? input.scene.objects : [...input.plan.walls, ...input.plan.objects]).map((o) => footprint(input, o.id));

function point(input: FixtureInput, ref: string): Vec3 {
  if (input.kind === 'scene') return objectOf(input, ref).position;
  const [, kind, id] = /^(stop|opening):(.+)$/.exec(ref) ?? [];
  const p = kind === 'stop' ? input.plan.route.stops.find((s) => s.id === id)?.at : kind === 'opening' ? input.plan.openings.find((o) => o.id === id)?.centre : undefined;
  return { ...need(p, ref), y: 0 };
}
const gap = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

const ASPECT: Record<string, number> = { '2.39:1': 2.39, '1.85:1': 1.85, '16:9': 16 / 9, '4:3': 4 / 3 };
function camera(input: FixtureInput, id: string) {
  const o = objectOf(input, id), p = o.params as { sensorWidth: number; sensorHeight: number; focalLength: number; aspect: string };
  const aspect = need(ASPECT[p.aspect], `${id}.aspect`);
  const wide = p.sensorWidth / p.sensorHeight > aspect;
  const gate = { w: wide ? p.sensorHeight * aspect : p.sensorWidth, h: wide ? p.sensorHeight : p.sensorWidth / aspect };
  return { o, gate, f: p.focalLength, forward: rotate({ x: 0, y: 0, z: -1 }, o.rotation), right: rotate({ x: 1, y: 0, z: 0 }, o.rotation), up: rotate({ x: 0, y: 1, z: 0 }, o.rotation) };
}
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

function measureOne(input: FixtureInput, i: Pick<FixtureInvariant, 'kind' | 'subjects'>): number {
  const s = (n: number) => need(i.subjects[n], `subject ${n + 1}`);
  const extent = (axis: 'x' | 'y' | 'z') => { const c = corners(objectOf(input, s(0))).map((p) => p[axis]); return Math.max(...c) - Math.min(...c); };
  switch (i.kind) {
    case 'clear-width': return footprintDistance(footprint(input, s(0)), footprint(input, s(1)));
    case 'extent-x': return extent('x');
    case 'extent-y': return extent('y');
    case 'extent-z': return extent('z');
    case 'net-volume': return i.subjects.map((id) => { const { width, depth, height } = objectOf(input, id).size; return width * depth * height; }).reduce((v, x, n) => (n ? v - x : x), 0);
    case 'centre-distance': return gap(point(input, s(0)), point(input, s(1)));
    case 'polyline-length': return i.subjects.slice(1).reduce((n, _, k) => n + gap(point(input, i.subjects[k]!), point(input, i.subjects[k + 1]!)), 0);
    case 'frame-width': case 'frame-height': {
      const c = camera(input, s(0)), depth = dot(minus(objectOf(input, s(1)).position, c.o.position), c.forward);
      if (depth <= 0) throw new Unmeasurable(`${s(1)} is behind ${s(0)}`);
      return ((i.kind === 'frame-width' ? c.gate.w : c.gate.h) / c.f) * depth;
    }
    case 'horizontal-fov': { const c = camera(input, s(0)); return (2 * Math.atan(c.gate.w / (2 * c.f))) / RAD; }
    case 'object-count': return input.kind === 'scene' ? input.scene.objects.length : input.plan.objects.length;
  }
}

/** Why an input cannot be measured at all. */
export function inputProblems(input: FixtureInput): Problem[] {
  const e: Problem[] = [], ids = idsOf(input);
  ids.forEach((id, i) => { if (ids.indexOf(id) !== i) e.push(problem('duplicate-id', id)); });
  if (input.kind === 'spatial-plan') {
    const finite = (p: PlanPoint) => Number.isFinite(p.x) && Number.isFinite(p.z);
    for (const w of [...input.plan.walls, ...input.plan.rooms]) if (w.outline.length < 3 || !w.outline.every(finite)) e.push(problem('invalid-geometry', w.id));
    for (const o of input.plan.objects) if (!finite(o.centre) || !o.size.every((v) => Number.isFinite(v) && v > 0)) e.push(problem('invalid-geometry', o.id));
    const walls = new Set(input.plan.walls.map((w) => w.id));
    for (const o of input.plan.openings) for (const f of o.flank) if (!walls.has(f)) e.push(problem('missing-identity', o.id, f));
    return e;
  }
  const known = new Set(ids);
  for (const o of input.scene.objects) {
    if (![...Object.values(o.position), ...Object.values(o.rotation), ...Object.values(o.size)].every(Number.isFinite)) e.push(problem('non-finite', o.id));
    else if (Object.values(o.size).some((v) => v <= 0)) e.push(problem('non-positive-size', o.id));
    if (o.parentId !== null && !known.has(o.parentId)) e.push(problem('missing-parent', o.id, o.parentId));
  }
  return e;
}

const EPS = 1e-9;
function violates(input: FixtureInput, r: Requirement): boolean {
  switch (r.kind) {
    case 'min-clear-width': return measureOne(input, { kind: 'clear-width', subjects: r.subjects }) + 1e-3 < r.metres;
    case 'capsule-passes': return measureOne(input, { kind: 'clear-width', subjects: r.subjects }) + 1e-3 < 2 * r.radius;
    case 'opening-inside-host': {
      const a = objectOf(input, r.subjects[0]), h = objectOf(input, r.subjects[1]);
      // In the host's own frame: undo z, then y, then x.
      const d = minus(a.position, h.position), axes = [rotate({ x: 1, y: 0, z: 0 }, h.rotation), rotate({ x: 0, y: 1, z: 0 }, h.rotation), rotate({ x: 0, y: 0, z: 1 }, h.rotation)];
      return Math.abs(dot(d, axes[0]!)) + a.size.width / 2 > h.size.width / 2 + EPS || Math.abs(dot(d, axes[1]!)) + a.size.height / 2 > h.size.height / 2 + EPS
        // A door can stand out of its wall. In front of it, it opens nothing.
        || Math.abs(dot(d, axes[2]!)) >= (h.size.depth + a.size.depth) / 2 - EPS
        // Nor does it when it is turned out of the wall: its width and height have to stay within the wall's depth.
        || Math.abs(dot(rotate({ x: 1, y: 0, z: 0 }, a.rotation), axes[2]!)) * a.size.width > h.size.depth + EPS || Math.abs(dot(rotate({ x: 0, y: 1, z: 0 }, a.rotation), axes[2]!)) * a.size.height > h.size.depth + EPS;
    }
    case 'subject-in-frame': {
      const c = camera(input, r.subjects[0]);
      return corners(objectOf(input, r.subjects[1])).some((p) => {
        const d = minus(p, c.o.position), depth = dot(d, c.forward);
        return depth <= 0 || Math.abs(dot(d, c.right)) > (c.gate.w / (2 * c.f)) * depth + EPS || Math.abs(dot(d, c.up)) > (c.gate.h / (2 * c.f)) * depth + EPS;
      });
    }
    case 'stair-fits': {
      const o = objectOf(input, r.subjects[0]), p = o.params as { riser: number; going: number };
      return Math.max(1, Math.round(o.size.height / p.riser)) * p.going > o.size.depth + 1e-6;
    }
  }
}

/** A plan whose first stop has no opening wide enough to leave by contradicts its own route. */
function planRefusal(plan: SpatialPlan): Expectation['refusal'] {
  if (plan.units === null) return { reason: 'missing-scale', cites: [] };
  const start = plan.route.stops[0]?.room;
  const exits = plan.openings.filter((o) => o.rooms.includes(start ?? ''));
  const width = (o: (typeof exits)[number]) => measureOne({ kind: 'spatial-plan', plan }, { kind: 'clear-width', subjects: o.flank });
  return exits.length && exits.every((o) => width(o) + plan.toleranceM < plan.minClearWidthM) ? { reason: 'incompatible-constraints', cites: exits.map((o) => o.id) } : null;
}

export interface Observation {
  problems: Problem[];
  /** null where the subject is missing or the measurement has no meaning. */
  invariants: Record<string, number | null>;
  verdict: Expectation;
}
export function observe(input: FixtureInput, invariants: readonly FixtureInvariant[], requirements: readonly Requirement[]): Observation {
  const problems = inputProblems(input);
  const measured = Object.fromEntries(invariants.map((i) => {
    if (problems.length || (input.kind === 'spatial-plan' && input.plan.units === null && i.unit !== 'count')) return [i.id, null];
    try { return [i.id, measureOne(input, i)]; } catch (err) { if (!(err instanceof Unmeasurable)) throw err; problems.push(problem('missing-identity', i.id, err.message)); return [i.id, null]; }
  }));
  const refusal = input.kind === 'spatial-plan' && !problems.length ? planRefusal(input.plan) : null;
  if (refusal) return { problems, invariants: measured, verdict: { verdict: 'refuse', violated: [], refusal } };
  const violated: string[] = [];
  if (!problems.length) for (const r of requirements) {
    try { if (violates(input, r)) violated.push(r.id); } catch (err) { if (!(err instanceof Unmeasurable)) throw err; problems.push(problem('missing-identity', r.id, err.message)); }
  }
  return { problems, invariants: measured, verdict: { verdict: problems.length || violated.length ? 'reject' : 'accept', violated, refusal: null } };
}
