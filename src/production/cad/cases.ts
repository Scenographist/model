/**
 * Four authored shapes with their answers worked out by hand. Metres, z up.
 *
 *   block     1 × 2 × 3 = 6 m³
 *   wall      4 × 3 × 0.2 − 1 × 2 × 0.2 = 2.4 − 0.4 = 2.0 m³, and the opening is related to it
 *   bore      0.5 × 0.4 × 0.02 − π·0.1²·0.02 m³, one bore in two half-cylinder faces
 *   assembly  an L of 3 units on a frame that is turned 90° and then moved
 */
import type { P3 } from '../../spatial/geometry/exact.ts';
import type { CadPart, CadRecord, Expectation, ShapeForm, Site } from './contract.ts';

export const boxCorners = (a: P3, b: P3): P3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [0, 1, 2].map((k) => ((i >> k) & 1 ? b[k] : a[k])) as unknown as P3);
const base = { voids: [], parents: [], site: null, tolerance: { lengthM: 1e-6, volumeRel: 1e-9, angleDeg: 1e-6 }, healingLimitM: 1e-6 } satisfies Partial<Expectation>;

export const BLOCK: Expectation = { ...base, parts: [{ id: 'block', name: 'Block', solid: 'exact', volumeM3: 6, corners: boxCorners([0, 0, 0], [1, 2, 3]) }] };

export const WALL_ID = '0WallWallWallWallWall1', OPENING_ID = '0OpenOpenOpenOpenOpen1';
export const SITE: Site = { crs: 'EPSG:25832', east: 500_000, north: 4_500_000, elevation: 110, rotationDeg: 30, scale: 1.0002 };
export const WALL: Expectation = {
  ...base, site: SITE, voids: [{ host: WALL_ID, opening: OPENING_ID }],
  parts: [
    { id: WALL_ID, name: 'Wall', className: 'IFCWALL', solid: 'exact', volumeM3: 2, corners: boxCorners([-2, -0.1, 0], [2, 0.1, 3]) },
    { id: OPENING_ID, name: 'Window', className: 'IFCOPENINGELEMENT', solid: 'exact', volumeM3: 0.4, corners: boxCorners([-0.5, -0.1, 0.5], [0.5, 0.1, 2.5]) },
  ],
};
export const BORE_VOLUME = 0.5 * 0.4 * 0.02 - Math.PI * 0.1 ** 2 * 0.02;
export const BORE: Expectation = { ...base, parts: [{ id: 'panel', name: 'Panel', solid: 'exact', volumeM3: BORE_VOLUME, curvedFaces: 2 }] };

/** An n-sided prism standing in for the bore removes less than the circle: (n/2)·r²·sin(2π/n) against π·r². */
export const facetedBoreVolume = (n: number) => 0.5 * 0.4 * 0.02 - (n / 2) * 0.1 ** 2 * Math.sin((2 * Math.PI) / n) * 0.02;

/** L profile (0,0)-(2,0)-(2,1)-(1,1)-(1,2)-(0,2), 1 m high: 3 m³. Turned 90° about z, (x, y) goes to (−y, x); then moved by (10, 5, 0). */
const L: readonly (readonly [number, number])[] = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
export const L_PROFILE = L;
export const ASSEMBLY: Expectation = {
  ...base, parents: [{ child: 'l-1', parent: 'frame' }],
  parts: [{ id: 'l-1', name: 'Bracket', solid: 'exact', volumeM3: 3, corners: L.flatMap(([x, y]): P3[] => [[10 - y, 5 + x, 0], [10 - y, 5 + x, 1]]) }],
};

/** A record that meets an expectation exactly, to be damaged by a test. */
export function faithful(e: Expectation, form: ShapeForm = 'exact-solid'): CadRecord {
  return {
    reader: { name: 'synthetic', version: '1', mode: 'ran-here' }, inputSha256: null, declaredUnit: 'm', voids: e.voids, parents: e.parents, site: e.site, healing: null, problems: [],
    parts: e.parts.map((p): CadPart => ({ id: p.id, name: p.name, className: p.className ?? null, shape: { form, volumeM3: p.volumeM3, defect: null, corners: p.corners ?? [], faces: { planar: 6, curved: p.curvedFaces ?? 0 } } })),
  };
}
