// Files from outside: what the official text of MVR 1.6 and GDTF 1.2 asks for, files built to exhaust a reader, and damaged copies.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { readIfc } from '../../../src/production/cad/ifc.ts';
import { readStep } from '../../../src/production/cad/step.ts';
import { angleBetween } from '../../../src/production/receivers/compare.ts';
import { PROFILES } from '../../../src/production/receivers/profiles.ts';
import { qualify } from '../../../src/production/receivers/qualify.ts';
import type { Readback } from '../../../src/production/receivers/contract.ts';
import { readDxf } from '../../../src/production/receivers/read-dxf.ts';
import { readGlb } from '../../../src/production/receivers/read-glb.ts';
import { parseXml, readGdtf, readMvr, unzip } from '../../../src/production/receivers/read-mvr.ts';
import { readUsda } from '../../../src/production/receivers/read-usda.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { Step, wallIfc } from '../cad/support.ts';
import { MVR_SOURCE, deckStep, description, dxf, glb, mvr, usd, zip } from './support.ts';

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

/** Deflated, so that a small file can unpack to a large one. */
function deflated(files: Record<string, Uint8Array>): Uint8Array {
  const parts: Buffer[] = [], heads: Buffer[] = [];
  let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const data = deflateRawSync(body), n = Buffer.from(name), local = Buffer.alloc(30), head = Buffer.alloc(46), crc = crc32(body) >>> 0;
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(n.length, 26);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(8, 10); head.writeUInt32LE(crc, 16); head.writeUInt32LE(data.length, 20); head.writeUInt32LE(body.length, 24); head.writeUInt16LE(n.length, 28); head.writeUInt32LE(at, 42);
    parts.push(local, n, data); heads.push(head, n); at += 30 + n.length + data.length;
  }
  const end = Buffer.alloc(22), list = Buffer.concat(heads), n = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, list, end]));
}
const quick = (ms: number, run: () => void) => { const t = performance.now(); run(); const took = performance.now() - t; assert.ok(took < ms, `${took} ms`); };

test('an archive inside an archive shares one allowance', () => {
  const xml = Buffer.from('<GeneralSceneDescription verMajor="1" verMinor="6"/>'), part = deflated({ 'description.xml': Buffer.from(`<GDTF DataVersion="1.2"><FixtureType Name="a"/>${' '.repeat(30 * 1024 * 1024)}</GDTF>`) });
  const file = deflated({ 'GeneralSceneDescription.xml': xml, ...Object.fromEntries([0, 1, 2].map((i) => [`${i}.gdtf`, part])) });
  assert.ok(file.length < 2000, `${file.length} bytes`);
  quick(10_000, () => bad('MALFORMED_ZIP', () => readMvr(file), /too large/));
  quick(20_000, () => bad('MALFORMED_MVR', () => readMvr(deflated({ 'GeneralSceneDescription.xml': Buffer.from(`<GeneralSceneDescription>${'<a/>'.repeat(2_000_001)}</GeneralSceneDescription>`) })), /expands/));
  // Modes inside modes: only the ones in their own list count, so nothing multiplies.
  quick(2000, () => assert.equal(definition((s) => s.replace('</DMXModes>', `${'<DMXMode Name="m">'.repeat(2000)}${'<DMXChannel Offset="1"/>'.repeat(2000)}${'</DMXMode>'.repeat(2000)}</DMXModes>`)).items[0]!.definition!.modes.length, 2));
});

