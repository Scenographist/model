/** Each side of an image is checked by itself, before anything is converted (#439). All pixels are synthetic. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EvaluationRefused } from '../../../src/evaluation/contracts/index.ts';
import { compareKinds, compareRenders, comparisonProfile, fromDisplay, imageProblems, linearDigest, type LinearImage } from '../../../src/production/render/index.ts';
import { MAX_PIXELS } from '../../../src/production/render/manifest.ts';
import { manifest, paint, render, request } from './helpers.ts';

const codes = (e: { code: string }[]) => e.map((x) => x.code);
const refused = (e: unknown): boolean => e instanceof EvaluationRefused && e.found.length === 1 && e.found[0]!.code === 'image-shape';
const background = (n: number) => new Int32Array(n).fill(-1);
/** The compiler refuses most of these. At run time they arrive from JSON or from code without types. */
const linear = (width: unknown, height: unknown, n = 4) => ({ width, height, linear: new Float32Array(n * 3), ids: background(n), objects: [] }) as unknown as LinearImage;
const display = (width: unknown, height: unknown, rgb: unknown = new Uint8Array(12), ids: unknown = background(4), objects: unknown = []) => fromDisplay(rgb as Uint8Array, width as number, height as number, ids as Int32Array, objects as string[]);

/** Every pair but the last three groups multiplies to the four pixels that the buffers hold, or is coerced to a number. */
const BAD: [unknown, unknown][] = [
  [0.5, 8], [8, 0.5], [-2, -2], [-1, -4], ['2', 2], [2, '2'], ['2', '2'], [[2], 2], [{ valueOf: () => 2 }, 2], [true, 4], [4, true],
  [null, 4], [4, null], [undefined, 4], [false, 4], [0, 4], [4, 0], [-0, 4], [2n, 2n], [2n, 2], [Symbol('2'), 2],
  [NaN, 4], [4, NaN], [Infinity, 4], [4, Infinity], [Infinity, 0], [-Infinity, -Infinity],
  [2 ** 53, 1], [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER], [1e200, 1e200], [2 ** 32, 2 ** 32], [MAX_PIXELS + 1, 1], [1, MAX_PIXELS + 1],
];

test('a side that is not a positive whole number is refused, whatever the product is', () => {
  assert.deepEqual(imageProblems(linear(2, 2), 'x'), []);
  assert.deepEqual(display(2, 2).linear, new Float32Array(12));
  for (const [w, h] of BAD) {
    const name = `${typeof w} ${String(w)} by ${typeof h} ${String(h)}`;
    assert.deepEqual(codes(imageProblems(linear(w, h), 'x')), ['image-shape'], name);
    assert.throws(() => display(w, h), refused, name);
  }
});

test('buffers that do not fit the sides, or are of another kind, are refused', () => {
  for (const n of [0, 11, 13, 16]) {
    assert.throws(() => display(2, 2, new Uint8Array(n)), refused, `${n} display bytes`);
    assert.deepEqual(codes(imageProblems({ ...linear(2, 2), linear: new Float32Array(n) }, 'x')), ['image-shape'], `${n} linear values`);
  }
  for (const n of [0, 3, 5]) {
    assert.throws(() => display(2, 2, undefined, background(n)), refused, `${n} mask entries`);
    assert.deepEqual(codes(imageProblems({ ...linear(2, 2), ids: background(n) }, 'x')), ['image-shape'], `${n} mask entries`);
  }
  for (const rgb of [null, new Array(12).fill(0), new Float32Array(12), new Uint16Array(12), { length: 12 }, 'x'.repeat(12)]) assert.throws(() => display(2, 2, rgb), refused);
  for (const ids of [null, [-1, -1, -1, -1], new Float32Array(4), { length: 4 }]) assert.throws(() => display(2, 2, new Uint8Array(12), ids), refused);
  for (const objects of [null, 'floor', [1], { length: 0 }]) assert.throws(() => display(2, 2, new Uint8Array(12), background(4), objects), refused);
  for (const image of [null, undefined, 4, 'image', []]) assert.deepEqual(codes(imageProblems(image as unknown as LinearImage, 'x')), ['image-shape']);
});

