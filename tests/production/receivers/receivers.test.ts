import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OPENING_ID, WALL_ID } from '../../../src/production/cad/cases.ts';
import { readIfc } from '../../../src/production/cad/ifc.ts';
import { readStep } from '../../../src/production/cad/step.ts';
import { angleBetween, compare } from '../../../src/production/receivers/compare.ts';
import { FORMATS, item, type Format, type Readback, type Source } from '../../../src/production/receivers/contract.ts';
import { PROFILES, UNAVAILABLE } from '../../../src/production/receivers/profiles.ts';
import { qualify, type Evidence } from '../../../src/production/receivers/qualify.ts';
import { fromCad } from '../../../src/production/receivers/read-cad.ts';
import { readDxf } from '../../../src/production/receivers/read-dxf.ts';
import { readGlb } from '../../../src/production/receivers/read-glb.ts';
import { parseXml, readGdtf, readMvr, unzip } from '../../../src/production/receivers/read-mvr.ts';
import { readUsda } from '../../../src/production/receivers/read-usda.ts';
import { SCENE, Z_UP_M, convertPoint, frameChange, rotationXYZ } from '../../../src/spatial/geometry/frames.ts';
import { Step, wallIfc, type WallOptions } from '../cad/support.ts';
import { DXF_MAPPING, DXF_SOURCE, GDTF_SOURCE, GLB_SOURCE, MVR_SOURCE, USD_SOURCE, corners, description, dxf, glb, mvr, source, usd, zip, type GlbDamage, type UsdDamage } from './support.ts';

const IFC_SOURCE = source([
  item({ id: WALL_ID, name: 'Wall', className: 'IFCWALL', volumeM3: 2, corners: corners([0, 1.5, 0], [4, 3, 0.2]) }),
  item({ id: OPENING_ID, name: 'Window', className: 'IFCOPENINGELEMENT', volumeM3: 0.4, corners: corners([0, 1.5, 0], [1, 2, 0.2]) }),
], { openings: [{ host: WALL_ID, opening: OPENING_ID }] });
const STEP_SOURCE = source([item({ id: 'deck-1', name: 'Deck', volumeM3: 0.24, corners: corners([1, 0.15, -0.4], [2, 0.3, 0.4]) })]);
const stepText = (size = 2000, prefix: 'MILLI' | null = 'MILLI', id = 'deck-1') => { const s = new Step(prefix), solid = s.prism('Deck', [[0, 0], [size, 0], [size, 400], [0, 400]], 300), root = s.product('r', 'Root', []); s.use(id, 'Deck', root, s.product('d', 'Deck', [solid]), [0, 200, 0], [0, 0, 1], [1, 0, 0]); return s.text(); };
const readers = {
  glb: (d?: GlbDamage) => readGlb(glb(d), ['oak.png']), usd: (d?: UsdDamage) => readUsda('root.usda', usd(d), ['paint.png']), ifc: (d?: WallOptions) => fromCad(readIfc(wallIfc(d)), 'ifc'),
  step: (...a: Parameters<typeof stepText>) => fromCad(readStep(stepText(...a)), 'step'), dxf: (d?: Parameters<typeof dxf>[0]) => readDxf(dxf(d)), mvr: (d?: Parameters<typeof mvr>[0]) => readMvr(mvr(d)), gdtf: (d?: Parameters<typeof description>[0]) => readGdtf(zip({ 'description.xml': description(d) })),
};
const CASES: Record<Format, { source: Source; use: string; good: Readback; mapping?: Record<string, string>; bad: Readback; loss: RegExp }> = {
  glb: { source: GLB_SOURCE, use: 'engine-scene', good: readers.glb(), bad: readers.glb({ texture: false }), loss: /textures: deck: texture oak\.png is missing/ },
  usd: { source: USD_SOURCE, use: 'timed-previs', good: readers.usd(), bad: readers.usd({ samples: false }), loss: /animation: cam: the movement is missing/ },
  ifc: { source: IFC_SOURCE, use: 'coordination', good: readers.ifc(), bad: readers.ifc({ void: false }), loss: /openings: .* is not related to/ },
  step: { source: STEP_SOURCE, use: 'build-sheet', good: readers.step(), bad: readers.step(2000, null), loss: /units: deck-1: millimetres were read as metres/ },
  dxf: { source: DXF_SOURCE, use: 'layout-reference', mapping: DXF_MAPPING, good: readers.dxf(), bad: readers.dxf({ units: 4 }), loss: /units: deck: metres were read as millimetres/ },
  mvr: { source: MVR_SOURCE, use: 'lighting-rig', good: readers.mvr(), bad: readers.mvr({ gdtf: false }), loss: /files: spot\.gdtf is referred to and missing/ },
  gdtf: { source: GDTF_SOURCE, use: 'fixture-definition', good: readers.gdtf(), bad: readers.gdtf({ geometry: 'Yoke' }), loss: /refers to geometry "Yoke", which does not exist/ },
};
const evidence = (f: Format, over: Partial<Evidence> = {}): Evidence => ({ source: CASES[f].source, use: CASES[f].use, writer: 'fixture', target: { name: PROFILES[f].receivers[0]?.name ?? 'Bonsai', version: PROFILES[f].receivers[0]?.version ?? 'unknown' }, file: CASES[f].good, ...(CASES[f].mapping ? { mapping: CASES[f].mapping } : {}), ...over });
const fields = (f: Format, r: Readback) => { const c = compare(PROFILES[f], CASES[f].source, r, CASES[f].mapping); return Object.entries(c.fields).filter(([, v]) => v.findings.length).map(([k]) => k); };

