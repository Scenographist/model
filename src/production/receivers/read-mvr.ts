/** Reads MVR and GDTF archives: a small ZIP reader, a small XML reader, nested group transforms, patch, focus and fixture definitions. */
import { crc32, inflateRawSync } from 'node:zlib';
import { sha256 } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { Z_UP_MM, multiply, transform, transpose, type Mat3 } from '../../spatial/geometry/frames.ts';
import { item, type Definition, type Item, type Readback } from './contract.ts';
import { HERE } from './read-glb.ts';

const LIMIT = 64 * 1024 * 1024;
export function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const bad = (why: string): never => { throw new Refusal('MALFORMED_ZIP', why); };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Map<string, Uint8Array>();
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) bad('no end record');
  let at = v.getUint32(end + 16, true), total = 0;
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    if (at + 46 > bytes.length || v.getUint32(at, true) !== 0x02014b50) bad('the directory is damaged');
    const method = v.getUint16(at + 10, true), crc = v.getUint32(at + 16, true), packed = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true), nameLength = v.getUint16(at + 28, true), local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (/^\/|\\|(^|\/)\.\.(\/|$)/.test(name)) bad(`unsafe name ${name}`);
    if (out.has(name)) bad(`${name} is stored twice`);
    if ((total += size) > LIMIT) bad('the archive is too large');
    if (local + 30 > bytes.length || v.getUint32(local, true) !== 0x04034b50) bad(`${name} is damaged`);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true), raw = bytes.subarray(start, start + packed);
    if (method !== 0 && method !== 8) bad(`${name} uses compression ${method}`);
    let data: Uint8Array = raw;
    if (method === 8) try { data = inflateRawSync(raw, { maxOutputLength: LIMIT }); } catch { bad(`${name} does not unpack`); }
    if (data.length !== size || crc32(data) >>> 0 !== crc) bad(`${name} does not match its checksum`);
    out.set(name, data);
    at += 46 + nameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return out;
}

export interface Xml { readonly tag: string; readonly attrs: Readonly<Record<string, string>>; readonly children: Xml[]; text: string }
export function parseXml(source: string): Xml {
  const bad = (why: string): never => { throw new Refusal('MALFORMED_XML', why); };
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) bad('document types are refused');
  const plain = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e] ?? bad(`unknown entity ${e}`)));
  const root: Xml = { tag: '', attrs: {}, children: [], text: '' }, stack = [root], re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|([^<]+)/gy;
  let last = 0;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    last = re.lastIndex;
    const top = stack.at(-1)!;
    if (m[5] !== undefined) top.text += plain(m[5]);
    else if (m[2] !== undefined && m[1]) { if (top.tag !== m[2]) bad(`</${m[2]}> closes <${top.tag}>`); stack.pop(); }
    else if (m[2] !== undefined) {
      const el: Xml = { tag: m[2], attrs: Object.fromEntries([...m[3]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1]!, plain(a[2] ?? a[3]!)])), children: [], text: '' };
      top.children.push(el);
      if (!m[4]) stack.push(el);
    }
  }
  if (last !== source.length || stack.length !== 1 || root.children.length !== 1) bad('the document does not close');
  return root.children[0]!;
}
const child = (x: Xml | undefined, tag: string) => x?.children.find((c) => c.tag === tag);
const textOf = (x: Xml, tag: string) => child(x, tag)?.text.trim() || null;
const all = (x: Xml, tag: string): Xml[] => x.children.flatMap((c) => [...(c.tag === tag ? [c] : []), ...all(c, tag)]);

/** The digest covers description.xml, so repacking the same definition does not change it. */
export function readDefinition(bytes: Uint8Array): { name: string; id: string | null; definition: Definition; coneDeg: number | null; problems: string[] } {
  const xml = unzip(bytes).get('description.xml'), problems: string[] = [];
  if (!xml) throw new Refusal('MALFORMED_GDTF', 'no description.xml');
  const type = child(parseXml(new TextDecoder().decode(xml)), 'FixtureType');
  if (!type) throw new Refusal('MALFORMED_GDTF', 'no FixtureType');
  const names = (x: Xml): string[] => x.children.flatMap((c) => [...(c.attrs['Name'] ? [c.attrs['Name']] : []), ...names(c)]), geometries = names(child(type, 'Geometries') ?? { tag: '', attrs: {}, children: [], text: '' });
  const modes = all(type, 'DMXMode').map((m) => {
    const slots = new Map<string, string>();
    for (const c of all(m, 'DMXChannel')) for (const o of (c.attrs['Offset'] ?? '').split(',').filter(Boolean)) {
      const slot = `${c.attrs['DMXBreak'] ?? '1'}.${Number(o)}`;
      if (slots.has(slot)) problems.push(`mode ${m.attrs['Name']} uses channel ${slot} twice`);
      slots.set(slot, c.attrs['Geometry'] ?? '');
    }
    return { name: m.attrs['Name'] ?? '', footprint: slots.size, geometries: [...new Set([m.attrs['Geometry'] ?? '', ...slots.values()])] };
  });
  if (!modes.length) problems.push('no DMX mode');
  const beam = Number(all(type, 'Beam')[0]?.attrs['BeamAngle']);
  return { name: type.attrs['Name'] ?? '', id: type.attrs['FixtureTypeID'] ?? null, definition: { digest: sha256(xml), modes, geometries }, coneDeg: Number.isFinite(beam) ? beam : null, problems };
}
export function readGdtf(bytes: Uint8Array): Readback {
  const d = readDefinition(bytes);
  return { format: 'gdtf', by: { name: 'scenographist-model gdtf reader', ...HERE }, evidence: 'file', frame: Z_UP_MM, declaredUnit: 'm', fps: null, openings: [], files: [], problems: d.problems, items: [item({ id: d.id, name: d.name, definition: d.definition, light: d.coneDeg === null ? null : { type: 'spot', coneDeg: d.coneDeg } })] };
}

