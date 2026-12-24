// The pinned product's oracle libraries and listener, against the closed forms here.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { arrivalSamples, oscillation, pointIlluminance } from '../../../src/production/simulation/analytic.ts';
import { refine } from '../../../src/production/simulation/convergence.ts';
import { V1_PAYLOADS } from '../../../src/production/simulation/report.ts';
import { q, toDb } from '../../../src/production/simulation/units.ts';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';

const found = productFromEnvironment(), skip = 'unavailable' in found ? `candidate not run: ${found.unavailable}` : false, product = found as ProductSource;
const near = (a: number, b: number, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} against ${b}`), ORACLES = 'scripts/intelligence/domain/oracles';

describe('pinned product oracles and listener', { skip }, () => {
  test('its integrators show their stated orders against our closed form', async () => {
    const lib: any = await product.load(`${ORACLES}/render-sim/reference.mjs`), sys = lib.oscillator(2), end = oscillation({ x: 1, v: 0 }, 2, 2);
    near(sys.exact(1, 0, 2).x, end.x);
    for (const [name, step] of Object.entries(lib.INTEGRATORS)) {
      const n = [100, 200, 400], r = refine({ solver: `product:${name}`, expectedOrder: lib.EXPECTED_ORDER[name], steps: n.map((k) => 2 / k), results: n.map((k) => { const s = lib.integrate(step, sys.accel, { x: 1, v: 0 }, 2, k); return [s.x, s.v / 2]; }), reference: { value: [end.x, end.v / 2], source: 'closed-form', by: 'x0·cos ωt' }, tolerance: 0.1 });
      assert.equal(r.verdict, 'converged', `${name}: ${r.why}`);
    }
  });
  test('its floor light follows inverse square and cosine', async () => {
    const lib: any = await product.load(`${ORACLES}/render-sim/reference.mjs`), at = (y: number, x = 0) => lib.refFloorRadiance({ albedo: 1, ambient: 0, exposure: 1, light: { position: [x, y, 0], intensityCd: 900, color: 1 }, point: [0, 0, 0] });
    near(at(6) / at(3), 0.25);
    near(at(3, 4) * Math.PI, pointIlluminance(q(900, 'cd'), [4, 3, 0], [0, 0, 0], [0, 1, 0]), 1e-12);
  });
  test('its sample clock and listener: 480 samples, half the gain at twice the distance, and no fall inside 1 m', async () => {
    const audio: any = await product.load(`${ORACLES}/audio-interop/reference.mjs`), sound: any = await product.load('shared/sound/listener.ts');
    assert.equal(Number(audio.refSample(10, 1000, 48000)), arrivalSamples(q(3.43, 'm'), q(343, 'm/s'), q(48000, 'Hz')).samples);
    const model = { refDistanceM: 1, maxDistanceM: 50, rolloff: 1 }, g = (d: number) => sound.distanceGain(d, model);
    near(g(8) / g(4), 0.5);
    near(toDb((g(8) / g(4)) ** 2, 'power'), toDb(0.5, 'amplitude'));
    // The product limits its curve, so inverse square holds only between those limits.
    assert.deepEqual([g(0.25), g(0.5), g(100) / g(50)], [1, 1, 1]);
    near(sound.dbToGain(-6), 10 ** (-6 / 20));
    const ears = sound.listenerFromCamera({ position: [0, 0, 0], target: [0, 0, -1] }), heard = sound.spatialise(ears, { x: 3, y: 0, z: -4 }, model), ref = audio.refHeard({ x: 3, y: 0, z: -4 }, { x: 0, y: 0, z: 0 });
    // Right 3 of 5 metres: pan 0.6 at a gain of 0.2.
    for (const r of [heard, ref]) { near(r.pan, 0.6); near(r.gain, 0.2); near(r.left ** 2 + r.right ** 2, 0.04); }
    // At the listener's own position the pan is the centre and the gain is 1.
    const here = sound.spatialise(ears, { x: 0, y: 0, z: 0 }, model);
    assert.deepEqual([here.pan, here.gain], [0, 1]);
    assert.throws(() => g(NaN), RangeError);
  });
  test('the envelope document still lists the payloads and the refusal', () => {
    const text = product.text('docs/intelligence/domain-envelopes.md');
    for (const p of V1_PAYLOADS) assert.ok(text.includes(`\`${p}\``), p);
    assert.match(text, /`scenographist\.render-sim-oracle\/1` is refused/);
  });
});
