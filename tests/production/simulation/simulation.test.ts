import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arrivalSamples, arrivalTime, constantAcceleration, dampedOscillation, discShare, movingSource, oscillation, pointIlluminance, pointIntensity, standingWave, type Boundary, type State } from '../../../src/production/simulation/analytic.ts';
import { refine, type Refinement } from '../../../src/production/simulation/convergence.ts';
import { plan, report, requireV1, type Claim } from '../../../src/production/simulation/report.ts';
import { SOLVERS, integrate, random, sampleDisc, wave } from '../../../src/production/simulation/solve.ts';
import { fromDb, q, si, toDb, type Quantity } from '../../../src/production/simulation/units.ts';

const near = (a: number, b: number, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} against ${b}`);
const C = q(343, 'm/s'), FREE: Boundary = { kind: 'free-field' }, code = (c: string) => ({ code: c });

test('3.43 m at 343 m/s is 10 ms, or 480 samples at 48 kHz', () => {
  near(arrivalTime(q(3.43, 'm'), C), 0.01, 1e-17);
  near(arrivalTime(q(343, 'cm'), q(1234.8, 'km/h')), 0.01, 1e-16);
  assert.equal(arrivalSamples(q(3.43, 'm'), C, q(48000, 'Hz')).samples, 480);
  // 44.1 kHz: 441 samples. 5 m: 5/343·48000 = 699.708…, so rounding leaves −0.2915.
  assert.equal(arrivalSamples(q(3.43, 'm'), C, q(44100, 'Hz')).samples, 441);
  const r = arrivalSamples(q(5, 'm'), C, q(48000, 'Hz'));
  assert.equal(r.samples, 700);
  near(r.remainder, 240000 / 343 - 700, 1e-9);
  assert.equal(arrivalTime(q(0, 'm'), C), 0);
});

test('twice the distance is a quarter of the intensity, −6.02 dB, in a free field only', () => {
  const at = (r: number, b: Boundary = FREE) => pointIntensity(q(1, 'W'), [0, 1, 0], [r, 1, 0], b);
  near(at(1), 1 / (4 * Math.PI));
  for (const r of [0.1, 1, 7, 100]) near(at(2 * r) / at(r), 0.25, 1e-15);
  near(toDb(at(2) / at(1), 'power'), -6.020599913279624);
  // The same drop in pressure is a half, and needs the other convention to give the same number.
  near(toDb(0.5, 'amplitude'), toDb(0.25, 'power'));
  near(toDb(0.5, 'power'), -3.010299956639812);
  near(fromDb(-6, 'amplitude') ** 2, fromDb(-6, 'power'));
  // With a rigid floor 1 m below both: 1/r² + 1/(r² + 4). From 1 m to 2 m that is (1/4 + 1/8)/(1 + 1/5) = 0.3125.
  const floor: Boundary = { kind: 'rigid-floor', y: q(0, 'm') };
  near(at(2, floor) / at(1, floor), 0.3125, 1e-15);
});

test('light: inverse square, cosine, and the far limit of a disc', () => {
  const up = [0, 1, 0] as const;
  near(pointIlluminance(q(900, 'cd'), [0, 3, 0], [0, 0, 0], up), 100);
  // 3 up and 4 across: 5 m away, cosine 0.6.
  near(pointIlluminance(q(900, 'cd'), [4, 3, 0], [0, 0, 0], up), (900 * 0.6) / 25);
  assert.equal(pointIlluminance(q(900, 'cd'), [0, -3, 0], [0, 0, 0], up), 0);
  // R = d gives one half. At ten radii a point source is 1 % too bright.
  near(discShare(q(1, 'm'), q(1, 'm')), 0.5);
  near(0.01 / discShare(q(1, 'm'), q(10, 'm')), 1.01, 1e-12);
});

test('a moving source and a listener at rest', () => {
  const still = movingSource(C, [3.43, 0, 0], [0, 0, 0], [0, 0, 0], q(1, 's'));
  near(still.emitted, 0.99, 1e-12);
  assert.equal(still.pitchRatio, 1);
  // Coming at a tenth of the speed of sound, 1/(1 − 0.1); leaving, 1/(1 + 0.1).
  near(movingSource(C, [-1000, 0, 0], [34.3, 0, 0], [0, 0, 0], q(5, 's')).pitchRatio, 1 / 0.9);
  near(movingSource(C, [10, 0, 0], [34.3, 0, 0], [0, 0, 0], q(5, 's')).pitchRatio, 1 / 1.1);
  // The emission time satisfies its own definition, and passing at right angles gives no shift.
  const v = [20, 0, 0] as const, m = movingSource(C, [0, 0, 30], v, [0, 0, 0], q(30 / 343, 's'));
  near(m.emitted, 0, 1e-12);
  near(m.pitchRatio, 1, 1e-12);
  assert.throws(() => movingSource(C, [0, 0, 0], [343, 0, 0], [1, 0, 0], q(1, 's')), code('OUT_OF_DOMAIN'));
});

test('missing units, swapped units, zero distance, NaN and missing boundaries are refused', () => {
  assert.throws(() => arrivalTime(3.43 as unknown as Quantity, C), code('MISSING_UNIT'));
  assert.throws(() => arrivalTime(C, q(3.43, 'm')), code('UNIT_MISMATCH'));
  assert.throws(() => arrivalTime(q(NaN, 'm'), C), code('NOT_FINITE'));
  assert.throws(() => arrivalTime(q(-1, 'm'), C), code('OUT_OF_DOMAIN'));
  assert.throws(() => arrivalTime(q(1, 'm'), q(0, 'm/s')), code('OUT_OF_DOMAIN'));
  assert.throws(() => pointIntensity(q(1, 'W'), [0, 0, 0], [0, 0, 0], FREE), code('SINGULAR'));
  assert.throws(() => pointIlluminance(q(1, 'cd'), [0, 0, 0], [0, 0, 0], [0, 1, 0]), code('SINGULAR'));
  assert.throws(() => pointIntensity(q(1, 'W'), [0, 0, 0], [1, 0, 0], undefined), code('MISSING_BOUNDARY'));
  assert.throws(() => pointIntensity(q(1, 'W'), [0, NaN, 0], [1, 0, 0], FREE), code('NOT_FINITE'));
  assert.throws(() => wave({ length: 1, speed: 1, horizon: 1, cells: 8, courant: 0.5, ends: undefined, start: () => 0 }), code('MISSING_BOUNDARY'));
  assert.throws(() => toDb(0, 'power'), code('OUT_OF_DOMAIN'));
  assert.throws(() => toDb(1, undefined as never), code('UNKNOWN_LEVEL_KIND'));
  // A millimetre value labelled as metres stays a length; only the label can be checked.
  assert.equal(si(q(3430, 'mm'), 'length', 'x'), 3.43);
});

const W = 2, S0: State = { x: 1, v: 0 }, T = 2;
const run = (name: string, h: number, over: Partial<Refinement> = {}, a = (x: number) => -W * W * x) => {
  const steps = [h, h / 2, h / 4], end = oscillation(S0, W, T), s = SOLVERS[name]!;
  return refine({ solver: name, expectedOrder: s.order, steps, results: steps.map((x) => { const e = integrate(s.step, a, S0, T, x); return [e.x, e.v / W]; }), reference: { value: [end.x, end.v / W], source: 'closed-form', by: 'x0·cos ωt' }, tolerance: 0.1, ...over });
};

test('each integrator shows its own order at h, h/2 and h/4', () => {
  for (const name of Object.keys(SOLVERS)) { const r = run(name, 0.02); assert.equal(r.verdict, 'converged', `${name}: ${r.why}`); }
  assert.ok(run('rk4', 0.02).errors[2]! < 1e-8);
  // A named order that is not the real one is caught, as is a tolerance that is not met.
  assert.equal(run('explicit-euler', 0.02, { expectedOrder: 2 }).verdict, 'wrong-order');
  assert.equal(run('explicit-euler', 0.02, { tolerance: 1e-6 }).verdict, 'above-tolerance');
  // Verlet is exact under constant acceleration: 1.225 m dropped in 0.5 s at 9.8 m/s².
  const fall = [0.1, 0.05, 0.025].map((h) => integrate(SOLVERS['velocity-verlet']!.step, () => -9.8, { x: 2, v: 0 }, 0.5, h)), end = constantAcceleration({ x: 2, v: 0 }, -9.8, 0.5);
  near(end.x, 0.775);
  assert.equal(refine({ solver: 'velocity-verlet', expectedOrder: 2, steps: [0.1, 0.05, 0.025], results: fall.map((s) => [s.x, s.v]), reference: { value: [end.x, end.v], source: 'closed-form', by: 'x + vt + at²/2' }, tolerance: 1e-9 }).verdict, 'exact');
});

test('a damped oscillator agrees with its closed form', () => {
  const z = 0.1, want = dampedOscillation(S0, W, z, T), got = integrate(SOLVERS['rk4']!.step, (x, v) => -2 * z * W * v - W * W * x, S0, T, 0.005);
  near(got.x, want.x, 1e-9);
  near(got.v, want.v, 1e-9);
  near(dampedOscillation(S0, W, 0, T).x, oscillation(S0, W, T).x);
});

test('false convergence: runs that agree with each other and not with the reference', () => {
  // The stiffness is 2 % too high, so the solver closes on another oscillator.
  const r = run('rk4', 0.1, {}, (x) => -1.02 * W * W * x);
  assert.equal(r.verdict, 'wrong-limit');
  assert.ok(r.selfOrder! > 3.8 && Math.abs(r.orders[1]!) < 0.1);
  const base = { solver: 's', expectedOrder: 1, reference: { value: [1], source: 'closed-form', by: 'f' }, tolerance: 1 } as const;
  assert.throws(() => refine({ ...base, steps: [0.1], results: [[1]] }), code('TOO_FEW_LEVELS'));
  assert.throws(() => refine({ ...base, steps: [0.1, 0.05], results: [[1.1], [1.05]] }), code('TOO_FEW_LEVELS'));
  assert.throws(() => refine({ ...base, steps: [0.1, 0.1, 0.1], results: [[1], [1], [1]] }), code('INVALID_STEP'));
  assert.throws(() => refine({ ...base, reference: { value: [NaN], source: 'closed-form', by: 'f' }, steps: [4, 2, 1], results: [[1], [1], [1]] }), code('INVALID_REFERENCE'));
  assert.throws(() => refine({ ...base, reference: { value: [1], source: 'independent-solver', by: 's' }, steps: [4, 2, 1], results: [[1], [1], [1]] }), code('INVALID_REFERENCE'));
  // Crossing the answer by luck at one step does not pass.
  assert.equal(refine({ ...base, steps: [4, 2, 1], results: [[1.4], [1], [1.1]] }).verdict, 'below-rounding');
  assert.equal(refine({ ...base, steps: [4, 2, 1], results: [[1.4], [1.01], [1.1]] }).verdict, 'wrong-limit');
  assert.equal(refine({ ...base, steps: [4, 2, 1], results: [[1.4], [1.39], [1.2]] }).verdict, 'wrong-order');
});

/** An overflow is the largest size there is, not a missing one. */
const size = (x: number) => (Number.isFinite(x) ? Math.abs(x) : Infinity);
test('instability is named, on both sides of each limit', () => {
  // Bounded below ω·h = limit and growing above it.
  for (const [name, { step, limit }] of Object.entries(SOLVERS)) {
    const grow = (wh: number) => { let s = S0, top = 0; for (let i = 0; i < 4000; i++) { s = step(s, wh / W, (x) => -W * W * x); top = Math.max(top, size(s.x)); } return top; };
    if (limit) assert.ok(grow(limit * 0.98) < 20, name);
    assert.ok(grow(limit ? limit * 1.02 : 0.1) > 1e6, name);
  }
  assert.equal(run('explicit-euler', 0.5, { results: [0.5, 0.25, 0.125].map(() => [Infinity, 0]) }).verdict, 'unstable');
  assert.throws(() => integrate(SOLVERS['rk4']!.step, () => 0, S0, 1, 0.3), code('INVALID_STEP'));
});

const string = (cells: number, courant: number, ends: 'fixed' | 'free', horizon = 0.6) => wave({ length: 2, speed: 3, horizon, cells, courant, ends, start: (x) => standingWave(x, 0, 2, 3) });
const strings = (ends: 'fixed' | 'free', courant = 0.5) => { const cells = [20, 40, 80]; return refine({ solver: 'leapfrog', expectedOrder: 2, steps: cells.map((n) => 2 / n), results: cells.map((n) => { const u = string(n, courant, ends); return [5, 10, 15].map((k) => u[(k * n) / 20]!); }), reference: { value: [0.5, 1, 1.5].map((x) => standingWave(x, 0.6, 2, 3)), source: 'closed-form', by: 'sin·cos' }, tolerance: 1e-2 }); };

test('waves: second order with the right ends, and the wrong answer with the wrong ends', () => {
  const r = strings('fixed');
  assert.equal(r.verdict, 'converged', r.why);
  assert.notEqual(strings('free').verdict, 'converged');
  // Above a Courant number of 1 a grid-scale ripple takes over. A rounding error is enough to start it.
  const top = (courant: number) => Math.max(...string(80, courant, 'fixed', 8).map(size));
  assert.ok(top(0.95) < 1.01);
  assert.ok(top(1.1) > 1e6);
});

test('sampling: a stated seed repeats, another seed differs and still agrees', () => {
  assert.deepEqual([random(7)(), random(7)()].map((x) => x === random(7)()), [true, true]);
  const want = discShare(q(1, 'm'), q(2, 'm')), a = sampleDisc(1, 2, 20000, 1), b = sampleDisc(1, 2, 20000, 2);
  near(want, 0.2);
  assert.deepEqual(sampleDisc(1, 2, 20000, 1), a);
  assert.notEqual(a.mean, b.mean);
  for (const r of [a, b]) near(r.mean, want, 4 * r.standardError);
  // The spread falls with the square root of the count.
  near(sampleDisc(1, 2, 80000, 3).standardError / a.standardError, 0.5, 0.02);
  assert.throws(() => random(1.5), code('INVALID_SEED'));
});

const claim = (over: Partial<Claim> = {}): Claim => ({ id: 'spring', statement: 'position after 2 s', unit: 'm', assumptions: ['no damping', 'linear spring'], boundary: 'starts at 1 m, at rest', convention: 'x positive to the right', solver: { name: 'rk4', version: '1', step: 0.005, horizon: 2, seed: null }, expected: Math.cos(4), reference: 'x0·cos ωt', tolerance: 1e-6, ...over });

test('a report needs every assumption, keeps its tolerances fixed, and never passes on nothing', () => {
  const p = plan([claim()]), x = integrate(SOLVERS['rk4']!.step, (v) => -4 * v, S0, 2, 0.005).x, convergence = run('rk4', 0.02);
  assert.equal(report(p, p.digest, { spring: { value: x, convergence } }).status, 'pass');
  const why = (o: object, c = p) => { const r = report(c, c.digest, { spring: o as never }); assert.notEqual(r.status, 'pass'); return r.rows[0]!.why; };
  assert.match(why({ value: x }), /needs a refinement/);
  assert.match(why({ value: NaN, convergence }), /NaN/);
  assert.match(why({ value: x, convergence: run('velocity-verlet', 0.02) }), /the refinement is of velocity-verlet, not of rk4/);
  assert.match(why({ value: x, convergence: run('rk4', 0.1, {}, (v) => -4.08 * v) }), /wrong-limit/);
  assert.deepEqual([report(p, p.digest, {}).status, report(plan([]), plan([]).digest, {}).status], ['not-run', 'not-run']);
  // Tolerances cannot be widened after the result is known.
  assert.throws(() => report(plan([claim({ tolerance: 1 })]), p.digest, {}), code('PLAN_CHANGED'));
  assert.throws(() => report({ claims: [claim({ tolerance: 1 })], digest: p.digest }, p.digest, {}), code('PLAN_CHANGED'));
  for (const bad of [{ boundary: '' }, { assumptions: [] }, { convention: ' ' }, { tolerance: NaN }, { expected: Infinity }]) assert.throws(() => plan([claim(bad)]), code('INCOMPLETE_CLAIM'));
  const seeded = plan([claim({ solver: { name: 'sampler', version: '1', step: null, horizon: null, seed: 1 }, expected: 0.2, tolerance: 0.01 })]);
  assert.match(why({ value: 0.2, seed: 2 }, seeded), /seed 2, 1 was stated/);
  assert.equal(report(seeded, seeded.digest, { spring: { value: 0.2, seed: 1 } }).status, 'pass');
});

test('v1 envelopes have no domain for simulation', () => {
  assert.throws(() => requireV1({ schema: 'scenographist.render-sim-oracle/1' }), code('UNKNOWN_PAYLOAD'));
  for (const s of [undefined, 'toString', 'scenographist.audio-timing/2']) assert.throws(() => requireV1({ schema: s }), code('UNKNOWN_PAYLOAD'));
  assert.equal(requireV1({ schema: 'scenographist.audio-timing/1', receiver: null }), 'scenographist.audio-timing/1');
  assert.throws(() => requireV1({ schema: 'scenographist.audio-timing/1', receiver: 'Reaper' }), code('NOT_A_RECEIVER'));
});
