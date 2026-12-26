/**
 * Reads text USD: units, up axis, sublayers, typed prims,
 * translate/rotateXYZ/scale stacks, cameras, spot lights and time samples.
 * Any other transform operation, a variant or a class is refused. References
 * and payloads are listed and not opened.
 */
import { Refusal } from '../../core/refusal.ts';
import { bounded, MAX_WORDS } from '../bounded.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { SCENE, Z_UP_M, multiply, transpose, rotationXYZ, transform, type Mat3 } from '../../spatial/geometry/frames.ts';
import { item, type Item, type Readback } from './contract.ts';
import { HERE } from './read-glb.ts';

const bad = (why: string): never => { throw new Refusal('MALFORMED_USDA', why); };
/** `line`: the token starts a new line. */
type Token = { k: 'str' | 'asset' | 'path' | 'num' | 'word' | 'mark'; v: string; line?: boolean };
type Value = string | number | Value[] | { asset: string } | { path: string } | Map<number, Value>;
interface Prim { type: string; name: string; meta: Map<string, Value>; attrs: Map<string, Value>; children: Prim[] }

function tokens(text: string): Token[] {
  const out: Token[] = [], re = /\s+|#[^\n]*|"""[\s\S]*?"""|"((?:[^"\\\n]|\\.)*)"|@([^@\n]*)@|<([^>\n]*)>|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?!\w)|([A-Za-z_][\w:.]*)|([(){}[\]=,:;])/gy;
  let last = 0, line = false;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    last = re.lastIndex;
    if (out.length > MAX_WORDS) bad(`more than ${MAX_WORDS} words`);
    const [all, s, a, p, n, w, x] = m, before = out.length;
    if (s !== undefined) { try { out.push({ k: 'str', v: JSON.parse(`"${s}"`) }); } catch { bad('a string has an unknown escape'); } }
    else if (all.startsWith('"""')) out.push({ k: 'str', v: all.slice(3, -3) });
    else if (a !== undefined) out.push({ k: 'asset', v: a });
    else if (p !== undefined) out.push({ k: 'path', v: p });
    else if (n !== undefined) out.push({ k: 'num', v: n });
    else if (w !== undefined) out.push({ k: 'word', v: w });
    else if (x !== undefined) out.push({ k: 'mark', v: x });
    if (out.length === before) line ||= all.includes('\n');
    else { if (line) out[before]!.line = true; line = false; }
  }
  if (last !== text.length) bad(`unreadable text at character ${last}`);
  return out;
}

