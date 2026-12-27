// The same journey with the pinned product's own writers and its own return comparison.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { readIfc } from '../../../src/production/cad/ifc.ts';
import { INDUSTRIES, type JourneyScene, type Take, type Thing } from '../../../src/production/journey/contract.ts';
import { assessTake } from '../../../src/production/journey/packet.ts';
import { previewReturn } from '../../../src/production/journey/returns.ts';
import { applyChange, freeze } from '../../../src/production/journey/takes.ts';
import { fromCad } from '../../../src/production/receivers/read-cad.ts';
import { readGlb } from '../../../src/production/receivers/read-glb.ts';
import { readMvr } from '../../../src/production/receivers/read-mvr.ts';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';
import { rehearseHandoff } from '../../../src/production/journey/rehearse.ts';
import { drawing, LOOK, python, VIEW } from './rehearse-support.ts';
import { CONTROL, SCENE_A, change, complete, rehearsal } from './support.ts';

const found = productFromEnvironment(), skip = 'unavailable' in found ? `candidate not run: ${found.unavailable}` : false, product = found as ProductSource;
const xyz = ([x, y, z]: readonly number[]) => ({ x: x!, y: y!, z: z! }), KIND = { box: 'platform', wall: 'wall', opening: 'opening', fixture: 'fixture', camera: 'camera' } as const;
/** The product hangs lights on a lighting position, so its scene gets one more object than ours. */
const BAR = { id: 'bar', parentId: null, name: 'Bar', group: 'lights', role: '', kind: 'lighting_position', position: { x: 5, y: 4.5, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 10, height: 0.1, depth: 0.1 }, params: { type: 'bar', label: 'LX1', length: 10, height: 4.5 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, provenance: 'exact' };
const toProduct = (s: JourneyScene) => ({
  id: s.id, projectId: 'journey', title: 'Theatre', discipline: 'stage', bounds: { width: 40, height: 20, depth: 40 }, revision: s.revision, settings: {}, materials: [],
  objects: s.things.map((t: Thing) => ({
    id: t.id, parentId: t.light ? 'bar' : t.parent, name: t.name, group: 'set', role: '', kind: KIND[t.kind], position: xyz(t.position), rotation: xyz(t.rotation), size: { width: t.size[0], height: t.size[1], depth: t.size[2] },
    params: t.light ? { type: 'profile', mode: t.light.patch.mode, channel: t.light.patch.address, universe: t.light.patch.universe, address: t.light.patch.address, colour: '#ffffff', purpose: 'key', positionId: 'bar', offset: t.position[0], focus: xyz(t.light.focus), beamAngle: 26 } : t.kind === 'opening' ? { type: 'door' } : t.lens ? { focalLength: t.lens.focalMm, sensorWidth: t.lens.gateMm[0], sensorHeight: t.lens.gateMm[1] } : {},
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, provenance: 'exact',
  })).concat(BAR as any),
});
const uuid5 = (name: string) => { const h = createHash('sha1').update(Buffer.from('93892a2443ef50df8bb8c74a3272285a', 'hex')).update(name).digest(); h[6] = (h[6]! & 15) | 80; h[8] = (h[8]! & 63) | 128; const x = h.subarray(0, 16).toString('hex').toUpperCase(); return [x.slice(0, 8), x.slice(8, 12), x.slice(12, 16), x.slice(16, 20), x.slice(20)].join('-'); };
/** The product has no asset for these stand-ins, and a spot takes one channel there. */
const PLAIN: JourneyScene = { ...SCENE_A, things: SCENE_A.things.map((t) => ({ ...t, asset: null, material: null, ...(t.light ? { light: { ...t.light, patch: { ...t.light.patch, mode: 'Generic 1ch', footprint: 1 } } } : {}) })) };

describe('pinned product second revision', { skip }, () => {
  const files = async (t: Take, site: boolean) => {
    const s = toProduct(t.scene), { rigMvr } = await product.load('shared/export/mvr.ts'), glb = await product.load('worker/services/export/glb.ts'), ifc = await product.load('worker/services/export/ifc.ts'), p = t.scene.site;
    const guid = (id: string) => ifc['ifcGuid'](`${s.id}:object:${id}`) as string;
    const text = ifc['writeIfc'](s, '2026-01-01T00:00:00Z', site ? { crs: p.crs, east_m: p.east, north_m: p.north, elevation_m: p.elevation, rotation_deg: p.rotationDeg, scale: p.scale } : undefined) as string;
    return { idOf: (id: string, format: string) => (format === 'mvr' ? uuid5(`${s.id}/object/${id}`) : format === 'ifc' ? guid(id) : id), glb: readGlb(glb['writeLayoutGlb'](s) as Uint8Array), mvr: readMvr(rigMvr!(s) as Uint8Array), ifc: fromCad(readIfc(text), 'ifc') };
  };
  const packet = async (from: 'A' | 'B', site: boolean) => {
    const a = freeze(PLAIN, 'A'), b = applyChange(a, change(a), []), f = await files(from === 'A' ? a : b, site), d = (file: any) => ({ take: b.digest, writer: 'scenographist', file });
    return assessTake(complete(a, b, { assets: [], idOf: f.idOf, deliveries: { glb: d(f.glb), mvr: d(f.mvr), ifc: d(f.ifc) }, evidenceA: { rehearsal: rehearsal(a), control: CONTROL } }));
  };
  const lost = (p: Awaited<ReturnType<typeof packet>>) => Object.fromEntries(INDUSTRIES.map((i) => [i, p.reports[i].losses.mandatory]));

  test('files of take B carry take B; without application runs everything is on hold', async () => {
    const p = await packet('B', true);
    assert.deepEqual(lost(p), { games: [], film: [], stage: [], architecture: [] });
    assert.deepEqual(INDUSTRIES.map((i) => p.reports[i].decision), ['hold', 'hold', 'hold', 'hold'], JSON.stringify(p.unresolved, null, 1));
  });
  test('files of take A passed off as B are caught where the change shows', async () => {
    const l = lost(await packet('A', true));
    assert.deepEqual(l.games, ['glb in the file: placement: crate: 0.5 m out of place']);
    assert.deepEqual([l.stage, l.architecture], [[], []]);
  });
  test('the old opening fault rejects architecture only', async () => {
    const p = await packet('B', false);
    assert.equal(p.reports.architecture.decision, 'reject');
    assert.ok(p.reports.architecture.losses.mandatory.some((x) => /openings: .* is not related to/.test(x)));
    assert.deepEqual([p.reports.games.decision, p.reports.stage.decision], ['hold', 'hold']);
  });

  test('the whole rehearsal with the product\u2019s own files, twice the same, and nobody has accepted it', { timeout: 180_000 }, async () => {
    const a = freeze(PLAIN, 'A'), b = applyChange(a, change(a), []), run = async () => {
      const f = await files(b, true), d = (file: any) => ({ take: b.digest, writer: 'scenographist', file }), { kind: _, evidenceB: __, ...rest } = complete(a, b, { assets: [], idOf: f.idOf, reviewers: {}, deliveries: { glb: d(f.glb), mvr: d(f.mvr), ifc: d(f.ifc) }, evidenceA: { rehearsal: rehearsal(a), control: CONTROL } });
      return rehearseHandoff({ ...rest, control: CONTROL, look: LOOK, view: VIEW, renderer: python ? drawing('sandbox') : null });
    };
    const [r, again] = [await run(), await run()], t = INDUSTRIES.map((i) => r.profiles[i].technical.state);
    assert.equal(again.digest, r.digest);
    // The product writes no USD here, so film has nothing to hand over. Its GLB and IFC also hold objects that the take does not list there, and nobody has said that they belong.
    assert.ok((['games', 'architecture'] as const).every((i) => r.profiles[i].technical.missing.every((x) => x.endsWith('arrived and is not in the take') || (!python && x === 'no picture was drawn'))));
    assert.deepEqual(t, ['incomplete', 'incomplete', python ? 'passed' : 'incomplete', 'incomplete'], JSON.stringify(r.profiles, null, 1));
    assert.ok(INDUSTRIES.every((i) => r.profiles[i].professional.state === 'blocked'));
    if (process.env.SCENO_HANDOFF_RECEIPT) writeFileSync(process.env.SCENO_HANDOFF_RECEIPT, `${JSON.stringify({ note: 'Written by tests/production/journey/product.test.ts from a made-up theatre. Digests of pictures hold for this kind of processor.', product: '0c376906', record: r }, null, 1)}\n`, { flag: 'wx' });
  });

  test('the product’s return comparison and this one agree on ready, unchanged, keep and conflict', async () => {
    const { compareExternalReturn } = await product.load('shared/export/external-return.ts'), { sealPublication } = await product.load('shared/export/take-publication.ts');
    const a = freeze(PLAIN, 'A'), b = applyChange(a, change(a), []), s = toProduct(a.scene), now = toProduct(b.scene), hash = 'c'.repeat(64);
    const manifest = {
      contract: 'scenographist.take-publication/v1', source: { system: 'scenographist-take', projectId: s.projectId, sceneId: s.id, takeId: 'A', takeNumber: 1, takeName: 'A', sceneRevision: 1, frozenAt: '2026-01-01T00:00:00Z' }, publisher: { service: 'scenographist', endpoint: 'scenographist-export' },
      frame: { units: 'metres', upAxis: 'Y', handedness: 'right', rotation: { units: 'degrees', order: 'XYZ' }, size: 'extents' }, materials: [], files: [{ path: 'scene.glb', writer: 'glb', fidelity: 'exact', bytes: 1, sha256: hash }],
      objects: s.objects.map((o, i) => ({ id: o.id, name: o.name, kind: o.kind, fidelity: 'exact', position_m: o.position, rotation_deg: o.rotation, size_m: o.size, materialId: null, layoutNode: i, assetRef: null })),
    };
    const digest = (await sealPublication!(manifest)).digest;
    assert.deepEqual((await product.load('shared/scene.ts'))['validateScene'](now), []);
    for (const [id, position, theirs, ours] of [['spot-1', [3.5, 4.5, 3], 'ready', 'ready'], ['crate', [2.5, 0.5, 1.5], 'unchanged', 'unchanged'], ['crate', [2, 0.5, 1.5], 'keep_local', 'keep-current'], ['crate', [3, 0.5, 1.5], 'conflict', 'conflict']] as const) {
      const t = await compareExternalReturn!(manifest, digest, now, { format: 'scenographist.external-return/1', sentDigest: digest, mode: 'editable', frame: 'metres-y-up-right-xyz', objects: [{ sourceId: id, occurrenceId: id, action: 'observe', properties: { position_m: xyz(position) } }] });
      const m = previewReturn(a, b, { sent: a.digest, by: { name: 'Blender', version: '5.3.1' }, rows: [{ id, fields: { position } }] });
      assert.deepEqual([t.findings.find((f: any) => f.occurrenceId === id).state, m.findings.find((f) => f.path === `things.${id}.position`)!.state], [theirs, ours]);
      // What did not come back is on hold for both; the product also counts its bar.
      assert.equal(t.findings.filter((f: any) => f.reason === 'omitted_from_return').length, m.findings.filter((f) => f.why === 'it did not come back').length + 1);
    }
  });
});
