/**
 * Reads what IFC4 states about products: class, GlobalId, name, swept shape,
 * void relations, grouping and map conversion. Only rectangle and polyline
 * profiles swept straight are read. The volume of a host is its sweep minus the
 * openings that IfcRelVoidsElement relates to it, and nothing else.
 */
import { createHash } from 'node:crypto';
import { Refusal } from '../../core/refusal.ts';
import { orient2, q2, type P2, type P3 } from '../../spatial/geometry/exact.ts';
import { signedArea, requireSimple } from '../../spatial/geometry/polygon.ts';
import { GeometryError } from '../../spatial/geometry/contract.ts';
import { booleanVolumes, signedVolumeQ, type Mesh } from '../../spatial/geometry/mesh.ts';
import type { CadPart, CadRecord, Site } from './contract.ts';
import { bounded } from '../bounded.ts';
import { Model, flag, items, num, parsePart21, refId, text, type Value } from './part21.ts';
import { apply, axes, compose, type Axes } from './step.ts';

const PRODUCTS = ['IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCSLAB', 'IFCCOLUMN', 'IFCBEAM', 'IFCDOOR', 'IFCWINDOW', 'IFCSTAIR', 'IFCOPENINGELEMENT', 'IFCBUILDINGELEMENTPROXY'];

/** Ear clipping, which is enough for the small simple profiles read here. */
function triangulate(p: readonly P2[]): [number, number, number][] {
  const left = p.map((_, i) => i), out: [number, number, number][] = [], q = p.map(q2);
  while (left.length > 3) {
    const n = left.length, ear = left.findIndex((b, i) => {
      const a = left[(i + n - 1) % n]!, c = left[(i + 1) % n]!;
      return orient2(q[a]!, q[b]!, q[c]!) > 0 && left.every((x) => x === a || x === b || x === c || !(orient2(q[a]!, q[b]!, q[x]!) >= 0 && orient2(q[b]!, q[c]!, q[x]!) >= 0 && orient2(q[c]!, q[a]!, q[x]!) >= 0));
    });
    if (ear < 0) throw new Refusal('MALFORMED_PART21', 'a profile could not be triangulated');
    out.push([left[(ear + n - 1) % n]!, left[ear]!, left[(ear + 1) % n]!]);
    left.splice(ear, 1);
  }
  out.push([left[0]!, left[1]!, left[2]!]);
  return out;
}
function prism(ring: readonly P2[], height: number, at: Axes): Mesh {
  requireSimple(ring, 'profile');
  const p = signedArea(ring).sign() < 0 ? [...ring].reverse() : ring, n = p.length, caps = triangulate(p);
  return {
    vertices: [0, height].flatMap((z) => p.map(([x, y]): P3 => apply(at, [x, y, z]))),
    triangles: [...caps.map(([a, b, c]) => [a, c, b] as const), ...caps.map(([a, b, c]) => [a + n, b + n, c + n] as const), ...p.flatMap((_, i) => { const j = (i + 1) % n; return [[i, j, j + n], [i, j + n, i + n]] as const; })],
  };
}

/** Exact work on a larger profile takes minutes. */
const MAX_PROFILE_POINTS = 256;
/** Pairs of tetrahedra for all openings of one file: about 0.6 ms each, so 12 s. */
const MAX_PAIRS = 20_000;
const pieces = (b: Mesh) => 3 * (b.vertices.length / 2 - 2);
const apart = (a: Mesh, b: Mesh) => [0, 1, 2].some((k) => { const [p, q] = [a, b].map((x) => x.vertices.map((v) => v[k]!)) as [number[], number[]]; return Math.max(...p) <= Math.min(...q) || Math.max(...q) <= Math.min(...p); });

