import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyDevice, compareKinds, compareRenders, comparisonProfile, imageProblems, sessionProblems, type ComparisonRequest, type LinearImage, type ViewportEvent } from '../../../src/production/render/index.ts';
import { codes, refusedWith } from '../../evaluation/contracts/helpers.ts';
import { BACKGROUND, BOXES, manifest, paint, render, request } from './helpers.ts';

// Each case here once gave a wrong answer or crashed. All were found by a separate review.
test('a software rasterizer or a processor is never called a physical GPU, and AMD hardware is', () => {
  const of = (vendor: string, adapter: string, driver: string) => classifyDevice({ executed: 'gpu', vendor, adapter, driver }).deviceClass;
  assert.equal(of('Intel Corporation', 'SWR (LLVM 9.0.1, 256 bits)', '3.3 Mesa 20.0.8'), 'software-gpu');
  for (const cpu of ['Intel(R) Xeon(R) CPU E5-2680', 'AMD EPYC 7B13', 'Intel(R) Core(TM) i7-9700', 'AMD Ryzen 9 5950X']) assert.equal(of(cpu.split(/[ (]/)[0]!, cpu, '1.0'), 'unknown', cpu);
  for (const gpu of ['AMD Radeon RX 6800', 'AMD Ryzen 7 with Radeon Graphics', 'Intel(R) Iris(R) Xe Graphics', 'NVIDIA GeForce RTX 4070']) assert.equal(of(gpu.split(/[ (]/)[0]!, gpu, 'AMD Software: Adrenalin Edition 24.1.1'), 'physical-gpu', gpu);
  assert.equal(of('AMD', 'AMD Software Rasterizer', '1.0'), 'software-gpu');
});

test('an event the check does not know blocks the frame', () => {
  const m = manifest(paint()), at = (extra: unknown[], before: unknown[] = []): string[] => codes(sessionProblems([{ type: 'context-created', generation: 1 }, { type: 'scene-applied', generation: 1, revision: m.scene.revision, sceneDigest: m.scene.digest }, ...before, { type: 'asset-uploaded', generation: 1, assetId: 'poster', digest: m.assets[0]!.digest }, ...extra, { type: 'frame-captured', generation: 1, captureId: m.id }] as ViewportEvent[], m));
  assert.deepEqual(at([]), []);
  const odd = [{ type: 'asset-upload-failed', generation: 1, assetId: 'poster', digest: m.assets[0]!.digest }, { type: 'asset-disposed', generation: 1, assetId: 'poster', digest: m.assets[0]!.digest }, { type: 'context-lost' }, { type: 'context-lost', generation: '1' }, null];
  for (const x of odd) assert.deepEqual(at([x]), ['unknown-event']);
  assert.ok(at([{ type: 'context-lost', generation: 2 }]).includes('generation-order'));
  assert.deepEqual(codes(sessionProblems('none' as unknown as ViewportEvent[], m)), ['session-unreadable']);
});

test('an incomplete request is refused or blocked, not thrown', () => {
  const good = render(paint()), q = request(good, good);
  for (const x of [null, {}, { ...q, candidate: null }]) assert.throws(() => compareRenders(x as unknown as ComparisonRequest), refusedWith('request'));
  for (const c of [{}, { manifest: null, image: good.image }, { ...good, image: undefined }, { ...good, image: { ...good.image, objects: undefined } }]) assert.equal(compareRenders({ ...q, candidate: c } as unknown as ComparisonRequest).status, 'blocked');
  assert.deepEqual(codes(imageProblems({ width: 1, height: 1 } as LinearImage, 'x')), ['image-shape']);
});

test('an object that grows out of the size exemption is judged', () => {
  const screw = (n: number) => ({ id: 'screw', x: 72, y: 32, w: n, h: n, color: BACKGROUND }), a = render(paint([...BOXES, screw(3)])), b = render(paint([...BOXES, screw(20)]));
  assert.equal(compareRenders(request(a, a)).status, 'accepted');
  for (const q of [request(a, b), request(b, a)]) assert.ok(compareRenders(q).findings.some((f) => f.at === 'screw' && f.code === 'shape-changed'));
});

test('an object too small to judge is named, and the shapes are not called equal when it may have moved', () => {
  const picture = (at: number): LinearImage => ({ width: 200, height: 200, objects: ['wall', 'bead'], linear: new Float32Array(120_000).fill(0.5), ids: Int32Array.from({ length: 40_000 }, (_, i) => (i % 200 >= at && i % 200 < at + 3 && i >= 20_000 && i < 21_000 ? 1 : 0)) });
  const limits = comparisonProfile('offline-still-cpu'), moved = compareKinds(picture(3), picture(150), limits), same = compareKinds(picture(3), picture(3), limits);
  assert.deepEqual([moved.geometry.equal, moved.geometry.findings, moved.geometry.elsewhere, moved.geometry.notJudged], [false, [], 30, ['bead']]);
  assert.deepEqual([same.geometry.equal, same.geometry.notJudged], [true, ['bead']]);
});
