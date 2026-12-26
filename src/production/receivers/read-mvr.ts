/** Reads MVR and GDTF archives: a small ZIP reader, a small XML reader, nested group transforms, patch, focus and fixture definitions. */
import { crc32, inflateRawSync } from 'node:zlib';
import { bounded, Budget } from '../bounded.ts';
import { sha256 } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { Z_UP_MM, multiply, transform, transpose, type Mat3 } from '../../spatial/geometry/frames.ts';
import { item, type Definition, type Item, type Readback } from './contract.ts';
import { HERE } from './read-glb.ts';

const LIMIT = 64 * 1024 * 1024;
/** What one file may unpack to, with every archive inside it: bytes, and XML elements. */
interface Room { bytes: number; readonly elements: Budget }
const room = (code: string): Room => ({ bytes: LIMIT, elements: new Budget(code) });
export const unzip = (bytes: Uint8Array, left: Room = room('MALFORMED_ZIP')): Map<string, Uint8Array> => bounded('MALFORMED_ZIP', bytes.length, () => entries(bytes, left));
function entries(bytes: Uint8Array, left: Room): Map<string, Uint8Array> {
  const bad = (why: string): never => { throw new Refusal('MALFORMED_ZIP', why); };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Map<string, Uint8Array>();
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) bad('no end record');
  let at = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    if (at + 46 > bytes.length || v.getUint32(at, true) !== 0x02014b50) bad('the directory is damaged');
    const method = v.getUint16(at + 10, true), crc = v.getUint32(at + 16, true), packed = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true), nameLength = v.getUint16(at + 28, true), local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (/^\/|\\|(^|\/)\.\.(\/|$)/.test(name)) bad(`unsafe name ${name}`);
    if (out.has(name)) bad(`${name} is stored twice`);
    if ((left.bytes -= size) < 0) bad('the archive is too large');
    if (local + 30 > bytes.length || v.getUint32(local, true) !== 0x04034b50) bad(`${name} is damaged`);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true), raw = bytes.subarray(start, start + packed);
    if (v.getUint16(at + 8, true) & 1) bad(`${name} is encrypted`);
    if (method !== 0 && method !== 8) bad(`${name} uses compression ${method}`);
    let data: Uint8Array = raw;
    if (method === 8) try { data = inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }); } catch { bad(`${name} does not unpack`); }
    if (data.length !== size || crc32(data) >>> 0 !== crc) bad(`${name} does not match its checksum`);
    out.set(name, data);
    at += 46 + nameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  if (at !== end) bad('the directory does not list what the archive holds');
  return out;
}

const ENTITIES = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);
export interface Xml { readonly tag: string; readonly attrs: Readonly<Record<string, string>>; readonly children: Xml[]; text: string }
export function parseXml(source: string, budget = new Budget('MALFORMED_XML')): Xml {
  const bad = (why: string): never => { throw new Refusal('MALFORMED_XML', why); };
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) bad('document types are refused');
  const plain = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES.get(e) ?? bad(`unknown entity ${e}`)));
  const root: Xml = { tag: '', attrs: {}, children: [], text: '' }, stack = [root], re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|([^<]+)|<!\[CDATA\[([\s\S]*?)\]\]>/gy;
  let last = 0;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    last = re.lastIndex;
    const top = stack.at(-1)!;
    if (m[5] !== undefined) top.text += plain(m[5]);
    else if (m[6] !== undefined) top.text += m[6];
    else if (m[2] !== undefined && m[1]) { if (top.tag !== m[2]) bad(`</${m[2]}> closes <${top.tag}>`); stack.pop(); }
    else if (m[2] !== undefined) {
      budget.take(1, 'elements');
      const pairs = [...m[3]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1]!, plain(a[2] ?? a[3]!)] as const);
      budget.take(pairs.length, 'attributes');
      if (new Set(pairs.map(([k]) => k)).size !== pairs.length) bad(`<${m[2]}> gives an attribute twice`);
      const el: Xml = { tag: m[2], attrs: Object.fromEntries(pairs), children: [], text: '' };
      top.children.push(el);
      if (!m[4]) stack.push(el);
    }
  }
  if (stack.length === 1 && root.text.trim()) bad('text stands outside the root');
  if (last !== source.length || stack.length !== 1 || root.children.length !== 1) bad('the document does not close');
  return root.children[0]!;
}
const child = (x: Xml | undefined, tag: string) => x?.children.find((c) => c.tag === tag);
const textOf = (x: Xml, tag: string) => child(x, tag)?.text.trim() || null;
const all = (x: Xml, tag: string, out: Xml[] = []): Xml[] => { for (const c of x.children) { if (c.tag === tag) out.push(c); all(c, tag, out); } return out; };
const listed = (x: Xml | undefined, list: string, tag: string): Xml[] => child(x, list)?.children.filter((c) => c.tag === tag) ?? [];

