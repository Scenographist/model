// The pinned product's own writers and stored reader runs. Skipped, with the reason, without a product repository.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BORE_VOLUME, SITE, boxCorners } from '../../../src/production/cad/cases.ts';
import type { Expectation } from '../../../src/production/cad/contract.ts';
import { gradeCad } from '../../../src/production/cad/grade.ts';
import { readIfc } from '../../../src/production/cad/ifc.ts';
import { fromFreecadStep, fromIfcOpenShell, fromOcpReadback } from '../../../src/production/cad/records.ts';
import { readStep } from '../../../src/production/cad/step.ts';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import { placement, placeThrough } from '../../../src/spatial/geometry/frames.ts';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';

const found = productFromEnvironment(), skip = 'unavailable' in found ? `candidate not run: ${found.unavailable}` : false, product = found as ProductSource;
const near = (a: number | null, b: number, tol: number) => assert.ok(a !== null && Math.abs(a - b) <= tol, `${a} against ${b}`);
const tolerance = { lengthM: 1e-6, volumeRel: 1e-9, angleDeg: 1e-6 };
const object = (id: string, kind: string, parentId: string | null, position: object, size: object, params = {}) => ({
  id, parentId, name: id, group: 'set', role: '', kind, params, position, size, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, provenance: 'exact',
});
const scene = {
  id: 'fixture', projectId: 'fixture', title: 'Wall', discipline: 'architecture', bounds: { width: 6, height: 4, depth: 6 }, revision: 1, settings: {}, materials: [],
  objects: [
    object('wall', 'wall', null, { x: 0, y: 1.5, z: 0 }, { width: 4, height: 3, depth: 0.2 }),
    object('window', 'opening', 'wall', { x: 0, y: 1.5, z: 0 }, { width: 1, height: 2, depth: 0.2 }, { type: 'window' }),
  ],
};
const FIXTURE = 'scripts/intelligence/fixtures/int-09';

