/**
 * Measures AP203/AP214 boundary solids from their own surfaces, with no kernel
 * and no triangles. Only planes, right cylinders, lines and circular arcs are
 * read; any other surface is reported, not approximated.
 *
 * Volume by the divergence theorem, V = ⅓ ∮ r·n dA, face by face:
 *   plane:    r₀·A, with A = ½∮ r×dr round its loops. A line gives ½ p×q. An
 *             arc through θ about c with axis n gives ½(c×(q−p) + R²θ n).
 *   cylinder: about c, r = c + zn + R·e(θ), so the face between two heights and
 *             two angles gives ±(R²HΔθ + c·RH∫e dθ).
 */
import { createHash } from 'node:crypto';
import { Refusal } from '../../core/refusal.ts';
import { transform, multiply, transpose, type Mat3 } from '../../spatial/geometry/frames.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import type { CadPart, CadRecord, Shape } from './contract.ts';
import { bounded, Budget } from '../bounded.ts';
import { Model, flag, items, num, parsePart21, refId, text, type Value } from './part21.ts';

const add = (a: P3, b: P3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: P3, k: number): P3 => [a[0] * k, a[1] * k, a[2] * k], dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (a: P3) => mul(a, 1 / Math.hypot(...a));
export interface Axes { readonly o: P3; /** Columns x, y, z. */ readonly r: Mat3 }
const columns = (x: P3, y: P3, z: P3): Mat3 => [[x[0], y[0], z[0]], [x[1], y[1], z[1]], [x[2], y[2], z[2]]];
const triple = (v: Value | undefined): P3 => { const l = items(v).map(num); return [l[0]!, l[1]!, l[2] ?? 0]; };

/** Axis placement: z as given, x made square to it. The same rule in STEP and IFC. */
export function axes(o: P3, z: P3 | null, x: P3 | null): Axes {
  const n = unit(z ?? [0, 0, 1]), hint: P3 = x ?? (Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]), u = unit(sub(hint, mul(n, dot(hint, n))));
  return { o, r: columns(u, cross(n, u), n) };
}
export const compose = (parent: Axes, child: Axes): Axes => ({ o: add(parent.o, transform(parent.r, child.o)), r: multiply(parent.r, child.r) });
export const inverse = (a: Axes): Axes => { const r = transpose(a.r); return { o: mul(transform(r, a.o), -1), r }; };
export const apply = (a: Axes, p: P3): P3 => add(a.o, transform(a.r, p));
const IDENTITY: Axes = { o: [0, 0, 0], r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };

interface Walk { readonly p: P3; readonly q: P3; readonly arc: { readonly c: P3; readonly n: P3; readonly R: number; readonly angle: number } | null }
interface Measured { readonly volume: number; readonly area: number; readonly corners: P3[]; readonly planar: number; readonly curved: number; readonly defect: string | null }