for (const f of FORMATS) test(`${f}: the good file keeps every needed field, the damaged one fails its use`, () => {
  const good = qualify(PROFILES[f], evidence(f));
  assert.deepEqual([good.stages.parsed.state, good.losses.mandatory], ['PASS', []]);
  // Even a perfect file leaves the application unmeasured.
  assert.deepEqual([good.stages.imported.state, good.stages.semantics.state, good.stages.roundTrip.state, good.stages.accepted.state, good.qualified], ['NOT_RUN', 'NOT_RUN', 'NOT_RUN', 'NOT_RUN', false]);
  const bad = qualify(PROFILES[f], evidence(f, { file: CASES[f].bad }));
  assert.match(bad.losses.mandatory.join('\n'), CASES[f].loss);
});

test('objects match by id: two chairs with one name are fine, a repeated or missing id is not', () => {
  assert.deepEqual(fields('glb', readers.glb()), []);
  assert.match(compare(PROFILES.glb, GLB_SOURCE, readers.glb({ dropId: 'chair-2' })).fields.identity.findings[0]!, /chair-2 is missing/);
  const twice = compare(PROFILES.glb, GLB_SOURCE, readers.glb({ twice: 'chair-2' })).fields.identity.findings;
  assert.deepEqual(twice, ['chair-1 arrived 2 times', 'chair-2 is missing']);
  assert.throws(() => compare(PROFILES.glb, { ...GLB_SOURCE, items: [GLB_SOURCE.items[0]!, GLB_SOURCE.items[0]!] }, readers.glb()), { code: 'MALFORMED_SOURCE' });
  // DXF has no ids: without a stated mapping nothing matches, and the names are never guessed.
  assert.match(compare(PROFILES.dxf, DXF_SOURCE, readers.dxf()).fields.identity.findings[0]!, /deck is missing/);
  assert.deepEqual(compare(PROFILES.dxf, DXF_SOURCE, readers.dxf()).unmatched, ['"EXACT#1"', '"VISUAL_ONLY#1"']);
});

test('each named loss lands on its own field', () => {
  const g = compare(PROFILES.glb, GLB_SOURCE, readers.glb({ scale: 1000 })).fields;
  assert.match(g.units.findings[0]!, /millimetres were read as metres/);
  assert.deepEqual(fields('glb', readers.glb({ animation: false })), ['animation']);
  assert.deepEqual(fields('glb', readers.glb({ focalMm: 35 })), ['camera']);
  assert.deepEqual(fields('glb', readers.glb({ keys: [0, 2] })), ['timing']);
  assert.deepEqual(fields('usd', readers.usd({ aperture: 24 })), ['camera']);
  // 30 fps: the same keys arrive early, and the rate itself is wrong.
  assert.deepEqual(fields('usd', readers.usd({ fps: 30 })), ['timing']);
  assert.ok(fields('usd', readers.usd({ unit: 1 })).includes('units'));
  assert.ok(fields('usd', readers.usd({ upAxis: 'Z' })).includes('placement'));
  assert.deepEqual(fields('ifc', readers.ifc({ wallClass: 'IFCBUILDINGELEMENTPROXY' })), ['classes']);
  assert.deepEqual(fields('step', readers.step(2010)), ['placement', 'dimensions']);
  // Names never travel in a DXF. On the wrong layer the chair is also not where the mapping says.
  assert.deepEqual(fields('dxf', readers.dxf({ layer: 'EXACT' })), ['identity', 'names']);
  assert.match(compare(PROFILES.dxf, DXF_SOURCE, readers.dxf({ layer: 'EXACT' }), DXF_MAPPING).fields.identity.findings.join(), /chair is missing/);
  const gap = readDxf(dxf({ skipFace: true }));
  assert.ok(gap.problems.some((p) => /has a gap/.test(p)));
  assert.equal(qualify(PROFILES.dxf, evidence('dxf', { file: gap })).stages.parsed.state, 'FAIL');
  assert.match(readDxf(dxf({ units: 0 })).problems[0]!, /no usable drawing unit/);
});