export function parseUsda(text: string): { meta: Map<string, Value>; prims: Prim[] } {
  if (!text.startsWith('#usda 1.0')) bad('the header is not #usda 1.0');
  const t = tokens(text);
  let i = 0;
  const is = (v: string) => t[i]?.k === 'mark' && t[i]!.v === v;
  const eat = (v: string) => { if (!is(v)) bad(`expected ${v} and found ${t[i]?.v ?? 'the end'}`); i++; };
  const value = (): Value => {
    const x = t[i++] ?? bad('a value is missing');
    if (x.k === 'num') return Number(x.v);
    if (x.k === 'asset') { if (t[i]?.k === 'path') i++; return { asset: x.v }; }
    if (x.k === 'path') return { path: x.v };
    if (x.k !== 'mark') return x.v;
    if (x.v === '(' || x.v === '[') { const end = x.v === '(' ? ')' : ']', out: Value[] = []; while (!is(end)) { out.push(value()); if (!is(end)) eat(','); } i++; return out; }
    if (x.v === '{') { // time samples, or a dictionary whose entries are not needed
      const out = new Map<number, Value>();
      while (!is('}')) {
        if (t[i]?.k === 'num') { const k = Number(t[i++]!.v); eat(':'); out.set(k, value()); if (is(',')) i++; }
        else { while (!is('=')) if (++i >= t.length) bad('a dictionary is not closed'); i++; value(); }
      }
      i++;
      return out;
    }
    return bad(`unexpected ${x.v}`);
  };
  const metadata = () => {
    const out = new Map<string, Value>();
    if (!is('(')) return out;
    for (i++; !is(')');) { if (t[i]?.k === 'str') { i++; continue; } let key = ''; while (!is('=')) { key = t[i]?.v ?? bad('metadata is not closed'); i++; } i++; out.set(key, value()); }
    i++;
    return out;
  };
  /** OpenUSD refuses a property or prim that is followed by anything else on its line. */
  const ended = (what: string) => { if (i < t.length && !t[i]!.line) bad(`${what} has to end with its line`); };
  const prim = (): Prim => {
    const how = t[i++]!.v;
    if (how !== 'def' && how !== 'over') bad(`${how} is not supported`);
    const type = t[i]?.k === 'word' ? t[i++]!.v : '', name = t[i]?.k === 'str' ? t[i++]!.v : bad('a prim has no name'), meta = metadata(), attrs = new Map<string, Value>(), children: Prim[] = [];
    eat('{');
    while (!is('}')) {
      if (i >= t.length) bad(`prim ${name} is not closed`);
      if (['def', 'over', 'class', 'variantSet'].includes(t[i]!.v) && t[i]!.k === 'word') { children.push(prim()); continue; }
      // type words, then the attribute name; a value is optional
      let key = '';
      while (t[i]?.k === 'word' || is('[') || is(']')) { if (t[i]!.k === 'word') { if (key && key.includes(':') && !['custom', 'uniform', 'prepend'].includes(key)) break; key = t[i]!.v; } i++; }
      if (!key) bad(`unexpected ${t[i]?.v}`);
      if (is('=')) { i++; attrs.set(key, value()); }
      metadata();
      if (is(';')) i++;
      else ended(key);
    }
    i++;
    ended(name);
    return { type, name, meta, attrs, children };
  };
  const meta = metadata(), prims: Prim[] = [];
  while (i < t.length) prims.push(prim());
  return { meta, prims };
}

