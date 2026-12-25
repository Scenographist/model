// Files from outside: what the official text of MVR 1.6 and GDTF 1.2 asks for, files built to exhaust a reader, and damaged copies.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readIfc } from '../../../src/production/cad/ifc.ts';
import { readStep } from '../../../src/production/cad/step.ts';
import { PROFILES } from '../../../src/production/receivers/profiles.ts';
import { qualify } from '../../../src/production/receivers/qualify.ts';
import type { Readback } from '../../../src/production/receivers/contract.ts';
import { readDxf } from '../../../src/production/receivers/read-dxf.ts';
import { readGlb } from '../../../src/production/receivers/read-glb.ts';
import { parseXml, readGdtf, readMvr } from '../../../src/production/receivers/read-mvr.ts';
import { readUsda } from '../../../src/production/receivers/read-usda.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { Step, wallIfc } from '../cad/support.ts';
import { MVR_SOURCE, description, dxf, glb, mvr, usd, zip } from './support.ts';

const definition = (edit: (s: string) => string) => readGdtf(zip({ 'description.xml': edit(description()) }));
const fixture = (inside: string, attrs = 'uuid="F"') => `<Fixture name="Spot" ${attrs}>${inside}</Fixture>`;
const rig = (list: string, o: { version?: string; layer?: string; files?: Record<string, string | Uint8Array> } = {}) => zip({ 'GeneralSceneDescription.xml': `<GeneralSceneDescription ${o.version ?? 'verMajor="1" verMinor="6"'}><Scene><Layers><Layer name="L" uuid="L">${o.layer ?? ''}<ChildList>${list}</ChildList></Layer></Layers></Scene></GeneralSceneDescription>`, ...o.files });
const address = (...a: string[]) => `<Addresses>${a.map((x, i) => `<Address break="${i}">${x}</Address>`).join('')}</Addresses>`;
const patch = (text: string) => { const r = readMvr(rig(fixture(address(text)))); return [r.items[0]!.patch && [r.items[0]!.patch.universe, r.items[0]!.patch.address], r.problems]; };
const bad = (code: string, run: () => unknown, why?: RegExp) => assert.throws(run, (e: Error & { code?: string }) => e instanceof Refusal && e.code === code && (!why || why.test(e.message)), why?.source);

/** Replaces the JSON of a GLB and keeps its data. */
function withJson(edit: (json: any) => void, bytes = glb()): Uint8Array {
  const v = new DataView(bytes.buffer, bytes.byteOffset), n = v.getUint32(12, true), json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + n)));
  edit(json);
  const text = new TextEncoder().encode(JSON.stringify(json)), size = Math.ceil(text.length / 4) * 4, out = new Uint8Array(20 + size + bytes.length - 20 - n).fill(0x20), o = new DataView(out.buffer);
  out.set(bytes.subarray(0, 12)); o.setUint32(8, out.length, true); o.setUint32(12, size, true); o.setUint32(16, 0x4e4f534a, true); out.set(text, 20); out.set(bytes.subarray(20 + n), 20 + size);
  return out;
}

test('MVR 1.6, table 51: both address forms, and nothing else', () => {
  assert.deepEqual(patch('45'), [[1, 45], []]); assert.deepEqual(patch('513'), [[2, 1], []]);
  assert.deepEqual(patch('1.45'), [[1, 45], []]); assert.deepEqual(patch('3.512'), [[3, 512], []]);
  for (const wrong of ['0', '-1', '1.513', '1.0', '0.5', '1,45', '1e3', 'x']) assert.deepEqual(patch(wrong), [null, [`Spot: "${wrong}" is not a DMX address`]]);
  assert.deepEqual(readMvr(rig(fixture(address('1', '600')))).unread, ['DMX breaks after the first']);
});

test('MVR 1.6: version, layer, identity, mode and names', () => {
  bad('MALFORMED_MVR', () => readMvr(rig('', { version: '' })), /version undefined/); bad('MALFORMED_MVR', () => readMvr(rig('', { version: 'verMajor="2" verMinor="0"' })), /2\.0 is not 1\.x/);
  const layer = (m: string) => readMvr(rig('', { layer: `<Matrix>${m}</Matrix>` })).problems;
  assert.deepEqual(layer('{1,0,0}{0,1,0}{0,0,1}{0,0,2500}'), [], 'a layer may be raised');
  assert.match(layer('{1,0,0}{0,1,0}{0,0,1}{10,0,0}')[0]!, /sideways/); assert.match(layer('{0,1,0}{-1,0,0}{0,0,1}{0,0,0}')[0]!, /turned/);
  assert.match(readMvr(rig(fixture('', ''))).problems[0]!, /has no uuid/);
  assert.match(readMvr(rig(fixture('<GDTFSpec>a.gdtf</GDTFSpec>'))).problems[0]!, /no GDTFMode for a\.gdtf/);
  assert.match(readMvr(rig('', { files: { 'a.png': 'x', 'A.png': 'y' } })).problems[0]!, /only by case/);
  assert.match(readMvr(rig('<Chair uuid="C"/>')).problems[0]!, /<Chair> has no place/);
});