export const readIfc = (source: string): CadRecord => bounded('MALFORMED_PART21', source.length, () => read(source));
function read(source: string): CadRecord {
  const m = new Model(parsePart21(source)), problems: string[] = [];
  if (m.file.lacks.length) problems.push(`the header has no ${m.file.lacks.join(' and no ')}`);
  if (!m.file.schema.startsWith('IFC4')) problems.push(`schema ${m.file.schema} is not IFC4`);
  const unit = m.all('IFCSIUNIT').find((u) => flag(u.args[1]) === 'LENGTHUNIT'), prefix = unit && flag(unit.args[2]);
  const declaredUnit = !unit || flag(unit.args[3]) !== 'METRE' ? null : prefix === 'MILLI' ? 'mm' : prefix === null ? 'm' : null, k = declaredUnit === 'mm' ? 1e-3 : 1;
  if (!declaredUnit) problems.push('the length unit is missing or is neither metre nor millimetre');
  const triple = (v: Value | undefined, type: string): P3 | null => { if (!v) return null; const l = items(m.get(v, type).args[0]).map(num); return [l[0]!, l[1]!, l[2] ?? 0]; };
  const placed = (v: Value | undefined): Axes => { const a = m.get(v, 'IFCAXIS2PLACEMENT3D').args; return axes(triple(a[0], 'IFCCARTESIANPOINT')!, triple(a[1], 'IFCDIRECTION'), triple(a[2], 'IFCDIRECTION')); };
  const local = (v: Value | undefined, depth = 0): Axes => {
    const a = m.get(v, 'IFCLOCALPLACEMENT').args, own = placed(a[1]);
    if (depth > 64) throw new Refusal('MALFORMED_PART21', 'placements refer to each other');
    return a[0] ? compose(local(a[0], depth + 1), own) : own;
  };
  const sweep = (product: readonly Value[]): Mesh | string => {
    if (!product[6]) return 'no representation';
    const reps = items(m.get(product[6], 'IFCPRODUCTDEFINITIONSHAPE').args[2]).map((r) => m.get(r, 'IFCSHAPEREPRESENTATION')).filter((r) => r.args[1] === 'Body'), solids = reps.flatMap((r) => items(r.args[3]));
    if (solids.length !== 1) return `${solids.length} body items`;
    const s = m.get(solids[0]);
    if (s.type !== 'IFCEXTRUDEDAREASOLID') return `unsupported ${s.type}`;
    const profile = m.get(s.args[0]), dir = triple(s.args[2], 'IFCDIRECTION')!, depth = num(s.args[3]);
    if (Math.hypot(dir[0], dir[1]) > 1e-12 || dir[2] <= 0) return 'a slanted sweep';
    let ring: P2[];
    if (profile.type === 'IFCRECTANGLEPROFILEDEF') {
      const [x, y] = [num(profile.args[3]) / 2, num(profile.args[4]) / 2], c = profile.args[2] ? triple(m.get(profile.args[2], 'IFCAXIS2PLACEMENT2D').args[0], 'IFCCARTESIANPOINT')! : [0, 0, 0];
      if (profile.args[2] && m.get(profile.args[2]).args[1]) return 'a turned rectangle profile';
      ring = [[c[0] - x, c[1] - y], [c[0] + x, c[1] - y], [c[0] + x, c[1] + y], [c[0] - x, c[1] + y]] as P2[];
    } else if (profile.type === 'IFCARBITRARYCLOSEDPROFILEDEF') {
      const pts = items(m.get(profile.args[2], 'IFCPOLYLINE').args[0]).map((p) => triple(p, 'IFCCARTESIANPOINT')!).map((p): P2 => [p[0], p[1]]);
      ring = pts.slice(0, -1);
      if (ring.length > MAX_PROFILE_POINTS) return `a profile of ${ring.length} points`;
    } else return `unsupported ${profile.type}`;
    // Metres before anything is built, and the solid's own axes inside the product's.
    const at = compose(local(product[5]), s.args[1] ? placed(s.args[1]) : axes([0, 0, 0], null, null));
    try { return prism(ring.map(([x, y]): P2 => [x * k, y * k]), depth * k, { o: [at.o[0] * k, at.o[1] * k, at.o[2] * k], r: at.r }); } catch (error) { if (error instanceof GeometryError) return `an unusable profile: ${error.message}`; throw error; }
  };
  const products = PRODUCTS.flatMap((type) => m.all(type).map((p) => ({ type, id: p.id, guid: text(p.args[0]), name: text(p.args[2]), body: sweep(p.args) }))).sort((a, b) => a.id - b.id);
  const byId = new Map(products.map((p) => [p.id, p])), voids = m.all('IFCRELVOIDSELEMENT').map((r) => ({ host: byId.get(refId(r.args[4])!), opening: byId.get(refId(r.args[5])!) }));
  if (voids.some((v) => !v.host || v.opening?.type !== 'IFCOPENINGELEMENT')) problems.push('a void relation does not join a product to an opening');
  // Anything else that has a place and a shape is a product too.
  const others = new Map<string, number>(), known = new Set(products.map((p) => p.id)), typeOf = (v: Value | undefined) => { const id = v ? refId(v) : null; return id === null ? null : m.file.entities.get(id)?.parts[0]?.type; };
  for (const [id, e] of m.file.entities) { const { type, args } = e.parts[0]!; if (!known.has(id) && args.length > 6 && typeOf(args[5]) === 'IFCLOCALPLACEMENT' && typeOf(args[6]) === 'IFCPRODUCTDEFINITIONSHAPE') others.set(type, (others.get(type) ?? 0) + 1); }
  for (const [type, n] of others) problems.push(`${n} ${type} not read`);
  let pairs = MAX_PAIRS;
  const parts = products.map((p): CadPart => {
    const base = { id: p.guid, name: p.name, className: p.type };
    if (typeof p.body === 'string') return { ...base, shape: { form: 'none', volumeM3: null, defect: p.body, corners: [], faces: { planar: 0, curved: 0 } } };
    const holes = voids.filter((v) => v.host === p).map((v) => v.opening?.body).filter((b): b is Mesh => typeof b === 'object');
    // Boxes that do not meet need no exact answer. The rest is counted first, so that many openings cannot take hours.
    const body = p.body, met = holes.map((h, i) => holes.slice(i + 1).filter((g) => !apart(h, g))), cuts = holes.filter((h) => !apart(body, h));
    pairs -= cuts.reduce((n, h) => n + pieces(body) * pieces(h), 0) + holes.reduce((n, h, i) => n + met[i]!.reduce((m, g) => m + pieces(h) * pieces(g), 0), 0);
    let net = signedVolumeQ(body), defect: string | null = null;
    if (pairs < 0) defect = 'too many openings to cut exactly';
    else if (holes.some((h, i) => met[i]!.some((g) => booleanVolumes(h, g).intersection.sign() > 0))) defect = 'openings overlap each other';
    else for (const h of cuts) net = net.sub(booleanVolumes(body, h).intersection);
    return { ...base, shape: { form: 'swept', volumeM3: defect || !declaredUnit ? null : net.toNumber(), defect, corners: p.body.vertices, faces: { planar: p.body.vertices.length / 2 + 2, curved: 0 } } };
  });
  const guidOf = (v: Value | undefined) => { const e = m.get(v); return text(e.args[0]); };
  const parents = m.all('IFCRELASSIGNSTOGROUP').flatMap((r) => items(r.args[4]).map((c) => ({ child: guidOf(c), parent: guidOf(r.args[6]) })));
  const guids = [...m.file.entities.values()].flatMap((e) => (typeof e.parts[0]!.args[0] === 'string' && /^[0-3][0-9A-Za-z_$]{21}$/.test(e.parts[0]!.args[0] as string) && e.parts[0]!.args.length >= 4 ? [e.parts[0]!.args[0] as string] : []));
  const once = new Set<string>(), again = new Set<string>();
  for (const g of guids) (once.has(g) ? again : once).add(g);
  for (const g of again) problems.push(`GlobalId ${g} is used more than once`);
  const map = m.all('IFCMAPCONVERSION')[0];
  let site: Site | null = null;
  if (map) {
    const [cos, sin] = [num(map.args[5]), num(map.args[6])];
    site = { crs: text(m.get(map.args[1], 'IFCPROJECTEDCRS').args[0]), east: num(map.args[2]), north: num(map.args[3]), elevation: num(map.args[4]), rotationDeg: (Math.atan2(sin, cos) * 180) / Math.PI, scale: map.args[7] === null ? 1 : num(map.args[7]) };
  }
  return { reader: { name: 'model:ifc-swept', version: '1', mode: 'ran-here' }, inputSha256: createHash('sha256').update(source).digest('hex'), declaredUnit, parts, voids: voids.flatMap((v) => (v.host && v.opening ? [{ host: v.host.guid, opening: v.opening.guid }] : [])), parents, site, healing: null, problems };
}

/** IfcMapConversion: scale, turn anticlockwise, then move. Local axes are x, y in plan and z up. */
export function toMap(s: Site, [x, y, z]: P3): P3 {
  const t = (s.rotationDeg * Math.PI) / 180, c = Math.cos(t), n = Math.sin(t);
  return [s.east + s.scale * (c * x - n * y), s.north + s.scale * (n * x + c * y), s.elevation + s.scale * z];
}