test('a deep tree, a solid used thousands of times and many openings stay quick', () => {
  const depth = 2000, wide = 10_000;
  quick(5000, () => { const r = readGlb(withJson((j) => { j.nodes = [...Array.from({ length: depth }, (_, i) => ({ translation: [0, 1, 0], children: i < depth - 1 ? [i + 1] : Array.from({ length: wide }, (_, n) => depth + n) })), ...Array.from({ length: wide }, (_, i) => ({ extras: { id: `n${i}` } }))]; j.animations = []; })); assert.equal(r.items.length, wide); assert.deepEqual(r.items[7]!.position, [0, depth, 0]); });
  const s = new Step('MILLI'), ring = Array.from({ length: 240 }, (_, i) => [1000 * Math.cos((2 * Math.PI * i) / 240), 1000 * Math.sin((2 * Math.PI * i) / 240)] as const), body = s.prism('B', ring, 100), root = s.product('r', 'Root', []);
  let parent = root;
  for (let i = 0; i < 12; i++) { const child = s.product(`p${i}`, 'P', i === 11 ? [body] : []); for (const side of ['a', 'b']) s.use(`${i}${side}`, 'H', parent, child, [0, 0, 0], [0, 0, 1], [1, 0, 0]); parent = child; }
  quick(8000, () => { const r = readStep(s.text()); assert.equal(r.parts.length, 4096); assert.equal(new Set(r.parts.map((p) => p.shape.volumeM3)).size, 1); });
  // 40 openings of 25 mm by 2 m and 0.2 m deep take 0.4 m³ from 2.4 m³.
  const holes = (n: number, w: number) => readIfc(wallIfc({ holes: Array.from({ length: n }, (_, i) => [-1.9 + (3.8 * i) / n, 0.5, w, 2] as [number, number, number, number]) })).parts[0]!.shape;
  quick(8000, () => assert.ok(Math.abs(holes(40, 0.025).volumeM3! - 2) < 1e-9));
  quick(5000, () => { const many = holes(600, 0.001); assert.deepEqual([many.volumeM3, many.defect], [null, 'too many openings to cut exactly']); });
});

