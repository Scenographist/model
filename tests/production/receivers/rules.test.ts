// Rules that decide what a file or a stored run may prove (#28, #29). None of these tests needs the product.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradeCad } from '../../../src/production/cad/grade.ts';
import { WALL } from '../../../src/production/cad/cases.ts';
import { readIfc } from '../../../src/production/cad/ifc.ts';
import { fromFreecadStep, fromIfcOpenShell, fromOcpReadback } from '../../../src/production/cad/records.ts';
import { compare } from '../../../src/production/receivers/compare.ts';
import { item, type Item } from '../../../src/production/receivers/contract.ts';
import { PROFILES } from '../../../src/production/receivers/profiles.ts';
import { fromCad } from '../../../src/production/receivers/read-cad.ts';
import { readDxf } from '../../../src/production/receivers/read-dxf.ts';
import { readGlb } from '../../../src/production/receivers/read-glb.ts';
import { readUsda } from '../../../src/production/receivers/read-usda.ts';
import { dmxMeasurement } from '../../../src/production/receivers/records.ts';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import { wallIfc } from '../cad/support.ts';
import { GLB_SOURCE, corners, dxf, glb, source, usd } from './support.ts';

const FREECAD = { receiver: { application: 'FreeCAD', version: '1.1.3' }, pieces: [{ take: 'a', piece: 'b', receiver: 'ok', parts: [{ label: 'Block', volumeMm3: 6e9, minMm: [0, 0, 0], maxMm: [1000, 2000, 3000] }] }] };
const SHELL = { parser: 'IfcOpenShell 0.9.0.post1', objects: [{ globalId: 'g', object: 'Wall', kernel: 'ok', volume_m3: 2, triangles: 12 }] };
const OCP = { reader: 'cadquery-ocp STEPCAF/XDE', version: '7.9.3.1.1', fixture: { valid: true, stepSha256: 'a', solids: [{ id: 's', volumeMm3: 1e9 }] } };

test('only a stored run of the application is evidence of an application, and a parser never is', () => {
  const stored = fromFreecadStep(FREECAD, 'a', 'b');
  assert.equal(fromCad(stored, 'step').evidence, 'application');
  // The same name on something that ran here is not that run.
  assert.equal(fromCad({ ...stored, reader: { ...stored.reader, mode: 'ran-here' } }, 'step').evidence, 'file');
  assert.equal(fromCad(fromIfcOpenShell(SHELL), 'ifc').evidence, 'file');
  assert.equal(fromCad(fromOcpReadback(OCP), 'step').evidence, 'file');
  assert.equal(fromCad(readIfc(wallIfc()), 'ifc').evidence, 'file');
});

test('a stored run says what its kernel could not do', () => {
  assert.deepEqual([fromIfcOpenShell(SHELL).parts[0]!.shape.volumeM3, fromIfcOpenShell(SHELL).parts[0]!.shape.defect], [2, null]);
  // The number beside a failure is no measurement.
  const failed = fromIfcOpenShell({ ...SHELL, objects: [{ ...SHELL.objects[0], kernel: 'boolean failed' }] }).parts[0]!.shape;
  assert.deepEqual([failed.volumeM3, failed.defect], [null, 'boolean failed']);
  assert.deepEqual([fromOcpReadback(OCP).problems.length, fromOcpReadback({ ...OCP, fixture: { ...OCP.fixture, valid: false } }).problems.length, fromOcpReadback({ ...OCP, fixture: { ...OCP.fixture, valid: 'true' } }).problems.length], [0, 1, 1]);
});

test('a measurement counts only for the pinned tool, its version and the program under it', () => {
  const pin = PROFILES.mvr.receivers[0]!, [blender, blenderBuildHash] = pin.plugins['Blender']!.split('+');
  const receiver = { tool: pin.name, toolVersion: pin.version, blender, blenderBuildHash }, rigs = { r: [{ object: 'F1', position: { fileToReturn: 0 }, orientation: { fileToReturn: 0 }, aimConstraint: true }] };
  assert.deepEqual(dmxMeasurement({ receiver, rigs }), [{ rig: 'r', object: 'F1', positionM: 0, orientationDeg: 0, aimed: true }]);
  // Each one alone.
  for (const over of [{ tool: 'Other' }, { toolVersion: '0.0.1' }, { blender: '0.0.1' }, { blenderBuildHash: '0' }]) assert.throws(() => dmxMeasurement({ receiver: { ...receiver, ...over }, rigs }), { code: 'UNSUPPORTED_VERSION' }, JSON.stringify(over));
});