export interface MvrOptions {
  /** How a receiver places a nested fixture. `local-as-world` is the fault recorded for BlenderDMX 2.3.2. */
  readonly nesting?: 'compose' | 'local-as-world';
  /** `same-list`: a focus point is found only beside its fixture, as that receiver does. */
  readonly focusLookup?: 'anywhere' | 'same-list';
}
export function readMvr(bytes: Uint8Array, options: MvrOptions = {}): Readback {
  const files = unzip(bytes), main = files.get('GeneralSceneDescription.xml'), problems: string[] = [], items: Item[] = [], uuids = new Set<string>();
  if (!main) throw new Refusal('MALFORMED_MVR', 'no GeneralSceneDescription.xml at the root');
  const scene = parseXml(new TextDecoder().decode(main)), definitions = new Map([...files].filter(([n]) => n.endsWith('.gdtf')).map(([n, b]) => [n, readDefinition(b)]));
  type At = { linear: Mat3; origin: P3 };
  const IDENTITY: At = { linear: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], origin: [0, 0, 0] };
  const local = (x: Xml): At => {
    const text = textOf(x, 'Matrix');
    if (!text) return IDENTITY;
    const rows = [...text.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!.split(',').map(Number));
    if (rows.length !== 4 || rows.some((r) => r.length !== 3 || r.some((n) => !Number.isFinite(n)))) throw new Refusal('MALFORMED_MVR', `${x.attrs['name']} has a damaged matrix`);
    // The rows are where the object's own axes point, so they are the columns of the rotation.
    return { linear: transpose(rows.slice(0, 3) as unknown as Mat3), origin: rows[3]!.map((n) => n / 1000) as unknown as P3 };
  };
  const join = (a: At, b: At): At => ({ linear: multiply(a.linear, b.linear), origin: transform(a.linear, b.origin).map((n, k) => n + a.origin[k]!) as unknown as P3 });
  const focus = new Map<string, { origin: P3; list: Xml }>();
  const fixtures: { x: Xml; at: At; list: Xml; parent: string | null }[] = [], files_ = new Map<string, boolean>();
  const walk = (list: Xml, above: At, parent: string | null) => {
    for (const x of list.children) {
      const uuid = x.attrs['uuid'] ?? '', at = join(above, local(x));
      if (uuids.has(uuid)) problems.push(`uuid ${uuid} is used twice`);
      uuids.add(uuid);
      if (x.tag === 'FocusPoint') focus.set(uuid, { origin: at.origin, list });
      else if (x.tag === 'Fixture') fixtures.push({ x, at: options.nesting === 'local-as-world' ? local(x) : at, list, parent });
      const inner = child(x, 'ChildList');
      if (inner) walk(inner, at, uuid);
    }
  };
  for (const layer of all(scene, 'Layer')) { const list = child(layer, 'ChildList'); if (list) walk(list, local(layer), null); }
  for (const { x, at, list, parent } of fixtures) {
    const spec = textOf(x, 'GDTFSpec'), mode = textOf(x, 'GDTFMode') ?? '', def = spec ? definitions.get(spec) : undefined, target = focus.get(textOf(x, 'Focus') ?? ''), address = Number(child(child(x, 'Addresses'), 'Address')?.text);
    if (spec) files_.set(spec, !!def);
    const m = def?.definition.modes.find((d) => d.name === mode);
    if (def && !m) problems.push(`${x.attrs['name']}: mode "${mode}" is not in ${spec}`);
    items.push(item({
      id: x.attrs['uuid'] ?? null, name: x.attrs['name'] ?? '', parent, position: at.origin, axes: at.linear,
      focus: target && (options.focusLookup !== 'same-list' || target.list === list) ? target.origin : null,
      patch: Number.isInteger(address) && address > 0 ? { universe: Math.floor((address - 1) / 512) + 1, address: ((address - 1) % 512) + 1, mode, footprint: m?.footprint ?? null } : null,
      definition: def?.definition ?? null, light: def && def.coneDeg !== null ? { type: 'spot', coneDeg: def.coneDeg } : null,
    }));
  }
  for (const d of definitions.values()) problems.push(...d.problems);
  return { format: 'mvr', by: { name: 'scenographist-model mvr reader', ...HERE }, evidence: 'file', frame: Z_UP_MM, declaredUnit: 'mm', items, fps: null, openings: [], files: [...files_].map(([path, found]) => ({ path, found })), problems };
}