/** The wall with another outline in place of its rectangle. */
const outlined = (points: readonly (readonly [number, number])[]) => wallIfc({ holes: [] }).replace(/IFCRECTANGLEPROFILEDEF\([^;]*\);/, 'IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#999);')
  .replace('DATA;\n', `DATA;\n${points.map(([x, y], i) => `#${1000 + i}=IFCCARTESIANPOINT((${x.toFixed(6)},${y.toFixed(6)}));`).join('\n')}\n#999=IFCPOLYLINE((${[...points, points[0]!].map((_, i) => `#${1000 + (i % points.length)}`).join()}));\n`);

test('IFC: a fine outline is measured, a bad one costs only its own part, other classes are named', () => {
  const n = 200, circle = Array.from({ length: n }, (_, i) => [2 * Math.cos((2 * Math.PI * i) / n), 2 * Math.sin((2 * Math.PI * i) / n)] as const);
  // A regular polygon has the area ½nR²sin(2π/n); the wall is 3 m high.
  quick(10_000, () => assert.ok(Math.abs(readIfc(outlined(circle)).parts[0]!.shape.volumeM3! - 3 * 0.5 * n * 4 * Math.sin((2 * Math.PI) / n)) < 1e-4));
  const crossed = readIfc(outlined([[0, 0], [1, 1], [1, 0], [0, 1]])).parts[0]!.shape;
  assert.deepEqual([crossed.form, crossed.volumeM3], ['none', null]); assert.match(crossed.defect!, /unusable profile/);
  assert.ok(readIfc(wallIfc({ wallClass: 'IFCROOF', void: false })).problems.includes('1 IFCROOF not read'));
});

test('STEP: every solid is a part or a problem', () => {
  const plate = (s: Step, name: string) => s.prism(name, [[0, 0], [100, 0], [100, 100], [0, 100]], 10), turn = [[0, 0, 0], [0, 0, 1], [1, 0, 0]] as const;
  const s = new Step('MILLI'), root = s.product('r', 'Root', [plate(s, 'Own')]); s.product('alone', 'Alone', [plate(s, 'Alone')]);
  s.use('u1', 'Child', root, s.product('c', 'C', [plate(s, 'Child')]), ...turn);
  const r = readStep(s.text());
  assert.deepEqual(r.parts.map((p) => p.id), ['r', 'u1']); assert.deepEqual(r.problems, ['1 solids are not linked to the assembly in a way this reader follows']);
  const loop = new Step('MILLI'), a = loop.product('a', 'A', [plate(loop, 'X')]), b = loop.product('b', 'B', []); loop.use('1', 'A', a, b, ...turn); loop.use('2', 'B', b, a, ...turn);
  assert.equal(readStep(loop.text()).problems[0], 'the assembly refers to itself');
  const hollow = new Step('MILLI'); plate(hollow, 'X');
  assert.deepEqual(readStep(hollow.text().replace(/MANIFOLD_SOLID_BREP\('X',(#\d+)\)/, "BREP_WITH_VOIDS('X',$1,())")).problems, ['1 BREP_WITH_VOIDS not read']);
});

test('USD: what moves, what is switched off, and what is not read', () => {
  const stage = (body: string) => readUsda('r.usda', { 'r.usda': `#usda 1.0\n(\nmetersPerUnit = 1\n)\n${body}`, 'x.usda': '#usda 1.0\n' });
  assert.deepEqual(stage('def Sphere "s" {}\ndef RectLight "r" {}\ndef PointInstancer "p" {}').unread, ['1 Sphere', '1 RectLight', '1 PointInstancer']);
  assert.deepEqual(stage('def Camera "c" { float focalLength.timeSamples = {0:35, 24:80}\n}').unread, ['focalLength over time']);
  assert.deepEqual(stage('def Xform "s" ( references = @./x.usda@ ) {}').unread, ['what references bring in']);
  assert.deepEqual(stage('over "x" ( active = false ) { def Cube "k" {}\n}').items, []);
  const order = 'uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:scale"]';
  // The cube stands still in a group that moves and that is twice as large: it starts at 2 and ends at 3.
  const carried = stage(`def Xform "s" { double3 xformOp:translate.timeSamples = {0:(0,0,0), 24:(1,0,0)}\nfloat3 xformOp:scale = (2,2,2)\n${order}\ndef Cube "k" { double3 xformOp:translate = (1,0,0)\nuniform token[] xformOpOrder = ["xformOp:translate"]\n}\n}`);
  assert.deepEqual([carried.unread, carried.items[0]!.motion], [[], { times: [0, 1], positions: [[2, 0, 0], [3, 0, 0]] }]);
  // Three keys, because with two the order of the operations was wrong every second time and nobody saw it.
  const three = stage(`def Xform "s" { double3 xformOp:translate.timeSamples = {0:(0,0,0), 24:(1,0,0), 48:(2,0,0)}\nfloat3 xformOp:scale = (2,2,2)\n${order}\ndef Cube "k" { double3 xformOp:translate = (1,0,0)\nuniform token[] xformOpOrder = ["xformOp:translate"]\n}\n}`);
  assert.deepEqual(three.items[0]!.motion!.positions.map((p) => p[0]), [2, 3, 4]);
  // Movement of a grandparent, a parent and the object, at different times: 1 + 10 + 100 at the end.
  const move = (axis: string, at: number, by: number) => `double3 xformOp:translate.timeSamples = {0:(0,0,0), ${at}:(${axis === 'x' ? `${by},0,0` : axis === 'y' ? `0,${by},0` : `0,0,${by}`})}\nuniform token[] xformOpOrder = ["xformOp:translate"]`;
  const deep = stage(`def Xform "a" { ${move('x', 12, 1)}\ndef Xform "b" { ${move('y', 24, 10)}\ndef Cube "c" { ${move('z', 48, 100)}\n}\n}\n}`).items[0]!.motion!;
  assert.deepEqual([deep.times, deep.positions], [[0, 0.5, 1, 2], [[0, 0, 0], [1, 5, 25], [1, 10, 50], [1, 10, 100]]]);
  // Keys at other times than the scale's: the scale goes straight from 1 to 3 over two seconds.
  const both = stage(`def Cube "c" { double3 xformOp:translate.timeSamples = {0:(0,0,0), 24:(1,0,0)}\nfloat3 xformOp:scale.timeSamples = {0:(1,1,1), 48:(3,3,3)}\n${order}\n}`);
  assert.deepEqual([both.items[0]!.motion, both.unread], [{ times: [0, 1], positions: [[0, 0, 0], [1, 0, 0]] }, ['xformOp:scale over time']]);
  const swapped = stage(`def Cube "c" { double3 xformOp:translate.timeSamples = {0:(1,0,0), 24:(1,0,0)}\nfloat3 xformOp:scale.timeSamples = {0:(1,1,1), 48:(3,3,3)}\nuniform token[] xformOpOrder = ["xformOp:scale", "xformOp:translate"]\n}`);
  assert.deepEqual(swapped.items[0]!.motion!.positions, [[1, 0, 0], [2, 0, 0]]);
});

test('USD: a property or a prim ends with its line, as in OpenUSD', () => {
  const stage = (body: string) => () => readUsda('r.usda', { 'r.usda': `#usda 1.0\n(\nmetersPerUnit = 1\n)\n${body}` });
  for (const x of ['def Cube "k" { double size = 1 }', 'def Cube "k" { double size = 1 double b = 2\n}', 'def Cube "k" {} def Cube "j" {}', 'def Xform "s" { def Cube "k" {}; }', 'def Xform "s" { def Cube "k" {} }']) bad('MALFORMED_USDA', stage(x), /has to end with its line/);
  assert.equal(stage('def Cube "k" { double size = 1; }\ndef Xform "s" {\ndef Cube "j" {}\n}')().items.length, 2);
});

test('USD: a camera looks along its own −Z whichever way is up', () => {
  const at = (up: string, turn: string) => readUsda('r.usda', { 'r.usda': `#usda 1.0\n(\nmetersPerUnit = 1\nupAxis = "${up}"\n)\ndef Camera "c" { float3 xformOp:rotateXYZ = (${turn})\nuniform token[] xformOpOrder = ["xformOp:rotateXYZ"]\n}` }).items[0]!.axes!;
  // Level, in a stage with Z up, is a quarter turn about X. In scene axes, seen from the same world, that is no turn at all.
  assert.ok(angleBetween(at('Z', '90,0,0'), at('Y', '0,0,0')) < 1e-9);
  assert.ok(Math.abs(angleBetween(at('Z', '0,0,0'), at('Y', '0,0,0')) - 90) < 1e-9);
});

test('GLB: triangles come in threes, and other kinds of primitive do not have to', () => {
  const shape = (more: object) => () => readGlb(withJson((j) => { for (const m of j.meshes) Object.assign(m.primitives[0], more); }));
  bad('MALFORMED_GLB', shape({ indices: undefined }), /triangles has 8 corners/);
  bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.accessors[3].count = 0; })), /triangles has 0 corners/);
  assert.equal(shape({ indices: undefined, mode: 5 })().items.length, 5, 'a strip of 8 corners');
  assert.equal(shape({ indices: undefined, mode: 0 })().items.length, 5, 'points');
});

test('Part 21 and GDTF: what the header or the fixture type lacks is a problem', () => {
  const good = deckStep(), lacks = (s: string) => readStep(s).problems.filter((p) => p.startsWith('the header'));
  assert.deepEqual(lacks(good), []);
  assert.deepEqual(lacks(good.replace('FILE_NAME(', 'FILE_NAME/*x*/(')), []);
  assert.deepEqual(lacks(good.replace(/FILE_NAME\([\s\S]*?\);/, '')), ['the header has no FILE_NAME']);
  assert.deepEqual(lacks(good.replace(/(FILE_NAME\([\s\S]*?\);)/, '/* $1 */')), ['the header has no FILE_NAME']);
  assert.deepEqual(lacks(good.replace(/FILE_(NAME|DESCRIPTION)\([\s\S]*?\);/g, '')), ['the header has no FILE_DESCRIPTION and no FILE_NAME']);
  assert.deepEqual(readGdtf(zip({ 'description.xml': description().replace(/ ShortName="[^"]*"/, '') })).problems, ['the fixture type has no ShortName']);
});

test('GLB: cubic keys give the values and not the tangents, and the rest is named', () => {
  const cubic = readGlb(withJson((j) => { j.animations[0].samplers[0].interpolation = 'CUBICSPLINE'; j.accessors[1].count = 1; j.accessors[2] = { ...j.accessors[0], count: 3 }; }));
  // Corners 0, 1 and 2 of the cube stand for tangent, value and tangent.
  assert.deepEqual([cubic.items[4]!.motion!.positions, cubic.unread], [[[0.5, -0.5, -0.5]], ['CUBICSPLINE between keys']]);
  bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.accessors[1].count = 1; })), /another number of keys/);
  const rest = readGlb(withJson((j) => { j.animations.push(structuredClone(j.animations[0])); j.cameras[0] = { type: 'orthographic', orthographic: {} }; j.meshes[0].primitives[0].targets = [{ POSITION: 0 }]; j.materials[0].emissiveTexture = { index: 0 }; }));
  assert.deepEqual(rest.unread, ['further animations of one node', 'orthographic cameras', 'morph targets', 'emissive and occlusion textures']);
});

test('GDTF and MVR: templates share addresses, the first break is the lowest, a lost focus point is named', () => {
  const pixel = (brk: string) => readGdtf(zip({ 'description.xml': `<GDTF DataVersion="1.2"><FixtureType Name="F" ShortName="F" LongName="F" Manufacturer="M" Description="" FixtureTypeID="T"><AttributeDefinitions/><Geometries><Geometry Name="P1"/><Geometry Name="P2"/><Geometry Name="Body"><GeometryReference Name="A" Geometry="P1"><Break DMXOffset="1" DMXBreak="1"/></GeometryReference><GeometryReference Name="B" Geometry="P2"><Break DMXOffset="4" DMXBreak="1"/></GeometryReference></Geometry></Geometries><DMXModes><DMXMode Name="M" Geometry="Body"><DMXChannels>${['P1', 'P2'].flatMap((g) => [1, 2, 3].map((o) => `<DMXChannel DMXBreak="${brk}" Offset="${o}" Geometry="${g}"/>`)).join('')}</DMXChannels></DMXMode></DMXModes></FixtureType></GDTF>` }));
  for (const brk of ['Overwrite', '1']) { const r = pixel(brk); assert.deepEqual([r.problems, r.unread], [[], ['geometry references: their channels are not in the footprint']]); }
  assert.match(definition((s) => s.replace(/Offset="2"/, 'Offset="1"')).problems[0]!, /twice/, 'a real clash is still found');
  const two = readMvr(rig(fixture('<Addresses><Address break="1">600</Address><Address break="0">1</Address></Addresses>')));
  assert.deepEqual([two.items[0]!.patch!.universe, two.items[0]!.patch!.address], [1, 1]);
  assert.match(readMvr(rig(fixture('<Focus>NOPE</Focus>'))).problems[0]!, /NOPE does not exist/);
  assert.deepEqual(readMvr(rig(fixture('<Addresses><Network geometry="e" ipv4="10.0.0.1"/></Addresses>'))).unread, ['network addresses']);
  assert.equal(parseXml('<a>x<![CDATA[<b> & c]]></a>').text, 'x<b> & c'); bad('MALFORMED_XML', () => parseXml('<a>&constructor;</a>'), /unknown entity/);
});

test('MVR and GDTF: nothing in a fixture or an archive is lost without a word', () => {
  assert.deepEqual(readMvr(rig(fixture('<Alignments><Alignment/></Alignments><CustomCommands><CustomCommand>x</CustomCommand></CustomCommands>'))).unread, ['Alignments of fixtures', 'CustomCommands of fixtures']);
  assert.match(definition((s) => s.replace('BeamAngle="18"', 'BeamAngle="abc"')).problems[0]!, /"abc" is not an angle/);
  for (const m of ['{1,,}{,1,}{,,1}{,,}', '{1,0,0}{0,1,0}{0,0,1}', '{1,0}{0,1}{0,0}{0,0}']) bad('MALFORMED_MVR', () => readMvr(rig(fixture(`<Matrix>${m}</Matrix>`))), /damaged matrix/);
  assert.deepEqual(readMvr(rig(fixture('<GDTFSpec>a.GDTF</GDTFSpec><GDTFMode>Basic</GDTFMode>'), { files: { 'a.GDTF': zip({ 'description.xml': description() }) } })).files, [{ path: 'a.GDTF', found: true }]);
  // The directory is changed in place: one entry fewer, the same name twice, another method, a smaller size than the data has.
  const damaged = (edit: (v: DataView, dir: number, end: number, b: Uint8Array) => void, pack = zip) => { const b = pack({ a: new Uint8Array(5000), b: new Uint8Array(5000) }), v = new DataView(b.buffer, b.byteOffset), end = b.length - 22; edit(v, v.getUint32(end + 16, true), end, b); return () => unzip(b); };
  bad('MALFORMED_ZIP', damaged((v, _, end) => v.setUint16(end + 10, 1, true)), /does not list/);
  bad('MALFORMED_ZIP', damaged((_, dir, __, b) => { b[dir + 46 + 1 + 46] = 97; }), /stored twice/);
  bad('MALFORMED_ZIP', damaged((v, dir) => v.setUint16(dir + 10, 12, true)), /compression 12/);
  bad('MALFORMED_ZIP', damaged((v, dir) => v.setUint32(dir + 24, 10, true), deflated as typeof zip), /does not unpack/);
});

test('text that is nothing but lines, words or offsets is refused before it fills the memory', () => {
  const n = 8_000_001;
  quick(5000, () => bad('MALFORMED_DXF', () => readDxf('\n'.repeat(n)), /more than 8000000 lines/));
  quick(20_000, () => bad('MALFORMED_USDA', () => readUsda('a', { a: `#usda 1.0\n(${'a '.repeat(n)}` }), /more than 8000000 words/));
  quick(20_000, () => bad('MALFORMED_PART21', () => readIfc(`ISO-10303-21;FILE_SCHEMA(('IFC4'));DATA;#1=A(${'$,'.repeat(n / 2)}$);ENDSEC;END-ISO-10303-21;`), /more than 8000000 words/));
  bad('MALFORMED_GDTF', () => definition((s) => s.replace('Offset="1"', `Offset="${'1,'.repeat(1_000_001)}1"`)), /offsets: the file expands/);
  bad('MALFORMED_MVR', () => readMvr(rig(`<GroupObject uuid="g" ${Array.from({ length: 50 }, (_, i) => `a${i}=""`).join(' ')}/>`.repeat(40_000))), /expands/);
});

test('trees that fold back on themselves, and an outline that is too fine', () => {
  bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.nodes[0].children = [1]; j.nodes[2].children = [1]; })), /two parents/);
  bad('MALFORMED_GLB', () => readGlb(withJson((j) => { j.nodes = Array.from({ length: 2_000_001 }, () => 0); })), /nodes: the file expands/);
  bad('MALFORMED_USDA', () => readUsda('a', { a: '#usda 1.0\n(subLayers = [@a@])\n' }), /refer to each other/);
  const ring = (n: number) => readIfc(outlined(Array.from({ length: n }, (_, i) => [2 * Math.cos((2 * Math.PI * i) / n), 2 * Math.sin((2 * Math.PI * i) / n)] as const))).parts[0]!.shape;
  assert.equal(ring(257).defect, 'a profile of 257 points'); assert.equal(ring(256).defect, null);
});