test('a refused image is never converted', (t) => {
  // Both the table and the pixels are made with it, so one call would show.
  const convert = t.mock.method(Float32Array, 'from', () => { throw new Error('converted'); });
  for (const [w, h] of BAD) assert.throws(() => display(w, h), refused);
  assert.throws(() => display(2, 2, new Uint8Array(13)), refused);
  assert.throws(() => display(2, 2, new Uint8Array(12), background(3)), refused);
  assert.throws(() => display(MAX_PIXELS + 1, 1, new Uint8Array((MAX_PIXELS + 1) * 3), background(MAX_PIXELS + 1)), refused);
  assert.equal(convert.mock.callCount(), 0);
  assert.throws(() => display(2, 2), /converted/);
});

test('ordinary shapes pass, up to exactly the largest', () => {
  for (const [w, h] of [[1, 1], [2, 5], [5, 2], [1, 7], [96, 64], [4096, 2304], [2304, 4096], [MAX_PIXELS, 1]] as const) {
    assert.deepEqual(imageProblems({ width: w, height: h, linear: new Float32Array(w * h * 3), ids: background(w * h), objects: [] }, 'x'), [], `${w} by ${h}`);
  }
  const most = fromDisplay(new Uint8Array(MAX_PIXELS * 3).fill(255), 4096, 2304, background(MAX_PIXELS), []);
  assert.deepEqual([most.width, most.height, most.linear.length, most.linear[0], most.linear.at(-1)], [4096, 2304, MAX_PIXELS * 3, 1, 1]);
});

test('the digests of valid images are the ones from before', () => {
  // Written down at 487f474a, before the check of each side.
  const ramp = Uint8Array.from({ length: 6 * 4 * 3 }, (_, i) => (i * 37) % 256), ids = Int32Array.from({ length: 24 }, (_, i) => (i % 3) - 1);
  assert.equal(linearDigest(fromDisplay(ramp, 6, 4, ids, ['floor', 'wall'])), 'a6a71c34549d5699f40a1e54c33142be76cf3dbb7adfa3bce62b7d967d34a4f2');
  assert.equal(linearDigest(fromDisplay(ramp, 4, 6, ids, ['floor', 'wall'])), '084f68053e1a3e9289b2de12c1e1f6d3465a18b34eaf3151c7e651d69dfb8f0d');
  assert.equal(linearDigest(paint()), '865075a5e1313c0f299984251e66b66417d59506742f9d37bcf84d482a210509');
});

test('a comparison is blocked by a side of the image, and still by a side of the manifest', () => {
  const good = render(paint()), n = good.image.width * good.image.height;
  assert.equal(compareRenders(request(good, good)).status, 'accepted');
  for (const [w, h] of [[0.5, n * 2], [-good.image.width, -good.image.height], [String(good.image.width), good.image.height]] as unknown as [number, number][]) {
    const image = { ...good.image, width: w, height: h }, report = compareRenders({ ...request(good, good), candidate: { ...good, image } });
    assert.equal(report.status, 'blocked');
    assert.deepEqual(codes(report.blockers), ['image-shape']);
    assert.deepEqual([report.candidate.linear, report.stages.structural], ['', 'not-run']);
    // Two images that are wrong in the same way agree with each other, and are refused too.
    for (const first of [good.image, image]) assert.throws(() => compareKinds(first, image, comparisonProfile('offline-still-cpu')), EvaluationRefused);
    const said = compareRenders({ ...request(good, good), candidate: { ...good, manifest: manifest(good.image, { width: w, height: h }) } });
    assert.equal(said.status, 'blocked');
    assert.ok(codes(said.blockers).includes('resolution'));
  }
});
