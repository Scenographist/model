import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ASSEMBLY, BLOCK, BORE, BORE_VOLUME, L_PROFILE, SITE, WALL, WALL_ID, boxCorners, facetedBoreVolume, faithful } from '../../../src/production/cad/cases.ts';
import type { CadRecord, Expectation } from '../../../src/production/cad/contract.ts';
import { gradeCad } from '../../../src/production/cad/grade.ts';
import { readIfc, toMap } from '../../../src/production/cad/ifc.ts';
import { parsePart21 } from '../../../src/production/cad/part21.ts';
import { fromFreecadStep, fromIfcOpenShell } from '../../../src/production/cad/records.ts';
import { readStep } from '../../../src/production/cad/step.ts';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import { Step, wallIfc } from './support.ts';

const near = (a: number | null, b: number, tol = 1e-12) => assert.ok(a !== null && Math.abs(a - b) <= tol, `${a} against ${b}`);
const failing = (e: Expectation, r: CadRecord) => Object.entries(gradeCad(e, r).aspects).filter(([, a]) => a.status === 'fail').map(([k]) => k);
const swap = (r: CadRecord, over: object, i = 0): CadRecord => ({ ...r, parts: r.parts.map((p, k) => (k === i ? { ...p, ...over } : p)) });
const shape = (r: CadRecord, over: object, i = 0) => swap(r, { shape: { ...r.parts[i]!.shape, ...over } }, i);
const named = (r: CadRecord, id: string, name: string) => swap(r, { id, name });

test('STEP block, bored plate and nested assembly match hand arithmetic', () => {
  const block = new Step();
  block.prism('Block', [[0, 0], [1000, 0], [1000, 2000], [0, 2000]], 3000);
  const b = readStep(block.text());
  assert.deepEqual([b.declaredUnit, b.parts.length, b.parts[0]!.shape.defect], ['mm', 1, null]);
  near(b.parts[0]!.shape.volumeM3, 6);
  near(b.parts[0]!.areaM2, 2 * (2 + 3 + 6));
  assert.equal(gradeCad(BLOCK, named(b, 'block', 'Block')).fidelity, 'full');

  const plate = new Step();
  plate.bored('Panel', 500, 400, 20, 50, 0, 100);
  const p = readStep(plate.text());
  assert.equal(p.parts[0]!.shape.defect, null);
  near(p.parts[0]!.shape.volumeM3, BORE_VOLUME);
  // Two faces less two discs, four sides, and the bore wall.
  near(p.parts[0]!.areaM2, 2 * (0.2 - Math.PI * 0.01) + 2 * 0.9 * 0.02 + 2 * Math.PI * 0.1 * 0.02);
  assert.equal(gradeCad(BORE, named(p, 'panel', 'Panel')).fidelity, 'full');

  const s = new Step(), solid = s.prism('L', L_PROFILE.map(([x, y]) => [x * 1000, y * 1000] as const), 1000), part = s.product('bracket', 'Bracket', [solid]), frame = s.product('frame-def', 'Frame', []), root = s.product('root', 'Root', []);
  // The frame is turned 90° about z; the bracket sits on it at (5, −10).
  s.use('frame', 'Frame', root, frame, [0, 0, 0], [0, 0, 1], [0, 1, 0]);
  s.use('l-1', 'Bracket', frame, part, [5000, -10000, 0], [0, 0, 1], [1, 0, 0]);
  const a = readStep(s.text());
  near(a.parts[0]!.shape.volumeM3, 3, 1e-9);
  assert.deepEqual(a.parents, [{ child: 'frame', parent: 'root' }, { child: 'l-1', parent: 'frame' }]);
  const want = { ...ASSEMBLY, parents: a.parents };
  assert.deepEqual(gradeCad(want, a).aspects.placement, { status: 'pass', findings: [] });
  assert.equal(gradeCad(want, a).fidelity, 'full');
  // Without the frame's turn the volume is the same and the place is not.
  const flat = new Step(), f2 = flat.product('frame-def', 'Frame', []), r2 = flat.product('root', 'Root', []), p2 = flat.product('bracket', 'Bracket', [flat.prism('L', L_PROFILE.map(([x, y]) => [x * 1000, y * 1000] as const), 1000)]);
  flat.use('frame', 'Frame', r2, f2, [0, 0, 0], [0, 0, 1], [1, 0, 0]);
  flat.use('l-1', 'Bracket', f2, p2, [5000, -10000, 0], [0, 0, 1], [1, 0, 0]);
  assert.deepEqual(failing(want, readStep(flat.text())), ['placement']);
});