const utf8 = (bytes: Uint8Array, code: string): string => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Refusal(code, 'the text is not UTF-8'); } };

/** The digest covers description.xml, so repacking the same definition does not change it. */
interface FixtureFile { name: string; id: string | null; definition: Definition; coneDeg: number | null; problems: string[]; unread: string[] }
export const readDefinition = (bytes: Uint8Array, left: Room = room('MALFORMED_GDTF')): FixtureFile => bounded('MALFORMED_GDTF', bytes.length, () => definition(bytes, left));
function definition(bytes: Uint8Array, left: Room): FixtureFile {
  const xml = unzip(bytes, left).get('description.xml'), problems: string[] = [];
  if (!xml) throw new Refusal('MALFORMED_GDTF', 'no description.xml');
  const top = parseXml(utf8(xml, 'MALFORMED_GDTF'), left.elements), type = child(top, 'FixtureType'), unread: string[] = [];
  if (top.tag !== 'GDTF' || !/^1\.\d+$/.test(top.attrs['DataVersion'] ?? '')) throw new Refusal('MALFORMED_GDTF', `data version ${top.attrs['DataVersion']} is not 1.x`);
  if (!type) throw new Refusal('MALFORMED_GDTF', 'no FixtureType');
  const names = (x: Xml, out: string[] = []): string[] => { for (const c of x.children) { if (c.attrs['Name']) out.push(c.attrs['Name']); names(c, out); } return out; }, shapes = child(type, 'Geometries') ?? { tag: '', attrs: {}, children: [], text: '' }, geometries = names(shapes);
  // A referenced geometry is a template: its channels have relative addresses, and each reference places them (GDTF table 49 and 58).
  const references = all(type, 'GeometryReference'), templates = new Set(references.map((g) => g.attrs['Geometry'])), inTemplate = new Set(shapes.children.filter((g) => templates.has(g.attrs['Name'])).flatMap((g) => [g.attrs['Name']!, ...names(g)]));
  const offsets = (text: string) => { left.elements.take(text.length, 'offsets'); return text; };
  const modes = listed(type, 'DMXModes', 'DMXMode').map((m) => {
    const slots = new Map<string, string>(), used = new Set([m.attrs['Geometry'] ?? '']);
    for (const c of listed(m, 'DMXChannels', 'DMXChannel')) for (const o of offsets(c.attrs['Offset'] ?? '').split(',').map((x) => x.trim()).filter((x) => x && x !== 'None')) {
      // "None" is the standard's word for a channel without an address.
      if (!/^[1-9]\d{0,4}$/.test(o)) { problems.push(`mode ${m.attrs['Name']} has the offset "${o}"`); continue; }
      used.add(c.attrs['Geometry'] ?? '');
      if (c.attrs['DMXBreak'] === 'Overwrite' || inTemplate.has(c.attrs['Geometry'] ?? '')) continue;
      const slot = `${c.attrs['DMXBreak'] ?? '1'}.${Number(o)}`;
      if (slots.has(slot)) problems.push(`mode ${m.attrs['Name']} uses channel ${slot} twice`);
      slots.set(slot, c.attrs['Geometry'] ?? '');
    }
    return { name: m.attrs['Name'] ?? '', footprint: slots.size, geometries: [...used] };
  });
  if (!modes.length) problems.push('no DMX mode');
  // GDTF tables 3 and 4: these have no default and are not marked optional. BlenderDMX 2.3.2 stops at a file without a short name.
  const lacks = [...['Name', 'ShortName', 'LongName', 'Manufacturer', 'Description', 'FixtureTypeID'].filter((a) => type.attrs[a] === undefined), ...['AttributeDefinitions', 'Geometries', 'DMXModes'].filter((c) => !child(type, c))];
  if (lacks.length) problems.push(`the fixture type has no ${lacks.join(', ')}`);
  if (references.length) unread.push('geometry references: their channels are not in the footprint');
  // The standard's default when a beam does not state its angle.
  const first = all(type, 'Beam')[0], beam = first ? Number(first.attrs['BeamAngle'] ?? 25) : NaN;
  if (first && !(beam > 0 && beam <= 180)) problems.push(`the beam angle "${first.attrs['BeamAngle']}" is not an angle`);
  return { name: type.attrs['Name'] ?? '', id: type.attrs['FixtureTypeID'] ?? null, definition: { digest: sha256(xml), modes, geometries }, coneDeg: Number.isFinite(beam) ? beam : null, problems, unread };
}
export function readGdtf(bytes: Uint8Array): Readback {
  const d = readDefinition(bytes);
  return { format: 'gdtf', by: { name: 'scenographist-model gdtf reader', ...HERE }, evidence: 'file', frame: Z_UP_MM, declaredUnit: 'm', fps: null, openings: [], files: [], problems: d.problems, unread: d.unread, items: [item({ id: d.id, name: d.name, definition: d.definition, light: d.coneDeg === null ? null : { type: 'spot', coneDeg: d.coneDeg } })] };
}