test('a fixture 300 mm along its bar fails on place alone, with the focus still right', () => {
  const c = compare(PROFILES.mvr, MVR_SOURCE, readers.mvr({ shiftMm: 300 })).fields;
  assert.deepEqual([c.placement.status, c.focus.status, c.patch.status], ['lost', 'kept', 'kept']);
  assert.match(c.placement.findings[0]!, /F1: 0\.3 m out of place/);
  assert.deepEqual(fields('mvr', readers.mvr({ focus: false })), ['focus']);
});

test('patch: collisions, the end of a universe, an unknown mode and a repeated uuid', () => {
  const at = (address2: number) => compare(PROFILES.mvr, MVR_SOURCE, readers.mvr({ address2 })).fields.patch.findings;
  // F1 holds channels 1 to 3. Address 3 overlaps it by one channel, 4 does not.
  assert.deepEqual(at(3), ['F2: 1.4 "Basic" arrived as 1.3 "Basic"', 'F2 and F1 share address 1.3']);
  assert.deepEqual(at(4), []);
  assert.ok(at(511).some((x) => /runs past the end of universe 1/.test(x)));
  // Absolute address 513 is channel 1 of universe 2.
  assert.match(at(513)[0]!, /arrived as 2\.1/);
  assert.match(readers.mvr({ mode: 'Extended' }).problems[0]!, /mode "Extended" is not in spot\.gdtf/);
  assert.match(readers.mvr({ uuid2: 'F1' }).problems[0]!, /used twice/);
  assert.match(readers.gdtf({ offsets: ['1', '2', '2'] }).problems[0]!, /uses channel 1\.2 twice/);
  assert.match(compare(PROFILES.gdtf, GDTF_SOURCE, readers.gdtf({ offsets: ['1', '2', '3', '4'] })).fields.definition.findings.join(), /4 channels, 3 in the source/);
});

test('a receiver that reads local matrices as world: the bar and its turn drop out', () => {
  const r = readMvr(mvr(), { nesting: 'local-as-world', focusLookup: 'same-list' }), c = compare(PROFILES.mvr, MVR_SOURCE, r).fields;
  // F1 is at (1, 3, 6) in z-up metres and lands at (1, 0, 0): √(3² + 6²).
  assert.match(c.placement.findings[0]!, new RegExp(`F1: ${Number(Math.hypot(3, 6).toPrecision(4))} m out of place`));
  assert.match(c.placement.findings[1]!, /F1: turned by 90°/);
  assert.deepEqual([c.focus.status, c.patch.status, c.identity.status], ['lost', 'kept', 'kept']);
});

