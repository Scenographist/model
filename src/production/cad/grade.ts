/** Compares a record with what was authored, one aspect at a time. */
import type { P3 } from '../../spatial/geometry/exact.ts';
import { ASPECTS, type Aspect, type AspectGrade, type CadGrade, type CadRecord, type Expectation } from './contract.ts';

const far = (from: readonly P3[], to: readonly P3[]) => Math.max(0, ...from.map((p) => Math.min(...to.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))));
const matches = (a: readonly P3[], b: readonly P3[], tol: number) => a.length > 0 && b.length > 0 && far(a, b) <= tol && far(b, a) <= tol;
/** The same corners reflected through their own middle, along one axis. */
const reflected = (c: readonly P3[], axis: number): P3[] => { const v = c.map((p) => p[axis]!), mid = Math.min(...v) + Math.max(...v); return c.map((p) => p.map((x, i) => (i === axis ? mid - x : x)) as unknown as P3); };

export function gradeCad(want: Expectation, got: CadRecord): CadGrade {
  const found: Record<Aspect, string[]> = Object.fromEntries(ASPECTS.map((a) => [a, []])) as unknown as Record<Aspect, string[]>, checked = new Set<Aspect>(['reading', 'identity', 'names', 'solids', 'volume']);
  const say = (a: Aspect, text: string) => { checked.add(a); found[a].push(text); }, tol = want.tolerance;
  for (const p of got.problems) say('reading', p);
  const ids = got.parts.map((p) => p.id).filter(Boolean);
  for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) say('identity', `id "${id}" is used by more than one part`);
  let solids = 0;
  const known = new Set<unknown>();
  for (const w of want.parts) {
    const byId = got.parts.filter((p) => p.id === w.id);
    // A part that lost its id may still be found by shape, so that the loss is reported as a lost id and not as a lost part.
    const p = byId[0] ?? got.parts.find((x) => !known.has(x) && !want.parts.some((o) => o.id === x.id) && x.shape.volumeM3 !== null && Math.abs(x.shape.volumeM3 - w.volumeM3) <= tol.volumeRel * w.volumeM3 && (!w.corners || matches(x.shape.corners, w.corners, tol.lengthM)));
    if (!p) { say('identity', `${w.id} is missing`); say('solids', `${w.id} has no shape`); continue; }
    known.add(p);
    if (!byId.length) say('identity', p.id ? `${w.id} arrived as "${p.id}"` : `${w.id} arrived without an id`);
    if (p.name !== w.name) say('names', `${w.id}: "${w.name}" arrived as "${p.name}"`);
    if (w.className !== undefined) { checked.add('classes'); if (p.className !== w.className) say('classes', `${w.id}: ${w.className} arrived as ${p.className ?? 'no class'}`); }
    const { form, defect, volumeM3, corners, faces } = p.shape;
    if (form === 'none' || defect) say('solids', `${w.id}: ${defect ?? 'no shape'}`);
    else {
      solids++;
      if (w.solid === 'exact' && form === 'mesh') say('solids', `${w.id}: a mesh is not the exact solid that was asked for`);
      if (w.curvedFaces !== undefined && form !== 'mesh' && faces.curved !== w.curvedFaces) say('solids', `${w.id}: ${faces.curved} curved faces, ${w.curvedFaces} authored`);
    }
    if (volumeM3 === null) say('volume', `${w.id}: no volume may be claimed`);
    else if (Math.abs(volumeM3 - w.volumeM3) > tol.volumeRel * w.volumeM3) {
      const ratio = volumeM3 / w.volumeM3, scale = [1e9, 1e-9].find((s) => Math.abs(ratio / s - 1) <= tol.volumeRel);
      say('volume', scale ? `${w.id}: ${scale > 1 ? 'millimetres were read as metres' : 'metres were read as millimetres'}` : `${w.id}: ${volumeM3} m³, ${w.volumeM3} m³ authored`);
    }
    if (w.corners) {
      checked.add('placement');
      if (!matches(corners, w.corners, tol.lengthM)) {
        const flip = [0, 1, 2].find((a) => matches(corners, reflected(w.corners!, a), tol.lengthM));
        say('placement', flip === undefined ? `${w.id}: corners are ${corners.length ? `up to ${Math.max(far(corners, w.corners), far(w.corners, corners)).toPrecision(4)} m away` : 'missing'}` : `${w.id}: mirrored along ${'xyz'[flip]}`);
      }
    }
  }
  const pair = (rows: readonly object[]) => rows.map((r) => Object.values(r).join(' <- ')).sort();
  for (const [aspect, a, b] of [['openings', want.voids, got.voids], ['hierarchy', want.parents, got.parents]] as const) {
    if (!a.length && aspect === 'hierarchy') continue;
    if (a.length) checked.add(aspect);
    const [x, y] = [pair(a), pair(b)];
    for (const r of x.filter((s) => !y.includes(s))) say(aspect, `relation ${r} is missing`);
    for (const r of y.filter((s) => !x.includes(s))) say(aspect, `relation ${r} was not authored`);
  }
  if (want.site) {
    checked.add('site');
    const s = got.site, w = want.site;
    if (!s) say('site', 'no site datum');
    else {
      if (s.crs !== w.crs) say('site', `reference system ${s.crs}, ${w.crs} authored`);
      const off = Math.hypot(s.east - w.east, s.north - w.north, s.elevation - w.elevation), turn = Math.abs(((s.rotationDeg - w.rotationDeg + 540) % 360) - 180);
      if (off > tol.lengthM) say('site', `the datum is ${off.toPrecision(4)} m away`);
      if (turn > tol.angleDeg) say('site', `turned by ${turn.toPrecision(4)}°`);
      if (Math.abs(s.scale - w.scale) > 1e-9) say('site', `scale ${s.scale}, ${w.scale} authored`);
    }
  }
  if (got.healing) {
    checked.add('healing');
    const { maxShiftM, before, after } = got.healing;
    if (!(maxShiftM <= want.healingLimitM)) say('healing', `the repair moved geometry ${maxShiftM} m, ${want.healingLimitM} m is allowed`);
    if (before.solids !== after.solids || before.faces !== after.faces) say('healing', `the repair changed ${before.solids} solids and ${before.faces} faces into ${after.solids} and ${after.faces}`);
  }
  const aspects = Object.fromEntries(ASPECTS.map((a): [Aspect, AspectGrade] => [a, { status: found[a].length ? 'fail' : checked.has(a) ? 'pass' : 'not-checked', findings: found[a] }])) as unknown as CadGrade['aspects'];
  return {
    aspects, fidelity: solids === 0 ? 'none' : ASPECTS.some((a) => aspects[a].status === 'fail') ? 'partial' : 'full',
    notEstablished: ['receiving application accepts the file', 'an engineer approves it', 'fit for fabrication'],
  };
}