test('DXF: a box with a wall inside or a side twice is reported, because three faces meet at an edge', () => {
  const p = (i: number) => [i & 1, (i >> 1) & 1, (i >> 2) & 1], quad = (f: number[]) => [0, '3DFACE', 8, 'A', ...f.flatMap((c, k) => p(c).flatMap((x, axis) => [10 * (axis + 1) + k, x]))];
  // The extra face comes before the last side, while the box is still open. A side given twice leaves no edge that is used once.
  const sides = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]], file = (faces: number[][]) => readDxf([0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 0, 'LAYER', 2, 'A', 0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 6, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES', ...faces.flatMap(quad), 0, 'ENDSEC', 0, 'EOF'].join('\n'));
  assert.deepEqual(file(sides).problems, []);
  for (const extra of [[0, 4, 7, 3], [0, 2, 6, 4]]) assert.deepEqual(file([...sides.slice(0, 5), extra, sides[5]!]).problems, ['A#1 has a gap']);
});

const text = (b: string) => new TextEncoder().encode(b), str = (b: Uint8Array) => new TextDecoder().decode(b), gdtf = zip({ 'description.xml': description() });
const solid = () => { const s = new Step('MILLI'), body = s.prism('Deck', [[0, 0], [2000, 0], [2000, 400], [0, 400]], 300), root = s.product('r', 'Root', []); s.use('deck-1', 'Deck', root, s.product('d', 'Deck', [body]), [0, 200, 0], [0, 0, 1], [1, 0, 0]); return s.text(); };
const inner = { mvr: () => { const o = { xml: '' }; o.xml = `<GeneralSceneDescription verMajor="1" verMinor="6"><Scene><Layers><Layer name="L" uuid="L"><ChildList>${fixture(`<Matrix>{1,0,0}{0,1,0}{0,0,1}{1000,0,0}</Matrix>${address('1.45')}`)}</ChildList></Layer></Layers></Scene></GeneralSceneDescription>`; return text(o.xml); } };
const SUBJECTS: readonly [string, Uint8Array, (b: Uint8Array) => unknown][] = [
  ['glb', glb(), (b) => readGlb(b)], ['usd', text(usd()['root.usda']!), (b) => readUsda('root.usda', { ...usd(), 'root.usda': str(b) })], ['ifc', text(wallIfc()), (b) => readIfc(str(b))], ['step', text(solid()), (b) => readStep(str(b))],
  ['dxf', text(dxf()), (b) => readDxf(str(b))], ['mvr archive', mvr(), (b) => readMvr(b)], ['mvr text', inner.mvr(), (b) => readMvr(zip({ 'GeneralSceneDescription.xml': b }))], ['gdtf archive', gdtf, (b) => readGdtf(b)], ['gdtf text', text(description()), (b) => readGdtf(zip({ 'description.xml': b }))],
];

for (const [name, good, read] of SUBJECTS) test(`${name}: 400 damaged copies give a finite record or a refusal`, () => {
  read(good);
  let seed = 20_261_225, refused = 0, surprised = 0;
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
    // `read` itself refuses a number that is not finite, so a record that comes back is finite.
    try { read(b); } catch (e) { if (!(e instanceof Refusal)) throw new Error(`copy ${k}: ${(e as Error).stack}`); refused++; if ('cause' in e) surprised++; }
  }
  assert.ok(refused > 20 && refused < 400, `${refused} refused`);
  // A refusal with a cause is an error that the reader did not expect. It can hide a fault of the reader.
  assert.ok(surprised <= 1, `${surprised} unexpected errors`);
});
