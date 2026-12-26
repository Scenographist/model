/** Compares a readback with a frozen source, one field at a time. Objects match by id, or by a mapping the caller states; never by label. */
import { Refusal } from '../../core/refusal.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { SCENE, convertOrientation, frameChange, transform, type Mat3 } from '../../spatial/geometry/frames.ts';
import { FIELDS, type Comparison, type Field, type FieldStatus, type Item, type Motion, type Profile, type Readback, type Source } from './contract.ts';

const gap = (a: P3, b: P3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const far = (a: readonly P3[], b: readonly P3[]) => (b.length ? Math.max(...a.map((p) => Math.min(...b.map((q) => gap(p, q))))) : Infinity);
const spread = (a: readonly P3[], b: readonly P3[]) => Math.max(far(a, b), far(b, a));
const middle = (c: readonly P3[]): P3 => [0, 1, 2].map((k) => { const v = c.map((p) => p[k]!); return (Math.min(...v) + Math.max(...v)) / 2; }) as unknown as P3;
const diagonal = (c: readonly P3[]) => Math.max(...c.map((p) => gap(p, middle(c)))) * 2;
/** Keys in order, each at its own time and with a place. Only then is there one path to compare. */
const ordered = (m: Motion) => m.positions.length === m.times.length && m.times.every((t, k) => (k === 0 || t > m.times[k - 1]!));
/** Where a movement is at a time: straight between two keys, still outside them. */
const during = (m: Motion, t: number): P3 => {
  const k = m.times.findIndex((x) => x >= t);
  if (k <= 0) return m.positions[k === 0 ? 0 : m.positions.length - 1]!;
  const [a, b] = [m.times[k - 1]!, m.times[k]!], [p, q] = [m.positions[k - 1]!, m.positions[k]!];
  return p.map((x, i) => x + ((q[i]! - x) * (t - a)) / (b - a)) as unknown as P3;
};
/** Angle between two rotations: 2·asin(|A − B| / √8). Unlike acos of the trace, this keeps its digits near zero. */
export const angleBetween = (a: Mat3, b: Mat3) => (2 * Math.asin(Math.min(1, Math.hypot(...a.flatMap((r, i) => r.map((x, j) => x - b[i]![j]!))) / Math.SQRT2 / 2)) * 180) / Math.PI;
const metres = (x: number) => `${Number(x.toPrecision(4))} m`;
const FACTORS: readonly [number, string][] = [[1000, 'millimetres were read as metres'], [0.001, 'metres were read as millimetres'], [100, 'centimetres were read as metres'], [0.01, 'metres were read as centimetres'], [10, 'the unit is ten times too large'], [0.1, 'the unit is ten times too small']];

/** Every field that this object gives something to compare in. */
const carries = (s: Item): Field[] => {
  const has: [unknown, Field[]][] = [
    [s.name, ['names']], [s.parent, ['hierarchy']], [s.corners, ['units', 'placement', 'dimensions']], [s.position, ['units', 'placement']], [s.axes, ['placement']], [s.volumeM3, ['dimensions']],
    [s.className, ['classes']], [s.layer, ['layers']], [s.materials?.length, ['materials']], [s.materials?.some((m) => m.textures.length), ['textures']], [s.light, ['lights']], [s.camera, ['camera']],
    [s.motion, ['animation', 'timing']], [s.focus, ['focus']], [s.patch, ['patch']], [s.definition, ['definition']],
  ];
  return [...new Set(has.flatMap(([v, f]) => (v === null || v === undefined || v === '' || v === 0 || v === false ? [] : f)))];
};

export function compare(profile: Profile, source: Source, got: Readback, mapping: Readonly<Record<string, string>> = {}): Comparison {
  if (got.format !== profile.format) throw new Refusal('WRONG_PROFILE', `a ${got.format} readback was given to the ${profile.format} profile`);
  const ids = source.items.map((s) => s.id);
  if (ids.some((x) => !x) || new Set(ids).size !== ids.length) throw new Refusal('MALFORMED_SOURCE', 'every source object needs its own id');
  const found = Object.fromEntries(FIELDS.map((f) => [f, [] as string[]])) as Record<Field, string[]>, seen = new Set<Field>(), silent = new Set<Field>();
  const say = (f: Field, text: string) => { seen.add(f); found[f].push(text); };
  const check = (f: Field, ok: boolean, text: () => string) => { seen.add(f); if (!ok) found[f].push(text()); };
  const { axes } = frameChange(SCENE, got.frame), to = (p: P3) => transform(axes, p), tol = profile.tolerance;
  const idOf = (i: Item) => i.id ?? (Object.hasOwn(mapping, i.name) ? mapping[i.name]! : null);
  const matched = new Set<Item>(), slots = new Map<number, string>();
  const parentKnown = got.items.some((i) => i.parent !== null);

  for (const s of source.items) {
    const id = s.id!, hits = got.items.filter((i) => idOf(i) === id);
    hits.forEach((h) => matched.add(h));
    if (hits.length !== 1) {
      // What did not arrive kept nothing. A use that does not need ids must not pass on it.
      const why = hits.length ? `${id} arrived ${hits.length} times` : `${id} is missing`;
      for (const f of ['identity', ...carries(s)] as const) say(f, why);
      continue;
    }
    const g = hits[0]!;
    check('identity', g.id === id, () => `${id} was found by a stated mapping, not by its id`);
    check('names', g.name === s.name, () => `${id}: "${s.name}" arrived as "${g.name}"`);
    if (s.parent !== null) check('hierarchy', g.parent === s.parent, () => `${id}: parent ${s.parent} arrived as ${g.parent ?? 'none'}`);
    // A container that the format adds, such as a file's root assembly, is not a changed parent.
    else if (parentKnown) check('hierarchy', !ids.includes(g.parent), () => `${id}: arrived under ${g.parent}`);

    if (s.corners) {
      const want = s.corners.map(to);
      if (!g.corners?.length) { for (const f of ['placement', 'dimensions'] as const) say(f, `${id}: no shape arrived`); silent.add('units'); }
      else {
        const ratio = diagonal(g.corners) / diagonal(want), factor = FACTORS.find(([k]) => Math.abs(ratio / k - 1) < 0.01);
        check('units', !factor, () => `${id}: ${factor![1]}`);
        const shift = middle(g.corners).map((x, k) => x - middle(want)[k]!) as unknown as P3, off = spread(g.corners, want), shape = spread(g.corners, want.map((p) => p.map((x, k) => x + shift[k]!) as unknown as P3));
        // Shape and place are separate, unless a wrong turn hides which it is: then sorted distances from the middle decide.
        const reach = (c: readonly P3[]) => c.map((p) => gap(p, middle(c))).sort((a, b) => a - b), [a, b] = [reach(g.corners), reach(want)];
        check('dimensions', shape <= tol.lengthM || (a.length === b.length && a.every((x, k) => Math.abs(x - b[k]!) <= tol.lengthM) && s.axes !== null && g.axes !== null && angleBetween(g.axes, convertOrientation(s.axes, frameChange(SCENE, got.frame))) > tol.angleDeg), () => `${id}: the shape differs by ${metres(shape)}`);
        check('placement', off <= tol.lengthM, () => `${id}: ${metres(off)} out of place`);
      }
    } else if (s.position) {
      if (!g.position) { say('placement', `${id}: no position arrived`); silent.add('units'); }
      else {
        const want = to(s.position), d = gap(g.position, want), factor = FACTORS.find(([k]) => Math.hypot(...want) * Math.min(1, k) > tol.lengthM && gap(g.position!, want.map((x) => x * k) as unknown as P3) <= tol.lengthM * Math.max(1, k));
        check('units', !factor, () => `${id}: ${factor![1]}`);
        check('placement', d <= tol.lengthM, () => `${id}: ${metres(d)} out of place`);
      }
    }
    // Corners do not show every turn: a box turned by 180° has the same ones.
    if (s.axes && !g.axes) silent.add('placement');
    if (s.axes && g.axes) { const d = angleBetween(g.axes, convertOrientation(s.axes, frameChange(SCENE, got.frame))); check('placement', d <= tol.angleDeg, () => `${id}: turned by ${Number(d.toPrecision(4))}°`); }
    if (s.volumeM3 !== null) { if (g.volumeM3 === null) silent.add('dimensions'); else check('dimensions', Math.abs(g.volumeM3 / s.volumeM3 - 1) <= 1e-6, () => `${id}: ${g.volumeM3} m³, ${s.volumeM3} m³ in the source`); }

    if (s.className) check('classes', g.className === s.className, () => `${id}: ${s.className} arrived as ${g.className ?? 'no class'}`);
    if (s.layer) check('layers', g.layer === s.layer, () => `${id}: layer ${s.layer} arrived as ${g.layer ?? 'none'}`);
    for (const m of s.materials ?? []) {
      const h = g.materials?.find((x) => x.name === m.name);
      check('materials', !!h, () => `${id}: material "${m.name}" is missing`);
      for (const t of m.textures) check('textures', !!h?.textures.includes(t), () => `${id}: texture ${t} is missing`);
    }
    if (s.light) check('lights', !!g.light && g.light.type === s.light.type && (s.light.coneDeg === null || Math.abs((g.light.coneDeg ?? NaN) - s.light.coneDeg) <= tol.angleDeg), () => `${id}: ${s.light!.type} ${s.light!.coneDeg ?? ''}° arrived as ${g.light ? `${g.light.type} ${g.light.coneDeg ?? ''}°` : 'nothing'}`);
    if (s.camera) check('camera', !!g.camera && Math.abs(g.camera.focalMm - s.camera.focalMm) <= 1e-3 && Math.abs(g.camera.gateWidthMm - s.camera.gateWidthMm) <= 1e-3, () => `${id}: ${s.camera!.focalMm} mm on a ${s.camera!.gateWidthMm} mm gate arrived as ${g.camera ? `${g.camera.focalMm} mm on ${g.camera.gateWidthMm} mm` : 'nothing'}`);
    if (s.motion) {
      const m = s.motion, h = g.motion;
      if (!h) say('animation', `${id}: the movement is missing`);
      else {
        // Some applications write a key for every frame. That is the same movement when it starts, ends and lies the same.
        const baked = h.times.length > m.times.length, near = (a: number | undefined, b: number | undefined) => Math.abs((a ?? NaN) - (b ?? NaN)) < 1e-6;
        check('timing', ordered(h) && (baked ? near(h.times[0], m.times[0]) && near(h.times.at(-1), m.times.at(-1)) : h.times.length === m.times.length && h.times.every((t, k) => near(t, m.times[k]))), () => `${id}: keys at ${h.times.length > 8 ? `${h.times.slice(0, 3).join(', ')} … ${h.times.at(-1)}` : h.times.join(', ')} s, ${m.times.join(', ')} s in the source`);
        check('animation', ordered(h) && (baked ? [...h.times, ...m.times].every((t) => gap(during(h, t), to(during(m, t))) <= tol.lengthM) : h.positions.length === m.positions.length && h.positions.every((p, k) => gap(p, to(m.positions[k]!)) <= tol.lengthM)), () => `${id}: the path differs`);
      }
    }
    if (s.focus) check('focus', !!g.focus && gap(g.focus, to(s.focus)) <= tol.lengthM, () => `${id}: focus ${g.focus ? `${metres(gap(g.focus, to(s.focus!)))} away` : 'is missing'}`);
    if (s.patch) {
      const p = s.patch, h = g.patch;
      check('patch', !!h && h.universe === p.universe && h.address === p.address && h.mode === p.mode, () => `${id}: ${p.universe}.${p.address} "${p.mode}" arrived as ${h ? `${h.universe}.${h.address} "${h.mode}"` : 'nothing'}`);
      if (p.footprint !== null && h?.footprint === null) silent.add('patch');
      if (p.footprint !== null && h && h.footprint !== null) check('patch', h.footprint === p.footprint, () => `${id}: ${h.footprint} channels, ${p.footprint} in the source`);
    }
    if (s.definition) {
      const d = s.definition, h = g.definition;
      if (!h) say('definition', `${id}: no definition arrived`);
      else {
        check('definition', h.digest === d.digest, () => `${id}: the definition is not the same file`);
        for (const m of d.modes) { const n = h.modes.find((x) => x.name === m.name); check('definition', !!n && n.footprint === m.footprint, () => `${id}: mode "${m.name}" has ${n ? `${n.footprint} channels, ${m.footprint} in the source` : 'gone'}`); }
        for (const m of h.modes) for (const x of m.geometries) check('definition', h.geometries.includes(x), () => `${id}: mode "${m.name}" refers to geometry "${x}", which does not exist`);
      }
    }
  }
  // Two fixtures on one DMX address are wrong whatever the source says.
  for (const g of got.items) if (g.patch && g.patch.footprint !== null) {
    const start = (g.patch.universe - 1) * 512 + g.patch.address, name = idOf(g) ?? g.name;
    if (g.patch.address < 1 || g.patch.address + g.patch.footprint - 1 > 512) say('patch', `${name}: runs past the end of universe ${g.patch.universe}`);
    for (let k = start; k < start + g.patch.footprint; k++) { const other = slots.get(k); if (other !== undefined) { say('patch', `${name} and ${other} share address ${g.patch.universe}.${((k - 1) % 512) + 1}`); break; } slots.set(k, name); }
  }
  for (const o of source.openings) check('openings', got.openings.some((x) => x.host === o.host && x.opening === o.opening), () => `${o.opening} is not related to ${o.host}`);
  for (const o of got.openings) check('openings', source.openings.some((x) => x.host === o.host && x.opening === o.opening), () => `${o.opening} cuts ${o.host}, which was not authored`);
  if (source.fps !== null) { if (got.fps === null) silent.add('timing'); else check('timing', got.fps === source.fps, () => `${got.fps} frames a second, ${source.fps} in the source`); }
  for (const f of source.files) check('files', got.files.some((x) => x.path === f && x.found), () => `${f} did not travel with the file`);
  for (const f of got.files) check('files', f.found, () => `${f.path} is referred to and missing`);

  return {
    fields: Object.fromEntries(FIELDS.map((f) => {
      const status: FieldStatus = found[f].length ? (profile.fields[f] === 'unsupported' ? 'unsupported' : 'lost') : silent.has(f) ? 'not-measured' : seen.has(f) ? 'kept' : 'not-in-source';
      return [f, { status, findings: found[f] }];
    })) as unknown as Comparison['fields'],
    unmatched: got.items.filter((i) => !matched.has(i)).map((i) => i.id ?? `"${i.name}"`),
  };
}