const list = (v: Value | undefined): Value[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const assets = (v: Value | undefined) => list(v).flatMap((x) => (typeof x === 'object' && 'asset' in x ? [x.asset] : []));
const tidy = (p: string) => p.replace(/^\.\//, '');

export const readUsda = (root: string, files: Readonly<Record<string, string>>, siblings: readonly string[] = []): Readback =>
  bounded('MALFORMED_USDA', Object.values(files).reduce((n, f) => n + f.length, 0), () => read(root, files, siblings));
const MAX_LAYERS = 64;
/** Prims that are read, or that hold nothing to place. */
const READ = new Set(['', 'Xform', 'Scope', 'Cube', 'Mesh', 'Camera', 'SphereLight', 'Material', 'Shader', 'NodeGraph']);
function read(root: string, files: Readonly<Record<string, string>>, siblings: readonly string[]): Readback {
  const found: { path: string; found: boolean }[] = [], layers: { prims: Prim[] }[] = [];
  const has = (path: string) => Object.hasOwn(files, path);
  let unit = NaN, up = 'Y', fps: number | null = null;
  const open = (path: string, first: boolean, depth = 0) => {
    if (depth > 16) bad('sublayers refer to each other');
    if (layers.length >= MAX_LAYERS) bad(`more than ${MAX_LAYERS} layers`);
    const layer = parseUsda(has(path) ? files[path]! : bad(`${path} is missing`)), m = (layer.meta.get('metersPerUnit') as number | undefined) ?? 0.01, axis = (layer.meta.get('upAxis') as string | undefined) ?? 'Y';
    if (typeof m !== 'number' || !(m > 0) || (axis !== 'Y' && axis !== 'Z')) bad(`${path} has no usable unit or up axis`);
    if (first) { unit = m; up = axis; fps = (layer.meta.get('timeCodesPerSecond') as number | undefined) ?? null; }
    else if (m !== unit || axis !== up) bad(`${path} uses ${m} m and ${axis} up; the root uses ${unit} m and ${up}. USD does not convert between them`);
    layers.push(layer);
    for (const s of assets(layer.meta.get('subLayers'))) { const p = tidy(s); found.push({ path: p, found: has(p) }); if (has(p)) open(p, false, depth + 1); }
  };
  open(root, true);
  // Layers are strongest first, so an opinion already held is kept.
  const merge = (into: Prim[], from: readonly Prim[]) => {
    const named = new Map(into.map((x) => [x.name, x]));
    for (const p of from) {
      const have = named.get(p.name);
      if (!have) { const copy: Prim = { ...p, attrs: new Map(p.attrs), meta: new Map(p.meta), children: [] }; into.push(copy); named.set(p.name, copy); merge(copy.children, p.children); continue; }
      if (!have.type) have.type = p.type;
      for (const [k, v] of p.attrs) if (!have.attrs.has(k)) have.attrs.set(k, v);
      for (const [k, v] of p.meta) if (!have.meta.has(k)) have.meta.set(k, v);
      merge(have.children, p.children);
    }
  };
  const tree: Prim[] = [], byPath = new Map<string, Prim>(), items: Item[] = [], rate = fps ?? 24;
  for (const l of layers) merge(tree, l.prims);
  const index = (p: Prim, at: string) => { byPath.set(at, p); for (const c of p.children) index(c, `${at}/${c.name}`); };
  tree.forEach((p) => index(p, `/${p.name}`));

  type Frame3 = { linear: Mat3; axes: Mat3; origin: P3 };
  const three = (v: Value | undefined, what: string): P3 => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number') ? (v as unknown as P3) : bad(`${what} is not three numbers`));
  /** Between two samples USD goes straight; outside them it holds the nearest one. */
  const sampled = (held: Map<number, Value>, t: number, what: string): Value | undefined => {
    if (held.has(t)) return held.get(t);
    const times = [...held.keys()].sort((a, b) => a - b), after = times.findIndex((x) => x > t);
    if (after <= 0) return held.get(after === 0 ? times[0]! : times.at(-1)!);
    const [a, b] = [times[after - 1]!, times[after]!], [p, q] = [three(held.get(a), what), three(held.get(b), what)];
    return p.map((x, k) => x + ((q[k]! - x) * (t - a)) / (b - a));
  };
  const local = (p: Prim, at?: number): Frame3 => {
    let linear: Mat3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], axes = linear, origin: P3 = [0, 0, 0];
    for (const op of [...list(p.attrs.get('xformOpOrder'))].reverse()) { // the last listed is applied first
      const held = p.attrs.get(String(op)) ?? p.attrs.get(`${String(op)}.timeSamples`), v = three(held instanceof Map ? sampled(held, at ?? Math.min(...held.keys()), String(op)) : held, String(op));
      if (op === 'xformOp:translate') origin = origin.map((x, k) => x + v[k]!) as unknown as P3;
      else if (op === 'xformOp:rotateXYZ') { const r = rotationXYZ(v); linear = multiply(r, linear); axes = multiply(r, axes); origin = transform(r, origin); }
      else if (op === 'xformOp:scale') { linear = linear.map((r, i) => r.map((x) => x * v[i]!)) as unknown as Mat3; origin = origin.map((x, k) => x * v[k]!) as unknown as P3; }
      else bad(`${String(op)} is not supported`);
    }
    return { linear, axes, origin };
  };
  const join = (a: Frame3, b: Frame3): Frame3 => ({ linear: multiply(a.linear, b.linear), axes: multiply(a.axes, b.axes), origin: transform(a.linear, b.origin).map((x, k) => x + a.origin[k]!) as unknown as P3 });
  const m = (p: P3) => p.map((x) => x * unit) as unknown as P3;
  const material = (p: Prim) => {
    const b = p.attrs.get('material:binding'), mat = b && typeof b === 'object' && 'path' in b ? byPath.get(b.path) : undefined;
    if (!b) return null;
    if (!mat) return [];
    const textures: string[] = [], look = (x: Prim) => { for (const v of x.attrs.values()) textures.push(...assets(v).map(tidy)); x.children.forEach(look); };
    look(mat);
    return [{ name: String(mat.attrs.get('scenographist:materialName') ?? mat.name), textures }];
  };
  const unread = new Set<string>(), skipped = new Map<string, number>();
  /** `carried` are the times at which something above moves, `aboveAt` is where it is then. */
  const walk = (p: Prim, above: Frame3, owner: string | null, carried: readonly number[] = [], aboveAt: (t: number) => Frame3 = () => above) => {
    if (p.meta.get('active') === 'false') return; // Switched off, with everything in it.
    for (const k of p.meta.keys()) for (const arc of ['references', 'payload', 'inherits', 'specializes']) if (k.endsWith(arc)) unread.add(`what ${arc} bring in`);
    for (const k of p.attrs.keys()) if (k.endsWith('.timeSamples') && k !== 'xformOp:translate.timeSamples') unread.add(`${k.slice(0, -12)} over time`);
    if (!READ.has(p.type)) skipped.set(p.type, (skipped.get(p.type) ?? 0) + 1);
    const w = join(above, local(p)), id = (p.attrs.get('scenographist:id') as string | undefined) ?? null, group = p.attrs.get('scenographist:groupFor') as string | undefined, num = (k: string) => { const v = p.attrs.get(k); return typeof v === 'number' ? v : null; };
    for (const v of [...p.attrs.values(), ...p.meta.values()]) for (const a of assets(v)) found.push({ path: tidy(a), found: siblings.includes(tidy(a)) || has(tidy(a)) });
    if (['Cube', 'Camera', 'SphereLight', 'Mesh'].includes(p.type) || id) {
      const s = (num('size') ?? 2) / 2, moving = p.attrs.get('xformOp:translate.timeSamples'), times = [...new Set([...carried, ...(moving instanceof Map ? moving.keys() : [])])].sort((a, b) => a - b);
      const focal = num('focalLength'), gate = num('horizontalAperture'), cone = num('inputs:shaping:cone:angle');
      const vertices = p.type === 'Cube' ? [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? s : -s, i & 2 ? s : -s, i & 4 ? s : -s] as const) : p.type === 'Mesh' ? list(p.attrs.get('points')).map((x) => three(x, 'a point')) : null;
      // A camera and a light look along their own −Z in every stage, so only the world around them is turned when Z is up.
      items.push(item({
        id, name: String(p.attrs.get('scenographist:name') ?? p.name), parent: owner, position: m(w.origin), axes: up === 'Z' && (p.type === 'Camera' || p.type === 'SphereLight') ? multiply(w.axes, transpose(Z_UP_M.axes)) : w.axes,
        corners: vertices ? vertices.map((c) => m(transform(w.linear, c).map((x, k) => x + w.origin[k]!) as unknown as P3)) : null,
        materials: material(p),
        // Focal length and aperture are in tenths of a scene unit.
        camera: p.type === 'Camera' && focal !== null && gate !== null ? { focalMm: Math.round(focal * unit * 1e8) / 1e6, gateWidthMm: Math.round(gate * unit * 1e8) / 1e6 } : null,
        light: p.type === 'SphereLight' ? { type: cone === null ? 'point' : 'spot', coneDeg: cone === null ? null : cone * 2 } : null,
        motion: times.length ? { times: times.map((x) => x / rate), positions: times.map((x) => m(join(aboveAt(x), local(p, x)).origin)) } : null,
      }));
    }
    const keys = [...p.attrs].flatMap(([k, v]) => (k.startsWith('xformOp:') && k.endsWith('.timeSamples') && v instanceof Map ? [...v.keys()] : []));
    for (const c of p.children) walk(c, w, group ?? id ?? owner, [...carried, ...keys], carried.length || keys.length ? (t) => join(aboveAt(t), local(p, t)) : () => w);
  };
  for (const p of tree) walk(p, { linear: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], origin: [0, 0, 0] }, null);
  // A group's own object sits inside the group: its parent is the group above.
  for (const [i, x] of items.entries()) if (x.parent === x.id && x.id) items[i] = { ...x, parent: null };
  return {
    format: 'usd', by: { name: 'scenographist-model usda reader', ...HERE }, evidence: 'file', frame: up === 'Z' ? Z_UP_M : SCENE, declaredUnit: `${unit} m`, items, fps,
    openings: [], files: [...new Map(found.map((f) => [f.path, f])).values()], problems: [], unread: [...unread, ...[...skipped].map(([type, n]) => `${n} ${type}`)],
  };
}