function measureShell(m: Model, shell: Value): Measured {
  const point = (v: Value | undefined) => triple(m.get(v, 'CARTESIAN_POINT').args[1]), dir = (v: Value | undefined) => triple(m.get(v, 'DIRECTION').args[1]);
  const placement = (v: Value | undefined) => { const a = m.get(v, 'AXIS2_PLACEMENT_3D').args; return axes(point(a[1]), a[2] ? dir(a[2]) : null, a[3] ? dir(a[3]) : null); };
  const axis = (a: Axes, k: 0 | 1 | 2): P3 => [a.r[0][k], a.r[1][k], a.r[2][k]];
  const uses = new Map<number, number[]>(), corners = new Map<string, P3>();
  let defect: string | null = null, volume = 0, area = 0, planar = 0, curved = 0;
  const vertex = (v: Value | undefined) => { const p = point(m.get(v, 'VERTEX_POINT').args[1]); corners.set(p.join(), p); return p; };
  const walk = (oriented: Value, forward: boolean): Walk => {
    const oe = m.get(oriented, 'ORIENTED_EDGE'), ec = m.get(oe.args[3], 'EDGE_CURVE'), along = (flag(oe.args[4]) === 'T') === forward;
    uses.set(ec.id, [...(uses.get(ec.id) ?? []), along ? 1 : -1]);
    const a = vertex(ec.args[1]), b = vertex(ec.args[2]), curve = m.get(ec.args[3]), same = flag(ec.args[4]) === 'T';
    if (curve.type === 'LINE') return along ? { p: a, q: b, arc: null } : { p: b, q: a, arc: null };
    if (curve.type !== 'CIRCLE') { defect ??= `unsupported curve ${curve.type}`; return { p: a, q: b, arc: null }; }
    const at = placement(curve.args[1]), R = num(curve.args[2]), n = mul(axis(at, 2), same ? 1 : -1), u = sub(a, at.o), w = sub(b, at.o);
    let angle = Math.atan2(dot(cross(u, w), n), dot(u, w));
    if (angle <= 1e-9) angle += 2 * Math.PI;
    return along ? { p: a, q: b, arc: { c: at.o, n, R, angle } } : { p: b, q: a, arc: { c: at.o, n: mul(n, -1), R, angle } };
  };
  for (const f of items(m.get(shell, 'CLOSED_SHELL').args[1])) {
    const face = m.get(f, 'ADVANCED_FACE'), surface = m.get(face.args[2]), same = flag(face.args[3]) === 'T';
    const loops = items(face.args[1]).map((b) => {
      const bound = m.get(b, 'FACE_OUTER_BOUND', 'FACE_BOUND'), forward = flag(bound.args[2]) === 'T', edges = items(m.get(bound.args[1], 'EDGE_LOOP').args[1]);
      const steps = (forward ? edges : [...edges].reverse()).map((e) => walk(e, forward));
      if (steps.some((s, i) => Math.hypot(...sub(s.q, steps[(i + 1) % steps.length]!.p)) > 1e-6)) defect ??= 'a face loop does not close';
      return steps;
    });
    if (surface.type === 'PLANE') {
      planar++;
      const at = placement(surface.args[1]), n = mul(axis(at, 2), same ? 1 : -1);
      let A: P3 = [0, 0, 0];
      for (const { p, q, arc } of loops.flat()) A = add(A, arc ? mul(add(cross(arc.c, sub(q, p)), mul(arc.n, arc.R * arc.R * arc.angle)), 0.5) : mul(cross(p, q), 0.5));
      if (loops.flat().some(({ p }) => Math.abs(dot(sub(p, at.o), n)) > 1e-6)) defect ??= 'an edge leaves the plane of its face';
      if (dot(A, n) <= 0) defect ??= 'a face points the wrong way';
      volume += dot(at.o, A) / 3;
      area += Math.hypot(...A);
    } else if (surface.type === 'CYLINDRICAL_SURFACE') {
      curved++;
      const at = placement(surface.args[1]), R = num(surface.args[2]), n = axis(at, 2), arcs = loops.flat().filter((s) => s.arc), z = (p: P3) => dot(sub(p, at.o), n);
      const heights = arcs.map((s) => z(s.p)), H = Math.max(...heights) - Math.min(...heights), low = arcs.filter((s) => Math.abs(z(s.p) - Math.min(...heights)) < 1e-6);
      const off = (p: P3) => Math.abs(Math.hypot(...sub(sub(p, at.o), mul(n, z(p)))) - R) > 1e-6;
      const straight = loops.flat().filter((s) => !s.arc);
      if (loops.length !== 1 || arcs.length !== 2 * low.length || !(H > 0) || arcs.some((s) => off(s.p) || Math.abs(z(s.p) - z(s.q)) > 1e-6) || straight.some((s) => off(s.p) || Math.abs(Math.abs(z(s.q) - z(s.p)) - H) > 1e-6)) { defect ??= 'a cylindrical face is not cut square'; continue; }
      const side = same ? 1 : -1;
      for (const { p, q, arc } of low) {
        // ∫e dθ round the arc, turning about n, is n × (chord) reversed: (p−q)×n / R up to the turning sense.
        const turn = dot(arc!.n, n) > 0 ? 1 : -1, chord = mul(sub(q, p), turn), e = mul(cross(chord, n), 1 / R);
        volume += (side * (R * R * H * arc!.angle + R * H * dot(at.o, e))) / 3;
        area += R * H * arc!.angle;
        // Seen from outside, an outward cylinder's lower edge turns with its axis.
        if (turn !== side) defect ??= 'a face points the wrong way';
      }
    } else { curved++; defect ??= `unsupported surface ${surface.type}`; }
  }
  for (const use of uses.values()) if (use.length !== 2) defect ??= use.length === 1 ? 'open shell' : 'non-manifold edge'; else if (use[0] === use[1]) defect ??= 'faces disagree about which side is out';
  if (!defect && volume <= 0) defect = 'inside out';
  return { volume, area, corners: [...corners.values()], planar, curved, defect };
}