test('IFC: a void has to join a product to an opening, and each end alone can be wrong', () => {
  const text = wallIfc(), found = /IFCRELVOIDSELEMENT\((.*),(#\d+),(#\d+)\)/.exec(text)!, [all, head, wall, opening] = found as unknown as [string, string, string, string];
  const joined = (host: string, hole: string) => readIfc(text.replace(all, `IFCRELVOIDSELEMENT(${head},${host},${hole})`));
  const wrong = (host: string, hole: string) => joined(host, hole).problems.includes('a void relation does not join a product to an opening');
  assert.deepEqual([wrong(wall, opening), wrong('#1', opening), wrong(wall, wall), wrong(wall, '#1')], [false, true, true, true]);
  assert.equal(gradeCad(WALL, joined(wall, opening)).fidelity, 'full');
  assert.notEqual(gradeCad(WALL, joined('#1', opening)).aspects.openings.status, 'pass');
});

test('a turned object keeps its size, and a turn is no excuse for another size', () => {
  // 1 × 1 × 3 m, turned by a quarter about Y, so that 3 m lie along X.
  const upright = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const, quarter = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]] as const;
  const want = source([item({ id: 'a', name: 'A', corners: corners([0, 0, 0], [1, 1, 3]), axes: upright })]), good = readGlb(glb(), ['oak.png']);
  const graded = (over: Partial<Item>) => { const f = compare(PROFILES.glb, want, { ...good, files: [], items: [item({ id: 'a', name: 'A', corners: corners([0, 0, 0], [1, 1, 3]), axes: upright, ...over })] }).fields; return [f.dimensions.status, f.placement.status]; };
  assert.deepEqual(graded({}), ['kept', 'kept']);
  assert.deepEqual(graded({ corners: corners([0, 0, 0], [3, 1, 1]), axes: quarter }), ['kept', 'lost']);
  assert.deepEqual(graded({ corners: corners([0, 0, 0], [3, 1, 1.05]), axes: quarter }), ['lost', 'lost'], 'turned, and 5 cm wider');
  assert.equal(graded({ corners: corners([0, 0, 0], [3, 1, 1]) })[0], 'lost', 'it says that it was not turned');
  assert.equal(graded({ corners: corners([0, 0, 0], [3, 1, 1]), axes: null })[0], 'lost', 'nobody says that it was turned');
});

test('a movement with the same keys has to go through the same places', () => {
  const good = readGlb(glb(), ['oak.png']);
  const path = (...positions: P3[]) => { const f = compare(PROFILES.glb, GLB_SOURCE, { ...good, items: good.items.map((i) => (i.id === 'cart' ? { ...i, motion: { times: [0, 1], positions } } : i)) }).fields; return [f.animation.status, f.timing.status]; };
  assert.deepEqual(path([0, 0.5, 2], [2, 0.5, 2]), ['kept', 'kept']);
  assert.deepEqual(path([0, 0.5, 2], [2.05, 0.5, 2]), ['lost', 'kept']);
  assert.deepEqual(path([0.05, 0.5, 2], [2, 0.5, 2]), ['lost', 'kept']);
  assert.equal(path([0, 0.5, 2])[0], 'lost');
});

test('each part of a file header counts alone', () => {
  const bytes = glb(), at = (offset: number, value: number) => { const b = Uint8Array.from(bytes); new DataView(b.buffer).setUint32(offset, value, true); return b; };
  readGlb(bytes, ['oak.png']);
  for (const [why, b] of [['the mark', at(0, 1)], ['the version', at(4, 1)], ['too short', bytes.slice(0, 19)]] as const) assert.throws(() => readGlb(b), /not a version 2 GLB/, why);
  const text = dxf();
  readDxf(text);
  assert.throws(() => readDxf(text.replace(/EOF\s*$/, 'ENDSEC\n')), /cut short/, 'no end');
  assert.throws(() => readDxf(text.replace(/^\s*0\r?\n/, '0.5\n')), /cut short/, 'a code that is no whole number');
});

test('USD: a camera without its focal length or its aperture is not measured', () => {
  const camera = (drop: RegExp) => { const files = usd(); return readUsda('root.usda', { ...files, 'root.usda': files['root.usda'].replace(drop, '') }, ['paint.png']).items.find((i) => i.id === 'cam')!.camera; };
  assert.deepEqual([camera(/^$/), camera(/^ *float focalLength = .*\n/m), camera(/^ *float horizontalAperture = .*\n/m)], [{ focalMm: 35, gateWidthMm: 36 }, null, null]);
});
