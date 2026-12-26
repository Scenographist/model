/**
 * The pinned product as a geometry candidate. It only ever supplies observed values.
 *
 * Its volume and genus are numbers for any index list, so they are passed on only
 * for a mesh that this repository's own checks accept. The product's verdict is not
 * enough: at the pin it calls a doubled triangle watertight (#61).
 */
import { GeometryError } from './contract.ts';
import type { P2, P3 } from './exact.ts';
import { solidDefect, topology, type Mesh } from './mesh.ts';
import type { Polygon } from './polygon.ts';
import type { ProductSource } from './product-modules.ts';
import type { Candidate, PlacedBox } from './suite.ts';

type XZ = { x: number; z: number };
type XYZ = { x: number; y: number; z: number };
const xz = (p: P2): XZ => ({ x: p[0], z: p[1] });
const ring = (p: Polygon) => p.map(xz);
const xyz = (p: P3): XYZ => ({ x: p[0], y: p[1], z: p[2] });
const p3 = (v: XYZ): P3 => [v.x, v.y, v.z];
const object = (b: PlacedBox) => ({ position: xyz(b.centre), size: { width: b.size[0], height: b.size[1], depth: b.size[2] }, rotation: xyz(b.rotation) });
const arrays = (m: Mesh) => ({ vertices: m.vertices.map((v) => [...v]), triangles: m.triangles.map((t) => [...t]) });

export async function productCandidate(product: ProductSource): Promise<Candidate> {
  const [plan, planar, lens, oracle, analytic, scene] = await Promise.all([
    'shared/lens/experience/geometry.ts', 'shared/lens/experience/planar.ts', 'shared/lens/geometry.ts',
    'scripts/intelligence/geometry-oracles.mjs', 'shared/native-cad/analytic.ts', 'shared/scene.ts',
  ].map((p) => product.load(p))) as [any, any, any, any, any, any];
  return {
    source: { implementation: 'product:scenographist', version: product.sha, method: 'direct call into modules loaded from Git objects' },
    operations: {
      'polygon.area': (p) => plan.polygonArea(ring(p)),
      'polygon.valid': (p) => plan.validPolygon(ring(p)),
      'polygon.contains': (q, p) => plan.containsPoint(xz(q), ring(p)),
      'polygon.intersects': (a, b) => plan.polygonsIntersect(ring(a), ring(b)),
      'polygon.intersectionArea': (a, b) => planar.intersectionArea(ring(a), ring(b)),
      'polygon.distance': (a, b) => plan.polygonDistance(ring(a), ring(b)),
      'segment.relation': (a, b, c, d) => planar.segmentContact(xz(a), xz(b), xz(c), xz(d))?.kind ?? 'disjoint',
      'path.clearance': (path, obstacles) => plan.routeClearance(ring(path), obstacles.map(ring)),
      'rotation.apply': (deg, v) => p3(lens.rotate(xyz(v), xyz(deg))),
      'box.aabb': (b) => { const r = scene.objectBox(object(b)); return { min: p3(r.min), max: p3(r.max) }; },
      'aabb.overlapVolume': (a, b) => oracle.aabbIntersection({ min: [...a.min], max: [...a.max] }, { min: [...b.min], max: [...b.max] }).volume,
      'segment.boxEntry': (a, b, o) => lens.segmentHitsObject(xyz(a), xyz(b), object(o)) ?? -1,
      'mesh.volume': (m) => {
        const defect = solidDefect(m), raw = oracle.meshVolume(arrays(m)).volume;
        if (defect) throw new GeometryError('MALFORMED_INPUT', `no volume: ${defect}. The raw sum ${raw} is a diagnostic only`);
        return raw;
      },
      'mesh.watertight': (m) => oracle.meshTopology(arrays(m)).watertight,
      'mesh.genus': (m) => {
        const g = oracle.meshTopology(arrays(m)).genus;
        if (g === null || !topology(m).watertight) throw new GeometryError('MALFORMED_INPUT', 'genus is undefined for this mesh');
        return g;
      },
      'cylinder.volume': (radius, height) => analytic.evaluateAnalyticCad({
        version: 3, units: 'm', id: 'c', revision: 0, kind: 'cylinder', radius, height, tolerance: 1e-6, chordError: 0.01, maximumSegments: 4096,
        workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
      }).volumeM3,
      'frame.sceneToZUpMillimetres': (p) => oracle.sceneMetresToZUpMillimetres([...p]).point,
    },
  };
}
