/**
 * Exact time. The product keeps two clocks: v1 at 705,600,000 ticks a second
 * and v2 at 48,000. One v2 tick is 14,700 v1 ticks. All arithmetic is on whole
 * numbers, so nothing here can drift. Anything that has to round says how.
 */
import { EvaluationRefused, problem } from '../../evaluation/contracts/check.ts';

export const V1_TICKS_PER_SECOND = 705_600_000;
export const V2_TICKS_PER_SECOND = 48_000;
export const V1_PER_V2 = 14_700;
export const MAX_V1_TICK = Math.floor(Number.MAX_SAFE_INTEGER / 2);
export const MAX_V2_TICK = Math.floor(MAX_V1_TICK / V1_PER_V2);
export const ROUNDINGS = ['floor', 'ceil', 'nearest'] as const;
/** `nearest` sends halves away from zero, as the product does. */
export type Rounding = (typeof ROUNDINGS)[number];
/** `num` frames every `den` seconds: 30000/1001 is NTSC 29.97. */
export interface Rational { num: number; den: number }

const refuse = (code: string, at: string, detail = ''): never => { throw new EvaluationRefused([problem(code, at, detail)]); };
const whole = (n: number, max: number, at: string): bigint => (Number.isSafeInteger(n) && n >= 0 && n <= max ? BigInt(n) : refuse('out-of-range', at, `a whole number from 0 to ${max}`));
export function rate(r: Rational, at = 'rate'): Rational {
  if (![r.num, r.den].every((x) => Number.isSafeInteger(x) && x >= 1 && x <= 1_000_000) || r.num / r.den > 1000) refuse('rate', at, 'whole parts from 1 to 1,000,000 and at most 1000 a second');
  return r;
}
function divide(n: bigint, d: bigint, rounding: Rounding): bigint {
  const q = n / d, r = n % d;
  if (r === 0n) return q;
  const up = n < 0n ? -1n : 1n;
  if (rounding === 'nearest') return (r < 0n ? -r : r) * 2n >= d ? q + up : q;
  if (rounding === 'floor') return n < 0n ? q - 1n : q;
  if (rounding === 'ceil') return n < 0n ? q : q + 1n;
  return refuse('rounding', 'rounding', String(rounding));
}
const within = (n: bigint, max: number, at: string): number => (n >= 0n && n <= BigInt(max) ? Number(n) : refuse('out-of-range', at));

export const v2ToV1 = (tick: number): number => Number(whole(tick, MAX_V2_TICK, 'v2 tick')) * V1_PER_V2;
/** Refuses a time that v2 cannot hold exactly, unless the caller names a rounding. */
export function v1ToV2(tick: number, rounding?: Rounding): number {
  const n = whole(tick, MAX_V1_TICK, 'v1 tick');
  if (!rounding && n % BigInt(V1_PER_V2) !== 0n) refuse('inexact', 'v1 tick', `${tick} is not a whole number of v2 ticks`);
  return within(divide(n, BigInt(V1_PER_V2), rounding ?? 'floor'), MAX_V2_TICK, 'v2 tick');
}
/** The v2 tick a frame starts on. Always from frame zero, never from a rounded previous frame. */
export const frameToTick = (frame: number, r: Rational, rounding: Rounding = 'nearest'): number =>
  within(divide(whole(frame, Number.MAX_SAFE_INTEGER, 'frame') * BigInt(rate(r).den) * BigInt(V2_TICKS_PER_SECOND), BigInt(r.num), rounding), MAX_V2_TICK, 'frame');
/** The frame playing at a tick, as in the product. To invert `frameToTick`, which rounds to nearest, ask for `nearest` here too. */
export const tickToFrame = (tick: number, r: Rational, rounding: Rounding = 'floor'): number =>
  Number(divide(whole(tick, MAX_V2_TICK, 'tick') * BigInt(rate(r).num), BigInt(r.den) * BigInt(V2_TICKS_PER_SECOND), rounding));
/** Whether every frame of this rate starts on a whole v2 tick. */
export const exactFrames = (r: Rational): boolean => (BigInt(rate(r).den) * BigInt(V2_TICKS_PER_SECOND)) % BigInt(r.num) === 0n;

/** Maps a source's own clock to show time: `show = showAt + (source − sourceAt) · num / den`. */
export interface ClockMap {
  sourceAt: number;
  showAt: number;
  /** Show ticks per source unit. */
  ratio: Rational;
  /** Source readings this calibration covers, inclusive. */
  valid: { from: number; to: number };
}
export function clockMapProblem(m: ClockMap): string | null {
  const ok = [m.sourceAt, m.showAt, m.valid.from, m.valid.to].every((x) => Number.isSafeInteger(x) && x >= 0) && [m.ratio.num, m.ratio.den].every((x) => Number.isSafeInteger(x) && x >= 1);
  return ok && m.valid.from <= m.valid.to ? null : 'whole anchors, a positive ratio and an ordered validity range are needed';
}
/** null when the reading lies outside the calibration. A calibration is never extended. */
export function sourceToShow(reading: number, m: ClockMap): number | null {
  if (!Number.isSafeInteger(reading) || reading < m.valid.from || reading > m.valid.to) return null;
  const n = BigInt(m.showAt) + divide((BigInt(reading) - BigInt(m.sourceAt)) * BigInt(m.ratio.num), BigInt(m.ratio.den), 'nearest');
  return n >= 0n && n <= BigInt(MAX_V2_TICK) ? Number(n) : null;
}

export interface SyncMark { id: string; frame: number | null; sample: number | null }
export interface Residual { id: string; frameTick: number | null; sampleTick: number | null; offsetTicks: number | null }
/**
 * How far apart picture and sound place the same event, in v2 ticks. Positive
 * means sound is later. This compares event times. It says nothing about when
 * a loudspeaker or fixture responds.
 */
export function avResiduals(marks: readonly SyncMark[], frames: Rational, sampleRate: number): { rows: Residual[]; unmatched: string[]; maxAbsTicks: number | null } {
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 1) refuse('rate', 'sampleRate');
  const rows = marks.map(({ id, frame, sample }): Residual => {
    const frameTick = frame === null ? null : frameToTick(frame, frames);
    const sampleTick = sample === null ? null : within(divide(whole(sample, Number.MAX_SAFE_INTEGER, 'sample') * BigInt(V2_TICKS_PER_SECOND), BigInt(sampleRate), 'nearest'), MAX_V2_TICK, 'sample');
    return { id, frameTick, sampleTick, offsetTicks: frameTick === null || sampleTick === null ? null : sampleTick - frameTick };
  });
  const offsets = rows.flatMap((r) => (r.offsetTicks === null ? [] : [Math.abs(r.offsetTicks)]));
  return { rows, unmatched: rows.filter((r) => r.offsetTicks === null).map((r) => r.id), maxAbsTicks: offsets.length ? Math.max(...offsets) : null };
}
