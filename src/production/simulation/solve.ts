/** Step integrators and a one-dimensional wave solver, with their stability limits. */
import { Refusal } from '../../core/refusal.ts';
import type { State } from './analytic.ts';

export type Acceleration = (x: number, v: number) => number;
export type Integrator = (s: State, h: number, a: Acceleration) => State;
/** Expected order of the global error, and the largest ω·h that keeps an undamped oscillator bounded. */
export const SOLVERS: Readonly<Record<string, { step: Integrator; order: number; limit: number }>> = {
  'explicit-euler': { step: (s, h, a) => ({ x: s.x + h * s.v, v: s.v + h * a(s.x, s.v) }), order: 1, limit: 0 },
  'semi-implicit-euler': { step: (s, h, a) => { const v = s.v + h * a(s.x, s.v); return { x: s.x + h * v, v }; }, order: 1, limit: 2 },
  'velocity-verlet': { step: (s, h, a) => { const v = s.v + (h / 2) * a(s.x, s.v), x = s.x + h * v; return { x, v: v + (h / 2) * a(x, v) }; }, order: 2, limit: 2 },
  rk4: {
    step: (s, h, a) => {
      const f = (p: State): State => ({ x: p.v, v: a(p.x, p.v) }), on = (k: State, c: number): State => ({ x: s.x + c * k.x, v: s.v + c * k.v });
      const k1 = f(s), k2 = f(on(k1, h / 2)), k3 = f(on(k2, h / 2)), k4 = f(on(k3, h));
      return { x: s.x + (h / 6) * (k1.x + 2 * k2.x + 2 * k3.x + k4.x), v: s.v + (h / 6) * (k1.v + 2 * k2.v + 2 * k3.v + k4.v) };
    }, order: 4, limit: 2 * Math.SQRT2,
  },
};
/** Runs a whole number of steps, so that every refinement ends at the same moment. */
export function integrate(step: Integrator, a: Acceleration, s0: State, horizon: number, h: number): State {
  const n = Math.round(horizon / h);
  if (!(h > 0) || !(horizon > 0) || n < 1 || Math.abs(n * h - horizon) > 1e-9 * horizon) throw new Refusal('INVALID_STEP', `${horizon} s is not a whole number of ${h} s steps`);
  if (n > 5_000_000) throw new Refusal('LIMIT_EXCEEDED', `${n} steps`);
  let s = s0;
  for (let i = 0; i < n; i++) s = step(s, h, a);
  return s;
}

export type Ends = 'fixed' | 'free';
/** Leapfrog for u_tt = c²·u_xx, started at rest. It is stable only while c·dt/dx ≤ 1. Returns u at the horizon. */
export function wave(o: { length: number; speed: number; horizon: number; cells: number; courant: number; ends: Ends | undefined; start: (x: number) => number }): Float64Array {
  if (o.ends !== 'fixed' && o.ends !== 'free') throw new Refusal('MISSING_BOUNDARY', 'state what happens at the ends: fixed or free');
  if (!(o.courant > 0) || !(o.cells >= 4) || !Number.isInteger(o.cells)) throw new Refusal('INVALID_STEP', 'the grid is not usable');
  const dx = o.length / o.cells, steps = Math.round((o.horizon * o.speed) / (o.courant * dx)), r2 = ((o.speed * o.horizon) / steps / dx) ** 2, n = o.cells;
  let now = Float64Array.from({ length: n + 1 }, (_, i) => o.start(i * dx)), before: Float64Array = new Float64Array(n + 1);
  const bend = (u: Float64Array, i: number) => (o.ends === 'free' && (i === 0 || i === n) ? 2 * (u[i === 0 ? 1 : n - 1]! - u[i]!) : u[i - 1]! - 2 * u[i]! + u[i + 1]!);
  for (let k = 0; k < steps; k++) {
    const next = new Float64Array(n + 1);
    for (let i = 0; i <= n; i++) next[i] = o.ends === 'fixed' && (i === 0 || i === n) ? 0 : k === 0 ? now[i]! + (r2 / 2) * bend(now, i) : 2 * now[i]! - before[i]! + r2 * bend(now, i);
    [before, now] = [now, next];
  }
  return now;
}

/** SplitMix32: a stated seed gives the same samples on every machine. */
export function random(seed: number): () => number {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Refusal('INVALID_SEED', 'the seed has to be a whole number of 32 bits');
  let s = seed >>> 0;
  return () => { s = (s + 0x9e3779b9) >>> 0; let z = s; z = Math.imul(z ^ (z >>> 16), 0x21f0aaad); z = Math.imul(z ^ (z >>> 15), 0x735a2d97); return ((z ^ (z >>> 15)) >>> 0) / 4294967296; };
}
/**
 * On-axis irradiance of an evenly bright disc over πL, by sampling its area.
 * Each sample is (d²/(d² + ρ²)²)·R². Its mean is R²/(R² + d²).
 */
export function sampleDisc(radius: number, distance: number, samples: number, seed: number): { mean: number; standardError: number } {
  if (!Number.isInteger(samples) || samples < 2) throw new Refusal('INVALID_STEP', 'an error estimate needs at least two samples');
  const next = random(seed);
  let mean = 0, m2 = 0;
  for (let i = 1; i <= samples; i++) { const y = (distance * distance * radius * radius) / (distance * distance + next() * radius * radius) ** 2, d = y - mean; mean += d / i; m2 += d * (y - mean); }
  return { mean, standardError: Math.sqrt(m2 / (samples - 1) / samples) };
}
