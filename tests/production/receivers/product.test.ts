// The pinned product's writers, read back independently, and its stored receiver runs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { fromFreecadStep } from '../../../src/production/cad/records.ts';
import { angleBetween, compare } from '../../../src/production/receivers/compare.ts';
import { item, type Item, type Source } from '../../../src/production/receivers/contract.ts';
import { PROFILES } from '../../../src/production/receivers/profiles.ts';
import { qualify } from '../../../src/production/receivers/qualify.ts';
import { fromCad } from '../../../src/production/receivers/read-cad.ts';
import { readDxf } from '../../../src/production/receivers/read-dxf.ts';
import { readGlb } from '../../../src/production/receivers/read-glb.ts';
import { readMvr } from '../../../src/production/receivers/read-mvr.ts';
import { readUsda } from '../../../src/production/receivers/read-usda.ts';
import { dmxMeasurement } from '../../../src/production/receivers/records.ts';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import { place, placement } from '../../../src/spatial/geometry/frames.ts';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';
import { corners, source } from './support.ts';

const found = productFromEnvironment(), skip = 'unavailable' in found ? `candidate not run: ${found.unavailable}` : false, product = found as ProductSource;
const xyz = (p: any): P3 => [p.x, p.y, p.z], size = (s: any): P3 => [s.width, s.height, s.depth];
const at = (o: any) => placement(xyz(o.position), xyz(o.rotation));
/** RFC 4122 name-based id, so that the expected UUIDs do not come from the writer. */
const uuid5 = (name: string) => { const h = createHash('sha1').update(Buffer.from('93892a2443ef50df8bb8c74a3272285a', 'hex')).update(name).digest(); h[6] = (h[6]! & 15) | 80; h[8] = (h[8]! & 63) | 128; const x = h.subarray(0, 16).toString('hex').toUpperCase(); return [x.slice(0, 8), x.slice(8, 12), x.slice(12, 16), x.slice(16, 20), x.slice(20)].join('-'); };
const lost = (f: 'glb' | 'usd' | 'dxf' | 'mvr', s: Source, r: Parameters<typeof compare>[2], m?: Record<string, string>) => Object.fromEntries(Object.entries(compare(PROFILES[f], s, r, m).fields).filter(([, v]) => v.findings.length).map(([k, v]) => [k, v.findings]));

