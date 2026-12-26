/**
 * The exact reference, wrapped as a candidate so that the hand-derived cases
 * can judge it before it is trusted to judge anything else.
 */
import { aabbOverlap } from './bounds.ts';
import { GeometryError, checkCoordinates } from './contract.ts';
import { q2, type P3 } from './exact.ts';
import { SCENE, Z_UP_MM, convertPoint, frameChange, rotationXYZ, transform, transpose } from './frames.ts';
import { booleanVolumes, topology, volumeQ } from './mesh.ts';
import {
  containment, intersectionAreaQ, locate, pointSegmentDistance, polygonDefect, requireSimple, roundOffsetArea, segmentRelation, signedArea, type Polygon,
} from './polygon.ts';
import type { Candidate, PlacedBox } from './suite.ts';

const edges = (p: Polygon) => p.map((a, i) => [a, p[(i + 1) % p.length]!] as const);
/** Exact contact test, then the smallest endpoint-to-segment distance. */
function polygonGap(a: Polygon, b: Polygon): number {
  if (containment(a, b) !== 'disjoint' || containment(b, a) !== 'disjoint') return 0;
  return Math.min(
    ...a.flatMap((p) => edges(b).map(([u, v]) => pointSegmentDistance(p, u, v))),
    ...b.flatMap((p) => edges(a).map(([u, v]) => pointSegmentDistance(p, u, v))),
  );
}

function requireBox(b: PlacedBox): void {
  checkCoordinates([b.centre, b.size]);
  if (b.size.some((x) => x < 0)) throw new GeometryError('MALFORMED_INPUT', `box size ${b.size.join(' × ')}`);
}

export const exactReference: Candidate = {
  source: { implementation: 'model:exact-rational', version: '1', method: 'exact rational predicates; floats only for square roots and trigonometry' },
  operations: {
    'polygon.area': (p) => { requireSimple(p); return signedArea(p).abs().toNumber(); },
    'polygon.valid': (p) => polygonDefect(p) === null,
    'polygon.contains': (q, p) => { requireSimple(p); return locate(q, p) !== 'outside'; },
    'polygon.intersects': (a, b) => containment(a, b) !== 'disjoint',
    'polygon.intersectionArea': (a, b) => intersectionAreaQ(a, b).toNumber(),
    'polygon.distance': polygonGap,
    'segment.relation': (a, b, c, d) => segmentRelation(q2(a), q2(b), q2(c), q2(d)),
    'path.clearance': (path, obstacles) => {
      if (path.length < 2 || !obstacles.length) throw new GeometryError('MALFORMED_INPUT', 'a clearance needs a path and an obstacle');
      let least = Infinity;
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1]!, b = path[i]!;
        for (const o of obstacles) {
          if (locate(a, o) !== 'outside' || locate(b, o) !== 'outside') return 0;
          for (const [u, v] of edges(o)) {
            if (segmentRelation(q2(a), q2(b), q2(u), q2(v)) !== 'disjoint') return 0;
            least = Math.min(least, pointSegmentDistance(a, u, v), pointSegmentDistance(b, u, v), pointSegmentDistance(u, a, b), pointSegmentDistance(v, a, b));
          }
        }
      }
      return least;
    },
    'rotation.apply': (deg, v) => transform(rotationXYZ(deg), v),
    'box.aabb': (b) => {
      requireBox(b);
      const r = rotationXYZ(b.rotation);
      const e = r.map((row) => row.reduce((n, x, i) => n + (Math.abs(x) * b.size[i as 0]!) / 2, 0));
      return { min: b.centre.map((c, i) => c - e[i]!) as unknown as P3, max: b.centre.map((c, i) => c + e[i]!) as unknown as P3 };
    },
    'aabb.overlapVolume': (a, b) => aabbOverlap(a, b).volume.toNumber(),
    'segment.boxEntry': (from, to, b) => {
      requireBox(b);
      checkCoordinates([from, to]); // a comparison with NaN is false, which would read as a miss
      const inv = transpose(rotationXYZ(b.rotation));
      const local = (p: P3) => transform(inv, [p[0] - b.centre[0], p[1] - b.centre[1], p[2] - b.centre[2]]);
      const a = local(from), c = local(to);
      let t0 = 0, t1 = 1;
      for (const k of [0, 1, 2] as const) {
        const d = c[k] - a[k], h = b.size[k] / 2;
        if (d === 0) { if (Math.abs(a[k]) > h) return -1; continue; }
        const u = (-h - a[k]) / d, v = (h - a[k]) / d;
        t0 = Math.max(t0, Math.min(u, v));
        t1 = Math.min(t1, Math.max(u, v));
      }
      return t0 <= t1 ? t0 : -1;
    },
    'mesh.volume': (m) => volumeQ(m).toNumber(),
    'mesh.watertight': (m) => topology(m).watertight,
    'mesh.genus': (m) => {
      const g = topology(m).genus;
      if (g === null) throw new GeometryError('MALFORMED_INPUT', 'genus is defined for watertight meshes only');
      return g;
    },
    'mesh.unionVolume': (a, b) => booleanVolumes(a, b).union.toNumber(),
    'mesh.intersectionVolume': (a, b) => booleanVolumes(a, b).intersection.toNumber(),
    'cylinder.volume': (r, h) => {
      checkCoordinates([[r, h]]);
      if (r <= 0 || h <= 0) throw new GeometryError('MALFORMED_INPUT', `cylinder of radius ${r} and height ${h}`);
      return Math.PI * r * r * h;
    },
    'polygon.offsetArea': roundOffsetArea,
    'frame.sceneToZUpMillimetres': (p) => convertPoint(p, frameChange(SCENE, Z_UP_MM)),
  },
};
