/** Closed forms. Each states what has to be true for it to hold; a caller that leaves the boundary out is refused. */
import { Refusal } from '../../core/refusal.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { si, type Quantity } from './units.ts';

export type Boundary = { readonly kind: 'free-field' } | { readonly kind: 'rigid-floor'; readonly y: Quantity };
function boundary(b: Boundary | undefined): Boundary {
  if (!b || (b.kind !== 'free-field' && b.kind !== 'rigid-floor')) throw new Refusal('MISSING_BOUNDARY', 'state the boundary: free-field or rigid-floor');
  return b;
}

/** t = d / c in a still, uniform medium. */
export const arrivalTime = (distance: Quantity, speed: Quantity) => si(distance, 'length', 'distance', { atLeast: 0 }) / si(speed, 'speed', 'speed of sound', { above: 0 });
/** Whole samples until the arrival, and what the rounding leaves out. */
export function arrivalSamples(distance: Quantity, speed: Quantity, sampleRate: Quantity) {
  const exact = arrivalTime(distance, speed) * si(sampleRate, 'frequency', 'sample rate', { above: 0 }), samples = Math.round(exact);
  return { samples, remainder: exact - samples };
}

/** I = P / (4πr²): an ideal point source that radiates evenly, with nothing around it. A rigid floor adds the energy of a mirror source, without interference. */
export function pointIntensity(power: Quantity, source: P3, listener: P3, where: Boundary | undefined): number {
  const p = si(power, 'power', 'power', { above: 0 }), b = boundary(where), from = (s: P3) => {
    const r2 = (s[0] - listener[0]) ** 2 + (s[1] - listener[1]) ** 2 + (s[2] - listener[2]) ** 2;
    if (!Number.isFinite(r2)) throw new Refusal('NOT_FINITE', 'a position is not finite');
    if (r2 === 0) throw new Refusal('SINGULAR', 'a point source has no intensity at its own position');
    return p / (4 * Math.PI * r2);
  };
  if (b.kind === 'free-field') return from(source);
  const y = si(b.y, 'length', 'floor height');
  if (source[1] < y || listener[1] < y) throw new Refusal('OUT_OF_DOMAIN', 'the source and the listener have to be above the floor');
  return from(source) + from([source[0], 2 * y - source[1], source[2]]);
}
/** E = I·cosθ / r² from a point source, on a surface with the given unit normal. Light from behind gives 0. */
export function pointIlluminance(intensity: Quantity, light: P3, point: P3, normal: P3): number {
  const i = si(intensity, 'luminous-intensity', 'intensity', { above: 0 }), d = light.map((x, k) => x - point[k]!), r = Math.hypot(...d), n = Math.hypot(...normal);
  if (!Number.isFinite(r) || !(Math.abs(n - 1) < 1e-9)) throw new Refusal('OUT_OF_DOMAIN', 'the normal has to be a unit vector and the positions finite');
  if (r === 0) throw new Refusal('SINGULAR', 'the light is on the surface point');
  return (i * Math.max(0, (d[0]! * normal[0] + d[1]! * normal[1] + d[2]! * normal[2]) / r)) / (r * r);
}
/** On the axis of an evenly bright disc: E / (πL) = R² / (R² + d²). Far away this is the point source's inverse square. */
export const discShare = (radius: Quantity, distance: Quantity) => { const R = si(radius, 'length', 'radius', { above: 0 }), d = si(distance, 'length', 'distance', { above: 0 }); return (R * R) / (R * R + d * d); };

/**
 * Sound that reaches a listener at rest at time t left the moving source at τ, where
 * c·(t − τ) = |s + v·τ − l|. The received pitch is f / (1 + ṙ/c), ṙ being how fast the distance grows at τ.
 */
export function movingSource(speed: Quantity, start: P3, velocity: P3, listener: P3, time: Quantity) {
  const c = si(speed, 'speed', 'speed of sound', { above: 0 }), t = si(time, 'time', 'time'), v2 = velocity.reduce((a, x) => a + x * x, 0);
  if (![...start, ...velocity, ...listener].every(Number.isFinite)) throw new Refusal('NOT_FINITE', 'a position or velocity is not finite');
  if (!(v2 < c * c)) throw new Refusal('OUT_OF_DOMAIN', 'the source has to be slower than sound');
  const d = start.map((x, k) => x - listener[k]!), a = c * c - v2, b = c * c * t + d.reduce((s, x, k) => s + x * velocity[k]!, 0), k = c * c * t * t - d.reduce((s, x) => s + x * x, 0);
  const emitted = (b - Math.sqrt(b * b - a * k)) / a, at = d.map((x, i) => x + velocity[i]! * emitted), distance = Math.hypot(...at);
  const receding = distance === 0 ? 0 : at.reduce((s, x, i) => s + x * velocity[i]!, 0) / distance;
  return { emitted, distance, pitchRatio: 1 / (1 + receding / c) };
}

export interface State { readonly x: number; readonly v: number }
/** x″ = a. */
export const constantAcceleration = (s: State, a: number, t: number): State => ({ x: s.x + s.v * t + (a * t * t) / 2, v: s.v + a * t });
/** x″ = −ω²x. */
export const oscillation = (s: State, w: number, t: number): State => ({ x: s.x * Math.cos(w * t) + (s.v / w) * Math.sin(w * t), v: -s.x * w * Math.sin(w * t) + s.v * Math.cos(w * t) });
/** x″ = −2ζωx′ − ω²x for 0 ≤ ζ < 1. */
export function dampedOscillation(s: State, w: number, z: number, t: number): State {
  const wd = w * Math.sqrt(1 - z * z), b = (s.v + z * w * s.x) / wd, e = Math.exp(-z * w * t), c = Math.cos(wd * t), n = Math.sin(wd * t);
  return { x: e * (s.x * c + b * n), v: e * ((b * wd - z * w * s.x) * c - (s.x * wd + z * w * b) * n) };
}
/** A string of length L held at both ends: u = sin(mπx/L)·cos(mπct/L). */
export const standingWave = (x: number, t: number, L: number, c: number, m = 1) => Math.sin((m * Math.PI * x) / L) * Math.cos((m * Math.PI * c * t) / L);