test('only an exact, real run of the application counts, and never on its own', () => {
  const pin = PROFILES.mvr.receivers[0]!, c = frameChange(SCENE, Z_UP_M);
  const run = (over: Partial<Readback> = {}, by = {}): Readback => ({ ...CASES.mvr.good, frame: Z_UP_M, evidence: 'application', by: { name: pin.name, version: pin.version, build: pin.build, options: 'defaults', plugins: pin.plugins, ...by }, ...over });
  const accept = { reviewer: 'A. Reviewer', role: 'lighting programmer', application: pin.name, version: pin.version, use: 'lighting-rig', decision: 'accept' } as const;
  const q = (over: Partial<Evidence>) => qualify(PROFILES.mvr, evidence('mvr', over));
  assert.deepEqual(convertPoint([1, 2, 3], c), [1, -3, 2]);
  const s = q({ application: run() }).stages;
  assert.deepEqual([s.imported.state, s.semantics.state, s.roundTrip.state, s.accepted.state], ['PASS', 'PASS', 'NOT_RUN', 'NOT_RUN']);
  for (const [r, why] of [[run({ evidence: 'synthetic' }), /synthetic readback is not a run/], [run({}, { version: '2.3.3' }), /was BlenderDMX 2\.3\.3, not/], [run({}, { build: 'other' }), /not the pinned/], [run({}, { plugins: { Blender: '5.4.0' } }), /Blender 5\.4\.0 is not the pinned/], [run({ frame: SCENE }), /uses axes scene/]] as const) {
    const x = q({ application: r, acceptance: accept });
    assert.deepEqual([x.stages.imported.state, x.stages.semantics.state, x.stages.accepted.state, x.qualified], ['NOT_RUN', 'NOT_RUN', 'NOT_RUN', false]);
    assert.match(x.stages.imported.why, why);
  }
  // Every stage has to pass, and the returned file has to be read by a third party.
  const returned = CASES.mvr.good;
  assert.equal(q({ application: run(), returned, acceptance: accept }).qualified, true);
  assert.equal(q({ application: run(), returned }).qualified, false);
  assert.equal(q({ application: run(), returned: { ...returned, by: { ...returned.by, name: 'fixture' } }, acceptance: accept }).stages.roundTrip.state, 'NOT_RUN');
  assert.equal(q({ application: run(), returned, acceptance: { ...accept, reviewer: ' ' } }).stages.accepted.state, 'NOT_RUN');
  assert.equal(q({ application: run(), returned, acceptance: { ...accept, use: 'patch-sheet' } }).stages.accepted.state, 'NOT_RUN');
  const lost = q({ application: run({ items: readMvr(mvr(), { nesting: 'local-as-world' }).items }), returned, acceptance: accept });
  assert.deepEqual([lost.stages.imported.state, lost.stages.semantics.state, lost.stages.roundTrip.state, lost.stages.accepted.state], ['PASS', 'FAIL', 'FAIL', 'NOT_RUN']);
  // The same run is good enough for a patch sheet, which needs no positions.
  assert.equal(qualify(PROFILES.mvr, evidence('mvr', { use: 'patch-sheet', application: run({ items: lost.comparisons.application ? readMvr(mvr(), { nesting: 'local-as-world' }).items : [] }) })).stages.semantics.state, 'PASS');
});

test('a use that needs what the format cannot carry fails', () => {
  assert.match(qualify(PROFILES.dxf, evidence('dxf', { use: 'object-exchange' })).losses.mandatory[0]!, /identity: deck was found by a stated mapping/);
  assert.throws(() => qualify(PROFILES.ifc, evidence('ifc', { use: 'permit' })), { code: 'UNKNOWN_USE' });
  assert.throws(() => qualify(PROFILES.ifc, evidence('glb')), { code: 'UNKNOWN_USE' });
  assert.throws(() => compare(PROFILES.ifc, IFC_SOURCE, readers.glb()), { code: 'WRONG_PROFILE' });
  assert.equal(PROFILES.ifc.receivers.length, 0);
  const pinned = Object.values(PROFILES).flatMap((p) => p.receivers.map((r) => r.name));
  assert.ok(UNAVAILABLE.every((n) => !pinned.includes(n)));
});

test('angles keep their digits near zero', () => {
  for (const d of [1e-9, 1e-5, 0.1, 90, 179.999]) assert.ok(Math.abs(angleBetween(rotationXYZ([d, 0, 0]), rotationXYZ([0, 0, 0])) - d) < 1e-9 * Math.max(1, d) + 1e-5 * +(d > 179));
});

test('damaged archives and files are refused', () => {
  const m = mvr(), broken = Uint8Array.from(m), g = glb();
  broken[200] = broken[200]! ^ 1;
  assert.throws(() => readMvr(broken), /checksum|does not close/);
  assert.throws(() => unzip(m.subarray(0, m.length - 30)), { code: 'MALFORMED_ZIP' });
  assert.throws(() => unzip(zip({ '../x': 'a' })), /unsafe name/);
  assert.throws(() => readMvr(zip({ 'sub/GeneralSceneDescription.xml': '<a/>' })), { code: 'MALFORMED_MVR' });
  assert.throws(() => parseXml('<!DOCTYPE a><a/>'), /refused/);
  for (const x of ['<a><b></a></b>', '<a>', '<a/><b/>', '<a>&bad;</a>', '<a b=c/>']) assert.throws(() => parseXml(x), { code: 'MALFORMED_XML' }, x);
  assert.throws(() => readGlb(g.subarray(0, g.length - 4)), /stated length/);
  assert.throws(() => readDxf(dxf().slice(0, 900)), { code: 'MALFORMED_DXF' });
  assert.throws(() => readUsda('root.usda', { 'root.usda': usd()['root.usda'].slice(0, 400) }), { code: 'MALFORMED_USDA' });
  assert.throws(() => readUsda('root.usda', { ...usd(), 'set.usda': usd({ unit: 1 })['set.usda'] }), /does not convert between them/);
  const gone = readUsda('root.usda', { 'root.usda': usd()['root.usda'] });
  assert.deepEqual(gone.files, [{ path: 'set.usda', found: false }]);
});