const MAX_OCCURRENCES = 10_000;
const OTHER_SHAPES = ['BREP_WITH_VOIDS', 'FACETED_BREP', 'SHELL_BASED_SURFACE_MODEL', 'EXTRUDED_AREA_SOLID', 'REVOLVED_AREA_SOLID', 'CSG_SOLID', 'TESSELLATED_SOLID', 'TRIANGULATED_FACE_SET'];
export interface StepSolid extends CadPart { readonly areaM2: number }
/** One part per occurrence. A file without an assembly gives one part per solid, named by the solid. */
type StepRecord = CadRecord & { readonly parts: readonly StepSolid[] };
export const readStep = (source: string): StepRecord => bounded('MALFORMED_PART21', source.length, () => read(source));
function read(source: string): StepRecord {
  const m = new Model(parsePart21(source)), problems: string[] = [];
  const unit = m.all('SI_UNIT').find((u) => flag(u.args[1]) === 'METRE'), prefix = unit ? flag(unit.args[0]) : undefined;
  const declaredUnit = unit === undefined ? null : prefix === 'MILLI' ? 'mm' : prefix === null ? 'm' : null, k = declaredUnit === 'mm' ? 1e-3 : 1;
  if (m.file.lacks.length) problems.push(`the header has no ${m.file.lacks.join(' and no ')}`);
  if (!declaredUnit) problems.push('the length unit is missing or is neither metre nor millimetre');
  // A solid is measured once, however often it is used, and every copy of its corners counts.
  const measured = new Map<number, Measured>(), budget = new Budget('MALFORMED_PART21');
  const solid = (id: string, name: string, brep: number, at: Axes): StepSolid => {
    const s = measured.get(brep) ?? measureShell(m, m.get({ ref: brep }, 'MANIFOLD_SOLID_BREP').args[1]!), ok = s.defect === null && declaredUnit !== null;
    measured.set(brep, s); budget.take(s.corners.length, 'corners');
    const shape: Shape = { form: 'exact-solid', volumeM3: ok ? s.volume * k ** 3 : null, defect: s.defect, corners: s.corners.map((p) => mul(apply(at, p), k)), faces: { planar: s.planar, curved: s.curved } };
    return { id, name, className: null, shape, areaM2: s.area * k * k };
  };
  const place = (v: Value | undefined) => { const a = m.get(v, 'AXIS2_PLACEMENT_3D').args, t = (x: Value | undefined, type: string) => (x ? triple(m.get(x, type).args[1]) : null); return axes(t(a[1], 'CARTESIAN_POINT')!, t(a[2], 'DIRECTION'), t(a[3], 'DIRECTION')); };
  // product definition -> its shape representation -> the solids in it
  const shapeOf = new Map<number, number>();
  for (const s of m.all('SHAPE_DEFINITION_REPRESENTATION')) { const pd = refId(m.get(s.args[0], 'PRODUCT_DEFINITION_SHAPE').args[2]), rep = refId(s.args[1]); if (pd !== null && rep !== null) shapeOf.set(pd, rep); }
  const solidsIn = (pd: number) => { const rep = shapeOf.get(pd); return rep === undefined ? [] : items(m.get({ ref: rep }).args[1]).flatMap((v) => { const id = refId(v)!; return m.file.entities.get(id)?.parts[0]?.type === 'MANIFOLD_SOLID_BREP' ? [id] : []; }); };
  /** An assembly that uses each part twice at every level doubles with each one. */
  let visited = 0;
  const parts: StepSolid[] = [], parents: { child: string; parent: string }[] = [], uses = m.all('NEXT_ASSEMBLY_USAGE_OCCURRENCE');
  if (!uses.length) for (const b of m.all('MANIFOLD_SOLID_BREP')) parts.push(solid(text(b.args[0]), text(b.args[0]), b.id, IDENTITY));
  else {
    const moves = new Map<number, Axes>();
    for (const c of m.all('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION')) {
      const nauo = refId(m.get(c.args[1], 'PRODUCT_DEFINITION_SHAPE').args[2]), t = m.get(m.get(c.args[0], 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION').args[0], 'ITEM_DEFINED_TRANSFORMATION').args;
      if (nauo !== null) moves.set(nauo, compose(place(t[3]), inverse(place(t[2]))));
    }
    const children = new Set(uses.map((u) => refId(u.args[4]))), roots = [...new Set(uses.map((u) => refId(u.args[3])!))].filter((r) => !children.has(r));
    const below = new Map<number, (typeof uses)[number][]>(), reached = new Set<number>();
    for (const u of uses) { const pd = refId(u.args[3])!; below.set(pd, [...(below.get(pd) ?? []), u]); }
    const visit = (pd: number, at: Axes, parent: string, depth: number) => {
      if (++visited > MAX_OCCURRENCES) throw new Refusal('MALFORMED_PART21', `more than ${MAX_OCCURRENCES} occurrences`);
      if (depth > 64) { problems.push('the assembly refers to itself'); return; }
      for (const u of below.get(pd) ?? []) {
        reached.add(u.id);
        const id = text(u.args[0]), move = moves.get(u.id), child = refId(u.args[4])!;
        if (!move) problems.push(`${id} has no placement`);
        const here = compose(at, move ?? IDENTITY);
        parents.push({ child: id, parent });
        for (const b of solidsIn(child)) parts.push(solid(id, text(u.args[1]), b, here));
        visit(child, here, id, depth + 1);
      }
    };
    for (const r of roots) {
      const product = m.get(m.get(m.get({ ref: r }, 'PRODUCT_DEFINITION').args[2], 'PRODUCT_DEFINITION_FORMATION').args[2], 'PRODUCT').args, id = text(product[0]);
      for (const b of solidsIn(r)) parts.push(solid(id, text(product[1]), b, IDENTITY));
      visit(r, IDENTITY, id, 0);
    }
    if (uses.some((u) => !reached.has(u.id))) problems.push('the assembly refers to itself');
  }
  const lost = m.all('MANIFOLD_SOLID_BREP').filter((b) => !measured.has(b.id)).length;
  if (lost) problems.push(`${lost} solids are not linked to the assembly in a way this reader follows`);
  for (const other of OTHER_SHAPES) { const n = m.all(other).length; if (n) problems.push(`${n} ${other} not read`); }
  return { reader: { name: 'model:step-brep', version: '1', mode: 'ran-here' }, inputSha256: createHash('sha256').update(source).digest('hex'), declaredUnit, parts, voids: [], parents, site: null, healing: null, problems };
}
