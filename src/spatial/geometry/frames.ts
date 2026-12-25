/**
 * Units, axis frames and placements.
 *
 * A frame is a unit plus the direction of its right, up and back axes in the
 * canonical frame (right-handed, Y up, metres: the scene frame). Converting is
 * a signed axis permutation and an exact ratio of units. The determinant says
 * whether the change mirrors, and a mirror reverses triangle winding.
 */
import { GeometryError } from './contract.ts';
import { ONE, Q, ZERO, q3, toP3, type P3, type Q3 } from './exact.ts';
import { reversed, type Mesh } from './mesh.ts';

export type LengthUnit = 'm' | 'cm' | 'mm' | 'in' | 'ft';
/** Metres per unit, exact. The inch is 0.0254 m by definition. */
export const METRES: Readonly<Record<LengthUnit, Q>> = {
  m: ONE, cm: Q.dec('0.01'), mm: Q.dec('0.001'), in: Q.dec('0.0254'), ft: Q.dec('0.3048'),
};
export type Mat3<T = number> = readonly [readonly [T, T, T], readonly [T, T, T], readonly [T, T, T]];

export interface Frame {
  readonly name: string;
  readonly unit: LengthUnit;
  /** Rows map canonical coordinates to this frame's axes. Entries are 0 or ±1. */
  readonly axes: Mat3;
}
/** Scene, glTF and Three.js: right-handed, Y up. */
export const SCENE: Frame = { name: 'scene', unit: 'm', axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };
/** IFC, STEP, Blender: right-handed, Z up. (x, y, z) → (x, −z, y). */
export const Z_UP_M: Frame = { name: 'z-up-m', unit: 'm', axes: [[1, 0, 0], [0, 0, -1], [0, 1, 0]] };
/** MVR and GDTF exchange: the same axes in millimetres. */
export const Z_UP_MM: Frame = { ...Z_UP_M, name: 'z-up-mm', unit: 'mm' };
/** A left-handed Y-up engine frame: Z is flipped, so the change is a mirror. */
export const LEFT_HANDED_Y_UP: Frame = { name: 'left-handed-y-up', unit: 'm', axes: [[1, 0, 0], [0, 1, 0], [0, 0, -1]] };

export const determinant = (m: Mat3) =>
  m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
export const transpose = (m: Mat3): Mat3 => [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
export const multiply = (a: Mat3, b: Mat3): Mat3 =>
  a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j as 0] + r[1] * b[1][j as 0] + r[2] * b[2][j as 0])) as unknown as Mat3;
export const transform = (m: Mat3, v: P3): P3 =>
  m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as unknown as P3;

function checkFrame(f: Frame) {
  const signed = f.axes.every((r) => r.filter((x) => Math.abs(x) === 1).length === 1 && r.every((x) => x === 0 || Math.abs(x) === 1));
  if (!signed || Math.abs(determinant(f.axes)) !== 1) throw new GeometryError('MALFORMED_INPUT', `frame ${f.name} is not a signed axis permutation`);
  if (!Object.hasOwn(METRES, f.unit)) throw new GeometryError('UNIT_MISMATCH', `unknown unit ${f.unit}`);
}
export interface FrameChange {
  /** Applied to coordinates before the scale. */
  readonly axes: Mat3;
  readonly scale: Q;
  /** −1 when the change mirrors: windings must be reversed to keep faces outward. */
  readonly handedness: 1 | -1;
}
export function frameChange(from: Frame, to: Frame): FrameChange {
  checkFrame(from);
  checkFrame(to);
  const axes = multiply(to.axes, transpose(from.axes)).map((r) => r.map((x) => x + 0)) as unknown as Mat3;
  return { axes, scale: METRES[from.unit].div(METRES[to.unit]), handedness: determinant(axes) as 1 | -1 };
}
/** Exact conversion of a point. */
export function convertQ(p: Q3, c: FrameChange): Q3 {
  return c.axes.map((r) => r.reduce((s, x, i) => (x ? s.add(x > 0 ? p[i as 0]! : p[i as 0]!.neg()) : s), ZERO).mul(c.scale)) as unknown as Q3;
}
export const convertPoint = (p: P3, c: FrameChange): P3 => toP3(convertQ(q3(p), c));
/**
 * An orientation carried into another frame: C·R·Cᵀ. Renaming Euler angles is
 * not the same thing: a turn about scene Z becomes a turn about −Y in Z-up.
 */
export const convertOrientation = (r: Mat3, c: FrameChange): Mat3 => multiply(multiply(c.axes, r), transpose(c.axes));
/** Convert a mesh, reversing winding when the change mirrors, so it still bounds the same solid. */
export function convertMesh(m: Mesh, c: FrameChange): Mesh {
  const out = { vertices: m.vertices.map((v) => convertPoint(v, c)), triangles: m.triangles };
  return c.handedness < 0 ? reversed(out) : out;
}

/**
 * Scene rotation in degrees: X first, then Y, then Z, so R = Rz·Ry·Rx. Whole
 * quarter turns use exact 0 and ±1 instead of cos(90°) ≈ 6e-17.
 */
export function rotationXYZ(deg: P3): Mat3 {
  const cs = deg.map((d) => {
    if (!Number.isFinite(d)) throw new GeometryError('NON_FINITE', `angle ${d}`);
    if (Number.isInteger(d / 90)) return ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[(((d / 90) % 4) + 4) % 4]!;
    const a = (d * Math.PI) / 180;
    return [Math.cos(a), Math.sin(a)] as const;
  });
  const [[cx, sx], [cy, sy], [cz, sz]] = cs as unknown as [[number, number], [number, number], [number, number]];
  return multiply([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]], multiply([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], [[1, 0, 0], [0, cx, -sx], [0, sx, cx]]));
}

/** Placement: scale (may be negative, which mirrors), then rotate, then translate. */
export interface Placement {
  readonly position: P3;
  readonly rotation: Mat3;
  readonly scale: P3;
}
export const placement = (position: P3, deg: P3 = [0, 0, 0], scale: P3 = [1, 1, 1]): Placement => ({ position, rotation: rotationXYZ(deg), scale });
export const place = (p: P3, t: Placement): P3 => {
  const r = transform(t.rotation, [p[0] * t.scale[0], p[1] * t.scale[1], p[2] * t.scale[2]]);
  return [r[0] + t.position[0], r[1] + t.position[1], r[2] + t.position[2]];
};
/** Child-to-world through a chain of parents, innermost first. */
export const placeThrough = (p: P3, chain: readonly Placement[]): P3 => chain.reduce(place, p);
export const mirrors = (t: Placement) => determinant(t.rotation) * t.scale[0] * t.scale[1] * t.scale[2] < 0;
export function placeMesh(m: Mesh, t: Placement): Mesh {
  if (t.scale.some((s) => s === 0)) throw new GeometryError('MALFORMED_INPUT', 'a zero scale flattens the mesh');
  const out = { vertices: m.vertices.map((v) => place(v, t)), triangles: m.triangles };
  return mirrors(t) ? reversed(out) : out;
}