export interface MvrOptions {
  /** How a receiver places a nested fixture. `local-as-world` is the fault recorded for BlenderDMX 2.3.2. */
  readonly nesting?: 'compose' | 'local-as-world';
  /** `same-list`: a focus point is found only beside its fixture, as that receiver does. */
  readonly focusLookup?: 'anywhere' | 'same-list';
}
export const readMvr = (bytes: Uint8Array, options: MvrOptions = {}): Readback => bounded('MALFORMED_MVR', bytes.length, () => scene(bytes, options));
/** MVR 1.6, table 51: an absolute address, or `Universe.Address`. */
function addressOf(text: string): { universe: number; address: number } | null {
  const pair = /^([1-9]\d{0,5})\.(\d{1,3})$/.exec(text), n = /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null;
  if (pair) { const address = Number(pair[2]); return address >= 1 && address <= 512 ? { universe: Number(pair[1]), address } : null; }
  return n === null ? null : { universe: Math.floor((n - 1) / 512) + 1, address: ((n - 1) % 512) + 1 };
}
/** What this reader takes from a fixture. */
const TAKEN = ['Matrix', 'GDTFSpec', 'GDTFMode', 'Focus', 'Addresses', 'ChildList'];
const OBJECTS = ['SceneObject', 'Support', 'Truss', 'VideoScreen', 'Projector'];
function scene(bytes: Uint8Array, options: MvrOptions): Readback {
  const left = room('MALFORMED_MVR'), files = unzip(bytes, left), main = files.get('GeneralSceneDescription.xml'), problems: string[] = [], items: Item[] = [], uuids = new Set<string>();
  if (!main) throw new Refusal('MALFORMED_MVR', 'no GeneralSceneDescription.xml at the root');
  const root = parseXml(utf8(main, 'MALFORMED_MVR'), left.elements), version = `${root.attrs['verMajor']}.${root.attrs['verMinor']}`, skipped = new Map<string, number>(), unread = new Set<string>();
  if (root.tag !== 'GeneralSceneDescription' || !/^1\.\d+$/.test(version)) throw new Refusal('MALFORMED_MVR', `version ${version} is not 1.x`);
  if (new Set([...files.keys()].map((f) => f.toLowerCase())).size !== files.size) problems.push('two file names differ only by case');
  const definitions = new Map([...files].filter(([n]) => /\.gdtf$/i.test(n)).map(([n, b]) => [n, readDefinition(b, left)]));
  if (child(child(root, 'Scene'), 'AUXData')) unread.add('AUXData');
  type At = { linear: Mat3; origin: P3 };
  const IDENTITY: At = { linear: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], origin: [0, 0, 0] };
  const local = (x: Xml): At => {
    const text = textOf(x, 'Matrix');
    if (!text) return IDENTITY;
    const rows = [...text.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!.split(',').map((n) => (n.trim() ? Number(n) : NaN)));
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
      if (!uuid) problems.push(`${x.tag} "${x.attrs['name'] ?? ''}" has no uuid`);
      else if (uuids.has(uuid)) problems.push(`uuid ${uuid} is used twice`);
      uuids.add(uuid);
      if (x.tag === 'FocusPoint') focus.set(uuid, { origin: at.origin, list });
      else if (x.tag === 'Fixture') fixtures.push({ x, at: options.nesting === 'local-as-world' ? local(x) : at, list, parent });
      else if (OBJECTS.includes(x.tag)) skipped.set(x.tag, (skipped.get(x.tag) ?? 0) + 1);
      else if (x.tag !== 'GroupObject') problems.push(`<${x.tag}> has no place in a child list`);
      const inner = child(x, 'ChildList');
      if (inner) walk(inner, at, uuid);
    }
  };
  for (const layer of all(root, 'Layer')) {
    const list = child(layer, 'ChildList'), at = local(layer);
    // Table 17: a layer may only be raised.
    if (at.origin[0] !== 0 || at.origin[1] !== 0 || at.linear.some((r, i) => r.some((n, k) => n !== (i === k ? 1 : 0)))) problems.push(`layer ${layer.attrs['name'] ?? ''} is turned, scaled or moved sideways`);
    if (list) walk(list, at, null);
  }
  for (const { x, at, list, parent } of fixtures) {
    const spec = textOf(x, 'GDTFSpec'), mode = textOf(x, 'GDTFMode') ?? '', def = spec ? definitions.get(spec) : undefined, target = focus.get(textOf(x, 'Focus') ?? ''), addresses = listed(x, 'Addresses', 'Address').sort((a, b) => Number(a.attrs['break'] ?? 0) - Number(b.attrs['break'] ?? 0)), aim = textOf(x, 'Focus'), stated = addresses[0]?.text.trim(), address = stated ? addressOf(stated) : null;
    if (stated !== undefined && !address) problems.push(`${x.attrs['name']}: "${stated}" is not a DMX address`);
    for (const c of x.children) if (!TAKEN.includes(c.tag) && (c.children.length || c.text.trim())) unread.add(`${c.tag} of fixtures`);
    if (listed(x, 'Addresses', 'Network').length) unread.add('network addresses');
    if (aim && !target) problems.push(`${x.attrs['name']}: its focus point ${aim} does not exist`);
    if (addresses.length > 1) unread.add('DMX breaks after the first');
    if (spec && !mode) problems.push(`${x.attrs['name']}: no GDTFMode for ${spec}`);
    if (spec) files_.set(spec, !!def);
    const m = def?.definition.modes.find((d) => d.name === mode);
    if (def && mode && !m) problems.push(`${x.attrs['name']}: mode "${mode}" is not in ${spec}`);
    items.push(item({
      id: x.attrs['uuid'] ?? null, name: x.attrs['name'] ?? '', parent, position: at.origin, axes: at.linear,
      focus: target && (options.focusLookup !== 'same-list' || target.list === list) ? target.origin : null,
      patch: address ? { ...address, mode, footprint: m?.footprint ?? null } : null,
      definition: def?.definition ?? null, light: def && def.coneDeg !== null ? { type: 'spot', coneDeg: def.coneDeg } : null,
    }));
  }
  for (const d of definitions.values()) { problems.push(...d.problems); for (const u of d.unread) unread.add(u); }
  for (const [tag, n] of skipped) unread.add(`${n} ${tag}`);
  return { format: 'mvr', by: { name: 'scenographist-model mvr reader', ...HERE }, evidence: 'file', frame: Z_UP_MM, declaredUnit: 'mm', items, fps: null, openings: [], files: [...files_].map(([path, found]) => ({ path, found })), problems, unread: [...unread] };
}