test('what is valid and not read is named, and the report repeats it', () => {
  const r = readMvr(rig('<Truss uuid="T1"/><Truss uuid="T2"/><VideoScreen uuid="V"/>'));
  assert.deepEqual([r.items, r.problems, r.unread], [[], [], ['2 Truss', '1 VideoScreen']]);
  const report = qualify(PROFILES.mvr, { source: MVR_SOURCE, use: 'lighting-rig', writer: 'fixture', target: { name: 'BlenderDMX', version: '2.3.2' }, file: r });
  assert.deepEqual(report.unread, r.unread);
  assert.deepEqual(readGlb(withJson((j) => { j.skins = [{ joints: [0] }]; j.extensionsUsed = ['KHR_materials_clearcoat']; j.animations[0].channels.push({ sampler: 0, target: { node: 4, path: 'rotation' } }); })).unread, ['skins', 'extension KHR_materials_clearcoat', 'rotation keys']);
});

test('GDTF 1.2: "None" is no channel, a beam without an angle has 25°, repeated geometry is named', () => {
  const one = (r: Readback) => r.items[0]!.definition!.modes[0]!.footprint;
  const before = one(definition((s) => s)), without = definition((s) => s.replace(/Offset="1"/, 'Offset="None"'));
  assert.deepEqual([one(without), without.problems], [before - 1, []]);
  assert.match(definition((s) => s.replace(/Offset="1"/, 'Offset="1.5"')).problems[0]!, /offset "1\.5"/);
  const silent = definition((s) => s.replace(/<\/Geometries>/, '<Beam Name="B2"/></Geometries>').replace(/ BeamAngle="[^"]*"/g, ''));
  assert.equal(silent.items[0]!.light!.coneDeg, 25);
  assert.match(definition((s) => s.replace('</Geometries>', '<GeometryReference Name="P" Geometry="Head"/></Geometries>')).unread![0]!, /geometry references/);
  bad('MALFORMED_GDTF', () => definition((s) => s.replace(/DataVersion="1\.\d"/, 'DataVersion="2.0"')), /2\.0 is not 1\.x/);
});

test('text and archives: not UTF-8, encrypted, an attribute twice, text outside the root', () => {
  bad('MALFORMED_MVR', () => readMvr(zip({ 'GeneralSceneDescription.xml': new Uint8Array([0x3c, 0xff, 0x3e]) })), /UTF-8/);
  const locked = rig(''), v = new DataView(locked.buffer, locked.byteOffset), at = v.getUint32(locked.length - 6, true);
  v.setUint16(at + 8, 1, true); bad('MALFORMED_ZIP', () => readMvr(locked), /encrypted/);
  bad('MALFORMED_XML', () => parseXml('<a b="1" b="2"/>'), /twice/); bad('MALFORMED_XML', () => parseXml('<a/>x'), /outside/);
  bad('MALFORMED_XML', () => parseXml('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>'), /refused/);
});

test('missing references and unsupported features are refused, not skipped', () => {
  bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.extensionsRequired = ['KHR_draco_mesh_compression']; })), /needs the extension KHR_draco/);
  bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.nodes[1].mesh = 9; })), /does not exist/); bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.nodes[3].camera = 4; })), /does not exist/);
  bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.animations[0].channels[0].sampler = 7; }))); bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.asset = { version: '1.0' }; })), /not 2\.0/);
  bad('MALFORMED_DXF', () => readDxf('AutoCAD Binary DXF\r\n\u001a\0'), /binary/);
  const files = usd(); bad('MALFORMED_USDA', () => readUsda('toString', files), /toString is missing/);
  bad('MALFORMED_USDA', () => readUsda('root.usda', { ...files, 'root.usda': files['root.usda']!.replace(/metersPerUnit = [\d.]+/, 'metersPerUnit = 0') }), /no usable unit/);
});