describe('pinned product files and stored receiver runs', { skip }, () => {
  const scene = () => JSON.parse(product.text('scripts/receiving/fixtures/blender/reference/scene-snapshot.json'));
  const drawn = (s: any) => s.objects.filter((o: any) => o.visible && o.kind !== 'world');
  const box = (o: any): Item => item({ id: o.id, name: o.name, corners: corners([0, 0, 0], size(o.size)).map((c) => place(c, at(o))), axes: at(o).rotation });

  test('scene GLB: every drawn object, by id, within 1 mm', async () => {
    const s = scene(), glb = (await product.load('worker/services/export/glb.ts'))['writeLayoutGlb'](s) as Uint8Array;
    assert.deepEqual(lost('glb', source(drawn(s).map(box)), readGlb(glb)), {});
  });

  test('previs USD: boxes, lights and camera in place; the missing model file is reported', async () => {
    const s = scene(), usda = await product.load('worker/services/export/usda.ts'), files: Record<string, string> = { 'scene.usda': usda['writeRootUsda'](s), 'layout.usda': usda['writeLayoutUsda'](s), 'assets.usda': usda['writeAssetsUsda'](s), 'lights.usda': usda['writeLightsUsda'](s), 'cameras.usda': usda['writeCamerasUsda'](s) };
    const r = readUsda('scene.usda', files), boxes = drawn(s).filter((o: any) => !['camera', 'fixture'].includes(o.kind)), camera = s.objects.find((o: any) => o.kind === 'camera');
    // The generated chairs appear twice under one id, as a box in the layout layer and as a mesh reference in the assets layer.
    const layout = { ...r, items: r.items.filter((i) => i.corners !== null || i.camera || i.light) };
    const want = [...boxes.map(box), item({ id: camera.id, name: camera.name, position: xyz(camera.position), axes: at(camera).rotation, camera: { focalMm: camera.params.focalLength, gateWidthMm: camera.params.sensorWidth } })];
    assert.deepEqual(lost('usd', source(want), { ...layout, files: [] }), {});
    const chairs = s.objects.filter((o: any) => o.asset && o.visible).length;
    assert.ok(chairs > 0);
    assert.equal(r.files.filter((f) => !f.found).length, chairs);
  });

  test('DXF: layers and shapes hold, ids do not', async () => {
    const s = scene(), text = (await product.load('worker/services/export/dxf.ts'))['writeDxf'](s) as string, r = readDxf(text), count: Record<string, number> = {};
    // The order of the entities is the order of the scene, which is the only link there is.
    const mapping = Object.fromEntries(drawn(s).map((o: any) => { const l = o.provenance === 'exact' ? 'EXACT' : 'VISUAL_ONLY'; return [`${l}#${(count[l] = (count[l] ?? 0) + 1)}`, o.id]; }));
    const want = source(drawn(s).map((o: any) => ({ ...box(o), layer: o.provenance === 'exact' ? 'EXACT' : 'VISUAL_ONLY' })));
    assert.deepEqual(r.problems, []);
    assert.deepEqual(Object.keys(lost('dxf', want, r, mapping)), ['identity', 'names']);
    assert.equal(compare(PROFILES.dxf, want, r).unmatched.length, drawn(s).length);
  });

  const rigs = () => JSON.parse(product.text('tests/fixtures/mvr/rigs.json')) as any[];
  const rigSource = (s: any, nested: boolean) => source(s.objects.filter((o: any) => o.kind === 'fixture').map((o: any) => item({
    id: uuid5(`${s.id}/object/${o.id}`), name: o.name, parent: nested && o.parentId ? uuid5(`${s.id}/object/${o.parentId}`) : null, position: xyz(o.position), axes: at(o).rotation, focus: xyz(o.params.focus),
    patch: { universe: o.params.universe, address: o.params.address, mode: o.params.mode, footprint: o.params.type === 'moving head' ? 3 : 1 },
  })));

  test('MVR, five rigs, nested and flat: the files are right', async () => {
    const { rigMvr } = await product.load('shared/export/mvr.ts');
    for (const { scene: s } of rigs()) for (const hierarchy of ['nested', 'flat']) assert.deepEqual(lost('mvr', rigSource(s, hierarchy === 'nested'), readMvr(rigMvr!(s, { hierarchy }))), {}, `${s.id} ${hierarchy}`);
  });

  test('historical mismatch, reproduced: ignoring the parent groups gives the 15 stored BlenderDMX offsets', async () => {
    const { rigMvr } = await product.load('shared/export/mvr.ts'), rows = dmxMeasurement(JSON.parse(product.text('docs/receiving/2026-12-09-blenderdmx-measurement.json')));
    let checked = 0, turned = 0;
    for (const { id, scene: s } of rigs()) {
      const file = rigMvr!(s) as Uint8Array, right = readMvr(file), wrong = readMvr(file, { nesting: 'local-as-world', focusLookup: 'same-list' });
      for (const row of rows.filter((r) => r.rig === id)) {
        const uuid = uuid5(`${s.id}/object/${row.object}`), a = right.items.find((i) => i.id === uuid)!, b = wrong.items.find((i) => i.id === uuid)!;
        const off = Math.hypot(...a.position!.map((x, k) => x - b.position![k]!));
        assert.ok(Math.abs(off - row.positionM) < 2e-6, `${id} ${row.object}: ${off} m computed, ${row.positionM} m stored`);
        // Fixtures without an aim constraint keep the group's turn as their error. The others are re-aimed by the receiver.
        if (!row.aimed) { assert.ok(Math.abs(angleBetween(a.axes!, b.axes!) - row.orientationDeg) < 1e-3); turned++; }
        assert.equal(b.focus, null);
        checked++;
      }
      // In a flat file there is no parent to ignore.
      const flat = rigMvr!(s, { hierarchy: 'flat' }) as Uint8Array;
      assert.deepEqual(readMvr(flat, { nesting: 'local-as-world', focusLookup: 'same-list' }).items, readMvr(flat).items);
    }
    assert.deepEqual([checked, turned], [15, 4]);
    assert.throws(() => dmxMeasurement({ receiver: { tool: 'BlenderDMX', toolVersion: '2.4.0', blender: '5.3.1' }, rigs: {} }), { code: 'UNSUPPORTED_VERSION' });
  });

  test('stored FreeCAD run: good for a build sheet, not for a named assembly', () => {
    const r = fromCad(fromFreecadStep(JSON.parse(product.text('docs/receiving/2026-12-10-step-freecad.json')), 'A', 'platform'), 'step', undefined, 'OCCT 7.9.3');
    const want = source([item({ id: 'deck', name: 'Deck', corners: corners([0, 0.35, -0.6], [2.4, 0.1, 1.2]) }), item({ id: 'frame', name: 'Frame', corners: corners([0, 0.15, -0.6], [2.4, 0.3, 1.2]) })]);
    const q = (use: string) => qualify(PROFILES.step, { source: want, use, writer: 'scenographist', target: { name: 'FreeCAD', version: '1.1.3' }, application: r, mapping: { [r.items[0]!.name]: 'deck', [r.items[1]!.name]: 'frame' } });
    assert.deepEqual([q('build-sheet').stages.semantics.state, q('build-sheet').stages.accepted.state, q('build-sheet').qualified], ['PASS', 'NOT_RUN', false]);
    assert.equal(q('named-assembly').stages.semantics.state, 'FAIL');
  });
});
