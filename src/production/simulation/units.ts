/** Numbers that carry a unit. A bare number, a NaN or the wrong dimension is refused before any arithmetic. */
import { Refusal } from '../../core/refusal.ts';

export type Dimension = 'length' | 'time' | 'speed' | 'acceleration' | 'frequency' | 'rate' | 'power' | 'intensity' | 'illuminance' | 'luminous-intensity' | 'ratio';
const UNITS = {
  m: ['length', 1], cm: ['length', 0.01], mm: ['length', 0.001], s: ['time', 1], ms: ['time', 0.001], 'm/s': ['speed', 1], 'km/h': ['speed', 1 / 3.6], 'm/s2': ['acceleration', 1],
  Hz: ['frequency', 1], 'rad/s': ['rate', 1], W: ['power', 1], 'W/m2': ['intensity', 1], lx: ['illuminance', 1], cd: ['luminous-intensity', 1], '1': ['ratio', 1],
} as const satisfies Record<string, readonly [Dimension, number]>;
export type Unit = keyof typeof UNITS;
export interface Quantity { readonly value: number; readonly unit: Unit }
export const q = (value: number, unit: Unit): Quantity => ({ value, unit });
export const dimensionOf = (unit: Unit): Dimension => UNITS[unit][0];

export interface Bound { readonly above?: number; readonly atLeast?: number }
/** The value in SI units. */
export function si(x: Quantity, dimension: Dimension, what: string, bound: Bound = {}): number {
  if (typeof x !== 'object' || x === null || !Object.hasOwn(UNITS, x.unit)) throw new Refusal('MISSING_UNIT', `${what} has no known unit`);
  const [d, k] = UNITS[x.unit];
  if (d !== dimension) throw new Refusal('UNIT_MISMATCH', `${what} is a ${dimension}, not a ${d} (${x.unit})`);
  if (!Number.isFinite(x.value)) throw new Refusal('NOT_FINITE', `${what} is ${x.value}`);
  const v = x.value * k;
  if (bound.above !== undefined && !(v > bound.above)) throw new Refusal('OUT_OF_DOMAIN', `${what} must be above ${bound.above}, not ${v}`);
  if (bound.atLeast !== undefined && !(v >= bound.atLeast)) throw new Refusal('OUT_OF_DOMAIN', `${what} must be at least ${bound.atLeast}, not ${v}`);
  return v;
}

/**
 * Decibels of a ratio. Power and intensity use 10·log10, pressure and signal
 * gain use 20·log10. The caller has to say which: halving is −3.01 dB of
 * power and −6.02 dB of amplitude.
 */
export type LevelKind = 'power' | 'amplitude';
const FACTOR: Record<LevelKind, number> = { power: 10, amplitude: 20 };
export function toDb(ratio: number, kind: LevelKind): number {
  if (!Object.hasOwn(FACTOR, kind)) throw new Refusal('UNKNOWN_LEVEL_KIND', 'say whether the ratio is a power or an amplitude');
  if (!Number.isFinite(ratio) || !(ratio > 0)) throw new Refusal('OUT_OF_DOMAIN', `a level needs a positive ratio, not ${ratio}`);
  return FACTOR[kind] * Math.log10(ratio);
}
export function fromDb(db: number, kind: LevelKind): number {
  if (!Object.hasOwn(FACTOR, kind)) throw new Refusal('UNKNOWN_LEVEL_KIND', 'say whether the level is of a power or an amplitude');
  if (!Number.isFinite(db)) throw new Refusal('NOT_FINITE', `the level is ${db}`);
  return 10 ** (db / FACTOR[kind]);
}