test('small files that ask for a lot are refused quickly', () => {
  const started = performance.now(), code = 'MALFORMED_GLB';
  bad(code, () => readGlb(withJson((j) => { j.bufferViews[0].byteStride = 0; j.accessors[0].count = 4e9; })), /expands/); bad(code, () => readGlb(withJson((j) => { j.bufferViews[0].byteStride = 0; j.accessors[0].count = 1000; })), /layout/);
  bad(code, () => readGlb(withJson((j) => { j.nodes[1].mesh = 1; for (let i = 0; i < 100_000; i++) j.nodes.push({ mesh: 1 }); })), /expands/);
  // 40 000 faces that never close: one check per face, not one per face and edge.
  const face = (i: number) => [0, '3DFACE', 8, 'A', ...[0, 1, 2, 3].flatMap((n) => [10 + n, i + (n & 1), 20 + n, n >> 1, 30 + n, i])].join('\n');
  assert.ok(readDxf([0, 'SECTION', 2, 'ENTITIES', ...Array.from({ length: 40_000 }, (_, i) => face(i)), 0, 'ENDSEC', 0, 'EOF'].join('\n')).problems.some((p) => /gap/.test(p)));
  // Every layer names the next one twice: 2^16 readings without a limit.
  const layers = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`l${i}.usda`, `#usda 1.0\n(subLayers = [${i < 15 ? `@./l${i + 1}.usda@, @./l${i + 1}.usda@` : ''}])\n`]));
  bad('MALFORMED_USDA', () => readUsda('l0.usda', layers), /more than 64 layers/);
  bad('MALFORMED_PART21', () => readIfc(`ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#1=A(${'('.repeat(200_000)}${')'.repeat(200_000)});ENDSEC;END-ISO-10303-21;`));
  bad('MALFORMED_MVR', () => readMvr(rig(`${'<GroupObject uuid="g"><ChildList>'.repeat(50_000)}${'</ChildList></GroupObject>'.repeat(50_000)}`)));
  bad('MALFORMED_DXF', () => readDxf(' '.repeat(64 * 1024 * 1024 + 1)), /more than/);
  // An assembly of two halves, twenty levels deep, has a million occurrences.
  const s = new Step('MILLI'), root = s.product('r', 'Root', []);
  let parent = root;
  for (let i = 0; i < 20; i++) { const child = s.product(`p${i}`, `P${i}`, []); for (const side of ['a', 'b']) s.use(`${i}${side}`, 'Half', parent, child, [0, 0, 0], [0, 0, 1], [1, 0, 0]); parent = child; }
  bad('MALFORMED_PART21', () => readStep(s.text()), /occurrences/);
  assert.ok(performance.now() - started < 15_000);
});

const text = (b: string) => new TextEncoder().encode(b), str = (b: Uint8Array) => new TextDecoder().decode(b), gdtf = zip({ 'description.xml': description() });
const solid = () => { const s = new Step('MILLI'), body = s.prism('Deck', [[0, 0], [2000, 0], [2000, 400], [0, 400]], 300), root = s.product('r', 'Root', []); s.use('deck-1', 'Deck', root, s.product('d', 'Deck', [body]), [0, 200, 0], [0, 0, 1], [1, 0, 0]); return s.text(); };
const inner = { mvr: () => { const o = { xml: '' }; o.xml = `<GeneralSceneDescription verMajor="1" verMinor="6"><Scene><Layers><Layer name="L" uuid="L"><ChildList>${fixture(`<Matrix>{1,0,0}{0,1,0}{0,0,1}{1000,0,0}</Matrix>${address('1.45')}`)}</ChildList></Layer></Layers></Scene></GeneralSceneDescription>`; return text(o.xml); } };
const SUBJECTS: readonly [string, Uint8Array, (b: Uint8Array) => unknown][] = [
  ['glb', glb(), (b) => readGlb(b)], ['usd', text(usd()['root.usda']!), (b) => readUsda('root.usda', { ...usd(), 'root.usda': str(b) })], ['ifc', text(wallIfc()), (b) => readIfc(str(b))], ['step', text(solid()), (b) => readStep(str(b))],
  ['dxf', text(dxf()), (b) => readDxf(str(b))], ['mvr archive', mvr(), (b) => readMvr(b)], ['mvr text', inner.mvr(), (b) => readMvr(zip({ 'GeneralSceneDescription.xml': b }))], ['gdtf archive', gdtf, (b) => readGdtf(b)], ['gdtf text', text(description()), (b) => readGdtf(zip({ 'description.xml': b }))],
];
/** Every number in a record is finite. */
const finite = (v: unknown): boolean => (typeof v === 'number' ? Number.isFinite(v) : v === null || typeof v !== 'object' || Object.values(v).every(finite));

for (const [name, good, read] of SUBJECTS) test(`${name}: 400 damaged copies give a finite record or a refusal`, () => {
  read(good);
  let seed = 20_261_225, refused = 0;
  const next = (n: number) => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
  for (let k = 0; k < 400; k++) {
    let b = good.slice();
    const at = next(b.length), n = 1 + next(24), how = k % 5;
    if (how === 0) b = b.slice(0, at);
    else if (how === 1) b[at] = next(256);
    else if (how === 2) b = new Uint8Array([...b.slice(0, at), ...b.slice(at + n)]);
    else if (how === 3) b = new Uint8Array([...b.slice(0, at), ...b.slice(at, at + n), ...b.slice(at)]);
    // Another digit in place of a digit reaches references, counts and sizes that still parse.
    else for (let i = at; i < b.length; i++) if (b[i]! >= 48 && b[i]! <= 57) { b[i] = 48 + next(10); break; }
    try { assert.ok(finite(read(b)), `copy ${k} holds a number that is not finite`); } catch (e) { if (!(e instanceof Refusal) || typeof (e as { code?: unknown }).code !== 'string') throw new Error(`copy ${k}: ${(e as Error).stack}`); refused++; }
  }
  assert.ok(refused > 20, `${refused} refused`);
});