describe('pinned product CAD and BIM output', { skip }, () => {
  const write = async (site?: object) => {
    const ifc = await product.load('worker/services/export/ifc.ts');
    const id = (o: string) => ifc['ifcGuid'](`${scene.id}:object:${o}`) as string, wall = id('wall'), opening = id('window');
    const want: Expectation = {
      site: site ? SITE : null, tolerance, healingLimitM: 0, parents: [{ child: wall, parent: ifc['ifcGuid']('fixture:hierarchy:wall') }, { child: opening, parent: ifc['ifcGuid']('fixture:hierarchy:wall') }], voids: [{ host: wall, opening }],
      parts: [
        { id: wall, name: 'wall', className: 'IFCWALL', solid: 'exact', volumeM3: 2, corners: boxCorners([-2, -0.1, 0], [2, 0.1, 3]) },
        { id: opening, name: 'window', className: 'IFCOPENINGELEMENT', solid: 'exact', volumeM3: 0.4, corners: boxCorners([-0.5, -0.1, 0.5], [0.5, 0.1, 2.5]) },
      ],
    };
    const got = readIfc(ifc['writeIfc'](scene, '2026-01-01T00:00:00Z', site));
    return { got, grade: gradeCad(want, got) };
  };

  test('with a site datum the wall is cut and related: full', async () => {
    const { got, grade } = await write({ crs: SITE.crs, east_m: SITE.east, north_m: SITE.north, elevation_m: SITE.elevation, rotation_deg: SITE.rotationDeg, scale: SITE.scale });
    near(got.parts[0]!.shape.volumeM3, 2, 1e-12);
    assert.equal(grade.fidelity, 'full', JSON.stringify(grade.aspects));
  });

  test('historical regression, reproduced at the pin: without a site datum the opening is lost', async () => {
    const { got, grade } = await write();
    assert.equal(got.voids.length, 0);
    assert.deepEqual(got.parts.map((p) => p.className), ['IFCBUILDINGELEMENTPROXY', 'IFCBUILDINGELEMENTPROXY']);
    // The wall stays whole and the window becomes a second solid inside it.
    near(got.parts[0]!.shape.volumeM3, 2.4, 1e-12);
    assert.equal(grade.fidelity, 'partial');
    assert.deepEqual(Object.entries(grade.aspects).filter(([, a]) => a.status === 'fail').map(([k]) => k), ['classes', 'volume', 'openings']);
  });

  test('build-sheet STEP: names in the file, lost in FreeCAD 1.1.3, geometry kept', () => {
    // Deck 2.4 × 1.2 × 0.1 m on a frame 2.4 × 1.2 × 0.3 m.
    const want: Expectation = {
      voids: [], parents: [], site: null, tolerance, healingLimitM: 0,
      parts: [
        { id: 'Deck', name: 'Deck', solid: 'exact', volumeM3: 0.288, corners: boxCorners([-1.2, 0, 0.3], [1.2, 1.2, 0.4]) },
        { id: 'Frame', name: 'Frame', solid: 'exact', volumeM3: 0.864, corners: boxCorners([-1.2, 0, 0], [1.2, 1.2, 0.3]) },
      ],
    };
    assert.equal(gradeCad(want, readStep(product.text(`${FIXTURE}/step/platform.step`))).fidelity, 'full');
    const stored = gradeCad(want, fromFreecadStep(JSON.parse(product.text('docs/receiving/2026-12-10-step-freecad.json')), 'A', 'platform'));
    assert.deepEqual([stored.aspects.volume.status, stored.aspects.placement.status, stored.aspects.names.status, stored.fidelity], ['pass', 'pass', 'fail', 'partial']);
  });

  test('nested, turned and bored STEP assembly: hand values, this reader and stored OCCT 7.9.3 agree', () => {
    const got = readStep(product.text(`${FIXTURE}/native/native-rig.step`)), occt = fromOcpReadback(JSON.parse(product.text(`${FIXTURE}/native/readback.json`)));
    assert.equal(got.inputSha256, occt.inputSha256, 'both read the same bytes');
    const volumes = { 'base-instance': 0.6 * 0.3 * 0.1, 'panel-a': BORE_VOLUME, 'panel-b': BORE_VOLUME };
    for (const [id, v] of Object.entries(volumes)) for (const r of [got, occt]) near(r.parts.find((p) => p.id === id)!.shape.volumeM3, v, 1e-13);
    assert.deepEqual(got.parts.map((p) => p.shape.faces.curved), [0, 2, 2]);
    assert.deepEqual(got.parents, [{ child: 'base-instance', parent: 'rig' }, { child: 'panel-a', parent: 'rig' }, { child: 'rotated-group', parent: 'rig' }, { child: 'panel-b', parent: 'rotated-group' }]);
    // The recipe is y-up metres. A panel corner (x, y, z) in its own workplane goes through each scene transform and then to (x, z, y).
    const chain = [placement([0.25, 0.75, 1.5], [20, 30, 40]), placement([10, 0, 5], [0, 90, 0])], b = got.parts[2]!.shape.corners;
    for (const c of boxCorners([-0.25, -0.2, 0], [0.25, 0.2, 0.02])) {
      const [x, y, z] = placeThrough(c, chain), at: P3 = [x, z, y];
      assert.ok(b.some((q) => Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2]) < 1e-9), `${at.join()} is not a corner`);
    }
  });

  test('a stored kernel tessellation is a mesh, so it cannot stand for the exact solid', () => {
    const r = fromIfcOpenShell(JSON.parse(product.text('docs/receiving/2026-12-10-ifc-file-validity.json'))), deck = r.parts.find((p) => p.name === 'deck')!;
    const g = gradeCad({ voids: [], parents: [], site: null, tolerance, healingLimitM: 0, parts: [{ id: deck.id, name: 'deck', solid: 'exact', volumeM3: 12.8 }] }, r);
    assert.deepEqual([g.aspects.volume.status, g.aspects.solids.status], ['pass', 'fail']);
  });
});