test('STEP shells that do not bound a solid claim no volume', () => {
  const open = new Step();
  open.prism('Block', [[0, 0], [1, 0], [1, 1], [0, 1]], 1, 2);
  const o = readStep(open.text()).parts[0]!.shape;
  assert.deepEqual([o.defect, o.volumeM3], ['open shell', null]);
  const good = new Step();
  good.prism('Block', [[0, 0], [1, 0], [1, 1], [0, 1]], 1);
  const text = good.text();
  // One face turned round.
  assert.match(readStep(text.replace(/(ADVANCED_FACE\([^;]*),\.T\.\);/, '$1,.F.);')).parts[0]!.shape.defect!, /wrong way/);
  assert.match(readStep(text.replace(/PLANE\('',/, "CONICAL_SURFACE('',")).parts[0]!.shape.defect!, /unsupported surface CONICAL_SURFACE/);
  // The same face listed twice.
  const twice = readStep(text.replace(/CLOSED_SHELL\('',\((#\d+)/, "CLOSED_SHELL('',($1,$1")).parts[0]!.shape;
  assert.deepEqual([twice.defect, twice.volumeM3], ['non-manifold edge', null]);
});

test('IFC wall: 2.4 − 0.4 = 2.0 m³ and the void relation, in metres and millimetres', () => {
  for (const unit of ['m', 'mm'] as const) {
    const r = readIfc(wallIfc({ unit })), g = gradeCad(WALL, r);
    near(r.parts[0]!.shape.volumeM3, 2, 1e-12);
    assert.equal(g.fidelity, 'full', JSON.stringify(g.aspects));
  }
  const two = readIfc(wallIfc({ holes: [[-1, 0.5, 1, 2], [1, 0.5, 0.5, 1]] }));
  near(two.parts[0]!.shape.volumeM3, 2.4 - 0.4 - 0.1);
  const clash = readIfc(wallIfc({ holes: [[0, 0.5, 1, 2], [0.4, 0.5, 1, 1]] })).parts[0]!.shape;
  assert.deepEqual([clash.volumeM3, clash.defect], [null, 'openings overlap each other']);
});

test('the right volume without the void relation is still partial', () => {
  const g = gradeCad(WALL, { ...faithful(WALL), voids: [] });
  assert.equal(g.aspects.volume.status, 'pass');
  assert.deepEqual([g.fidelity, g.aspects.openings.findings.length], ['partial', 1]);
  // In a real file the missing relation leaves the wall uncut as well.
  const r = readIfc(wallIfc({ void: false }));
  near(r.parts[0]!.shape.volumeM3, 2.4);
  assert.deepEqual(failing(WALL, r), ['volume', 'openings']);
  assert.deepEqual(failing(WALL, readIfc(wallIfc({ wallClass: 'IFCBUILDINGELEMENTPROXY' }))), ['classes']);
});

test('a mesh cannot be the exact solid, however fine', () => {
  // The faceted bore is short of the circle by a known amount and closes on it.
  near(facetedBoreVolume(4) - BORE_VOLUME, (Math.PI - 2) * 0.01 * 0.02);
  assert.deepEqual(failing(BORE, { ...shape(faithful(BORE, 'mesh'), { volumeM3: facetedBoreVolume(64) }) }), ['solids', 'volume']);
  const g = gradeCad(BORE, faithful(BORE, 'mesh'));
  assert.deepEqual([g.aspects.volume.status, g.aspects.solids.status, g.fidelity], ['pass', 'fail', 'partial']);
  assert.equal(gradeCad({ ...BORE, parts: [{ ...BORE.parts[0]!, solid: 'any-closed' }] }, faithful(BORE, 'mesh')).fidelity, 'full');
  // The bore's two half cylinders arriving as planes is a loss even when the volume is right.
  assert.deepEqual(failing(BORE, shape(faithful(BORE), { faces: { planar: 70, curved: 0 } })), ['solids']);
});

test('names, ids, units, mirroring and hierarchy each fail on their own line', () => {
  const b = faithful(BLOCK), a = faithful(ASSEMBLY);
  assert.deepEqual(failing(BLOCK, swap(b, { name: 'Solid001' })), ['names']);
  assert.deepEqual(gradeCad(BLOCK, swap(b, { id: '' })).aspects.identity.findings, ['block arrived without an id']);
  assert.match(gradeCad(BLOCK, shape(b, { volumeM3: 6e9 })).aspects.volume.findings[0]!, /millimetres were read as metres/);
  assert.match(gradeCad(BLOCK, shape(b, { volumeM3: 6e-9 })).aspects.volume.findings[0]!, /metres were read as millimetres/);
  const flipped = a.parts[0]!.shape.corners.map(([x, y, z]): P3 => [18 - x, y, z]);
  assert.match(gradeCad(ASSEMBLY, shape(a, { corners: flipped })).aspects.placement.findings[0]!, /mirrored along x/);
  assert.match(gradeCad(BLOCK, shape(b, { corners: boxCorners([0, 0, 0.002], [1, 2, 3.002]) })).aspects.placement.findings[0]!, /0\.002/);
  assert.deepEqual(failing(ASSEMBLY, { ...a, parents: [] }), ['hierarchy']);
  assert.equal(gradeCad(BLOCK, { ...b, parts: [] }).fidelity, 'none');
  assert.deepEqual([gradeCad(BLOCK, b).aspects.site.status, gradeCad(BLOCK, b).aspects.classes.status], ['not-checked', 'not-checked']);
  assert.equal(gradeCad(BLOCK, b).notEstablished.length, 3);
});

test('duplicate GlobalIds, changed site and excessive healing', () => {
  const dup = gradeCad(WALL, readIfc(wallIfc({ openingGuid: WALL_ID })));
  assert.equal(dup.aspects.reading.status, 'fail');
  assert.match(dup.aspects.identity.findings.join(), new RegExp(`"${WALL_ID.replace('$', '\\$')}" is used by more than one part`));
  const w = faithful(WALL), site = (over: object) => gradeCad(WALL, { ...w, site: { ...SITE, ...over } }).aspects.site.findings[0]!;
  assert.match(site({ east: SITE.east + 0.01 }), /0\.01000 m away/);
  assert.match(site({ rotationDeg: -30 }), /turned by 60/);
  assert.match(site({ scale: 1 }), /scale 1, 1\.0002/);
  assert.match(gradeCad(WALL, readIfc(wallIfc({ site: false }))).aspects.site.findings[0]!, /no site datum/);
  const healed = (maxShiftM: number, faces = 6) => gradeCad(BLOCK, { ...faithful(BLOCK), healing: { maxShiftM, before: { solids: 1, faces: 6 }, after: { solids: 1, faces } } });
  assert.equal(healed(1e-7).fidelity, 'full');
  assert.match(healed(1e-3).aspects.healing.findings[0]!, /moved geometry 0\.001 m/);
  assert.match(healed(0, 5).aspects.healing.findings[0]!, /6 faces into 1 and 5/);
  assert.equal(healed(NaN).fidelity, 'partial');
});

test('map conversion: turn, scale and datum by hand', () => {
  // (1, 0, 0): 1.0002·(cos 30°, sin 30°). (0, 0, 3): 3·1.0002 = 3.0006.
  const c = Math.cos(Math.PI / 6);
  toMap(SITE, [1, 0, 0]).forEach((v, i) => near(v, [500000 + 1.0002 * c, 4500000.5001, 110][i]!, 1e-8));
  near(toMap(SITE, [0, 0, 3])[2], 113.0006, 1e-9);
});

test('damaged text and unknown reader versions are refused', () => {
  const good = wallIfc();
  for (const [bad, why] of [[good.slice(0, 900), /complete/], [good.replace('#5=', '#4='), /defined twice/], [good.replace("'Body'", "'Body"), /MALFORMED/], [good.replace(/IFCEXTRUDEDAREASOLID\(#\d+/, 'IFCEXTRUDEDAREASOLID(#9999'), /not defined/]] as const) assert.throws(() => readIfc(bad), why);
  assert.throws(() => parsePart21('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;'), /FILE_SCHEMA/);
  assert.equal(parsePart21(`ISO-10303-21;HEADER;FILE_SCHEMA(('X'));ENDSEC;DATA;#1=A('it''s \\X2\\00E9\\X0\\');ENDSEC;END-ISO-10303-21;`).entities.get(1)!.parts[0]!.args[0], "it's é");
  assert.throws(() => fromIfcOpenShell({ parser: 'IfcOpenShell 0.8.0', objects: [] }), { code: 'UNSUPPORTED_VERSION' });
  assert.throws(() => fromIfcOpenShell({ parser: 'Other 1', objects: [] }), { code: 'UNKNOWN_READER' });
  assert.throws(() => fromFreecadStep({ receiver: { application: 'FreeCAD', version: '1.2.0' }, pieces: [{ take: 'A', piece: 'x', parts: [], receiver: 'ok' }] }, 'A', 'x'), { code: 'UNSUPPORTED_VERSION' });
});
