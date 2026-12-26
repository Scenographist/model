import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import { classifyDevice, compareRenders, comparisonProfile, fromDisplay, linearDigest, PROFILES, profileDigest, sessionProblems, srgbDecode, srgbEncode, supportedClaim, validateManifest, type DeviceReport, type RenderManifest, type Triple, type ViewportEvent } from '../../../src/production/render/index.ts';
import { lab } from '../../../src/production/render/perceptual.ts';
import { codes } from '../../evaluation/contracts/helpers.ts';
import { BOXES, manifest, paint, render, request, W, H } from './helpers.ts';

const reference = () => render(paint());
const against = (candidate: ReturnType<typeof render>) => compareRenders(request(reference(), candidate));
const findings = (r: { findings: { code: string }[] }) => [...new Set(r.findings.map((f) => f.code))].sort();

test('a repeated render is accepted and claims only what a test double can show', () => {
  const r = against(render(paint()));
  assert.deepEqual([r.status, r.stages, r.findings, r.blockers], ['accepted', { structural: 'pass', numeric: 'pass', perceptual: 'pass' }, [], []]);
  assert.equal(r.evidenceClass, 'synthetic');
  assert.match(r.claim, /nothing about a renderer/);
  // Listing objects in another order changes neither the image nor the result.
  const p = paint(), order = [2, 0, 1];
  const reordered = { ...p, objects: order.map((k) => p.objects[k]!), ids: p.ids.map((x) => (x < 0 ? -1 : order.indexOf(x))) };
  assert.equal(against(render(reordered)).status, 'accepted');
});

test('missing, extra and moved objects are rejected although the whole image looks nearly the same', () => {
  const missing = against(render(paint(BOXES.filter((b) => b.id !== 'lamp'))));
  assert.deepEqual([missing.status, findings(missing), missing.findings[0]!.at], ['rejected', ['missing-object'], 'lamp']);
  assert.ok(missing.overall.globalMeanAbs! < 0.02 && missing.overall.meanSsim! > 0.9, JSON.stringify(missing.overall));
  assert.deepEqual([missing.stages.numeric, missing.stages.perceptual], ['not-run', 'not-run']);
  const extra = against(render(paint([...BOXES, { id: 'ladder', x: 80, y: 50, w: 6, h: 6, color: [0.021, 0.021, 0.026] }])));
  assert.deepEqual(findings(extra), ['extra-object']);
  const moved = against(render(paint(BOXES.map((b) => (b.id === 'plinth' ? { ...b, x: b.x + 2 } : b)))));
  assert.ok(findings(moved).includes('object-moved') && !findings(moved).includes('camera-drift'));
});

test('an undeclared camera drift is rejected and named; a declared one is blocked', () => {
  const r = against(render(paint(BOXES, { dx: 1 })));
  assert.equal(r.status, 'rejected');
  assert.ok(findings(r).includes('camera-drift'), findings(r).join());
  const m = manifest(paint());
  const declared = against(render(paint(), { camera: { ...m.camera, target: [0.05, 1, 0] } }));
  assert.deepEqual([declared.status, codes(declared.blockers)], ['blocked', ['camera-differs']]);
});

test('colour errors are caught per object, per tile and per pixel, and wrong transforms are named', () => {
  const tint = against(render(paint(BOXES.map((b) => (b.id === 'lamp' ? { ...b, color: [0.9, 0.85, 0.52] as Triple } : b)))));
  assert.deepEqual([tint.status, findings(tint), tint.findings[0]!.at], ['rejected', ['object-colour'], 'lamp']);
  // One wrong 3×3 patch on the wall: invisible in any mean.
  const patch = against(render(paint(BOXES, { pixel: (c, x, y) => (x >= 17 && x < 20 && y >= 9 && y < 12 ? [c[0] + 0.3, c[1], c[2]] : c) })));
  assert.ok(findings(patch).includes('tile-colour') && findings(patch).includes('pixel-colour'));
  assert.ok(patch.overall.globalMeanAbs! < 0.001 && patch.overall.meanSsim! > 0.99, JSON.stringify(patch.overall));
  for (const [f, words] of [[srgbEncode, /display-encoded/], [srgbDecode, /decoded twice/]] as const) {
    const wrong = against(render(paint(BOXES, { pixel: (c) => c.map(f) as Triple })));
    assert.match(wrong.findings.find((x) => x.code === 'colour-transform')!.detail, words);
  }
  const swapped = against(render(paint(BOXES, { pixel: ([r, g, b]) => [b, g, r] })));
  assert.match(swapped.findings.find((x) => x.code === 'colour-transform')!.detail, /swapped/);
});

test('the perceptual stage catches what passes the linear limits in the dark', () => {
  // 0.002 of linear light is small in absolute terms and clearly visible near black.
  const dark = [{ id: 'floor', x: 4, y: 4, w: 80, h: 50, color: [0.001, 0.001, 0.001] as Triple }];
  const a = render(paint(dark)), b = render(paint(dark, { pixel: (c, _x, _y, id) => (id ? [0.0029, 0.0005, 0.0029] : c) }));
  const r = compareRenders(request(a, b));
  assert.deepEqual([r.stages.structural, r.stages.numeric, r.stages.perceptual], ['pass', 'pass', 'fail']);
  assert.ok(findings(r).includes('tile-colour-difference'));
});

test('anything that makes the pair incomparable blocks before a pixel is judged', () => {
  const m = manifest(paint());
  const cases: [string, Partial<RenderManifest>][] = [
    ['scene-differs', { scene: { ...m.scene, revision: 4 } }], ['assets-differs', { assets: [{ id: 'poster', digest: sha256('poster-v1') }] }], ['lights-differs', { lights: [] }],
    ['color-differs', { color: { ...m.color, view: 'AgX' } }], ['exposure-differs', { exposure: 1.1 }], ['tonemap-differs', { toneMap: 'aces' }], ['seed-differs', { seed: 8 }], ['samples-differs', { samples: 4 }],
    ['environment-differs', { environment: sha256('sky') }], ['frame-differs', { frame: 1 }], ['resolution', { width: 48 }], ['unknown-version', { runtime: { ...m.runtime, version: 'unknown' } }],
    ['unknown-version', { renderer: { ...m.renderer, version: 'latest' } }], ['unknown-version', { toneMap: 'default' }], ['output-changed', { output: { linearDigest: sha256('other'), fileSha256: null } }],
    ['evidence-class', { evidenceClass: 'measured' }], ['nothing-executed', { device: { ...m.device, executed: 'none' } }],
  ];
  for (const [code, over] of cases) {
    const r = against(render(paint(), over));
    assert.equal(r.status, 'blocked', code);
    assert.ok(codes(r.blockers).includes(code), `${code}: ${codes(r.blockers).join()}`);
    assert.deepEqual([r.findings, r.overall.meanSsim], [[], null]);
  }
  const half = { ...paint(), width: W / 2, height: H * 2 };
  assert.ok(codes(against(render(half)).blockers).includes('width-differs'));
  const nan = paint(); nan.linear[5] = NaN;
  assert.ok(codes(against(render(nan)).blockers).includes('non-finite-pixels'));
});

test('neither the reference nor the thresholds can move with a run', () => {
  const q = request(reference(), render(paint(BOXES.slice(0, 2))));
  const before = digest([q.reference.manifest, linearDigest(q.reference.image)]);
  assert.equal(compareRenders(q).status, 'rejected');
  assert.equal(digest([q.reference.manifest, linearDigest(q.reference.image)]), before);
  // Replacing the reference by the failing candidate is blocked, because the approved digest is another one.
  assert.deepEqual(codes(compareRenders({ ...q, reference: q.candidate }).blockers), ['reference-changed']);
  assert.deepEqual(codes(compareRenders({ ...q, approvedProfile: sha256('looser') }).blockers), ['thresholds-changed']);
  assert.throws(() => { (PROFILES[0]!.numeric as { maxAbs: number }).maxAbs = 1; }, TypeError);
  assert.deepEqual(codes(compareRenders({ ...q, profileId: 'made-up' }).blockers), ['unknown-profile']);
});

test('device names are read strictly, software first, and a wrong claim is caught', () => {
  const gpu = (adapter: string | null, driver: string | null = '550.1', vendor: string | null = null): DeviceReport => ({ executed: 'gpu', vendor, adapter, driver });
  const rows: [DeviceReport, string][] = [
    [gpu('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', '5.0.0', 'Google Inc. (Google)'), 'software-gpu'],
    [gpu('llvmpipe (LLVM 17.0.6, 256 bits)'), 'software-gpu'], [gpu('Microsoft Basic Render Driver', '10.0', 'Intel'), 'software-gpu'],
    [gpu('NVIDIA RTX A4000'), 'physical-gpu'], [gpu('NVIDIA RTX A4000', null), 'unknown'], [gpu('virgl (AMD Radeon)'), 'unknown'], [gpu('Mystery 9000'), 'unknown'], [gpu(null), 'unknown'],
    [{ executed: 'cpu', vendor: null, adapter: null, driver: null }, 'cpu'], [{ executed: 'none', vendor: 'NVIDIA', adapter: 'RTX', driver: '1' }, 'unavailable'], [{ executed: 'mock', vendor: 'NVIDIA', adapter: 'RTX', driver: '1' }, 'synthetic'],
  ];
  for (const [r, want] of rows) assert.equal(classifyDevice(r).deviceClass, want, JSON.stringify(r));
  const im = paint(), base = manifest(im, { evidenceClass: 'measured', request: { backend: 'gpu', fallbackAllowed: false } });
  const lie = { ...base, device: { ...gpu('llvmpipe (LLVM 17)'), claimed: 'physical-gpu' as const } };
  assert.deepEqual(codes(validateManifest(lie)), ['misreported-device']);
  assert.deepEqual(codes(validateManifest({ ...base, device: { ...gpu('NVIDIA RTX', null), claimed: 'physical-gpu' as const } })), ['misreported-device', 'unknown-device', 'absent-driver'].sort());
  const cpu = { executed: 'cpu' as const, vendor: null, adapter: null, driver: null, claimed: 'cpu' as const };
  assert.deepEqual(codes(validateManifest({ ...base, device: cpu })), ['unapproved-fallback']);
  assert.deepEqual(validateManifest({ ...base, device: cpu, request: { backend: 'gpu', fallbackAllowed: true } }), []);
  assert.match(supportedClaim({ ...base, device: { ...gpu('NVIDIA RTX'), claimed: 'physical-gpu' } }), /not attested/);
  assert.match(supportedClaim({ ...base, device: { ...gpu('SwiftShader'), claimed: 'software-gpu' } }), /nothing about GPU hardware/);
});

test('a profile applies only to its own workload and device pair', () => {
  const im = paint(), measured = (device: RenderManifest['device'], backend: 'cpu' | 'gpu') => render(im, { evidenceClass: 'measured', device, request: { backend, fallbackAllowed: false } });
  const cpu = measured({ executed: 'cpu', vendor: null, adapter: null, driver: null, claimed: 'cpu' }, 'cpu');
  const hw = measured({ executed: 'gpu', vendor: 'NVIDIA', adapter: 'RTX', driver: '550.1', claimed: 'physical-gpu' }, 'gpu');
  assert.equal(compareRenders(request(cpu, cpu)).status, 'accepted');
  assert.deepEqual(codes(compareRenders(request(cpu, hw)).blockers), ['profile-does-not-apply']);
  assert.deepEqual(codes(compareRenders(request(cpu, reference())).blockers), ['mixed-evidence', 'profile-does-not-apply']);
});

test('a viewport frame needs a session log that rules out a lost context and a stale texture', () => {
  const im = paint(), m = manifest(im, { workload: 'viewport-webgl' });
  const boot = (g: number, texture = m.assets[0]!.digest, revision = 3): ViewportEvent[] => [
    { type: 'context-created', generation: g }, { type: 'scene-applied', generation: g, revision, sceneDigest: m.scene.digest }, { type: 'asset-uploaded', generation: g, assetId: 'poster', digest: texture },
  ];
  const shot = (g: number): ViewportEvent => ({ type: 'frame-captured', generation: g, captureId: m.id });
  const lost: ViewportEvent = { type: 'context-lost', generation: 1 }, back: ViewportEvent = { type: 'context-restored', generation: 1 };
  assert.deepEqual(sessionProblems([...boot(1), shot(1)], m), []);
  assert.deepEqual(sessionProblems([...boot(1), lost, back, ...boot(2), shot(2)], m), []);
  const rows: [string, ViewportEvent[]][] = [
    ['captured-after-context-loss', [...boot(1), lost, shot(1)]],
    ['captured-after-context-loss', [...boot(1), lost, back, shot(1)]],
    ['captured-from-old-context', [...boot(1), lost, ...boot(2), shot(1)]],
    ['stale-texture', [...boot(1, sha256('poster-v1')), shot(1)]],
    ['asset-not-uploaded', [...boot(1), lost, back, ...boot(2).slice(0, 2), shot(2)]],
    ['stale-scene', [...boot(1, undefined, 2), shot(1)]],
    ['scene-not-applied', [...boot(1).filter((e) => e.type !== 'scene-applied'), shot(1)]],
    ['capture-missing', boot(1)], ['captured-twice', [...boot(1), shot(1), shot(1)]], ['generation-order', [...boot(2), shot(2)]],
  ];
  for (const [code, log] of rows) assert.ok(codes(sessionProblems(log, m)).includes(code), `${code}: ${codes(sessionProblems(log, m)).join()}`);
  const v = (log?: ViewportEvent[]) => render(im, { workload: 'viewport-webgl' }, log);
  const good = v([...boot(1), shot(1)]);
  assert.equal(compareRenders(request(good, good, 'viewport-software')).status, 'accepted');
  assert.deepEqual(codes(compareRenders(request(good, v(), 'viewport-software')).blockers), ['no-session-log']);
});

test('small objects that cannot be judged are listed instead of passing silently', () => {
  const dot = [...BOXES, { id: 'screw', x: 90, y: 40, w: 2, h: 2, color: [0.5, 0.5, 0.5] as Triple }];
  const r = compareRenders(request(render(paint(dot)), render(paint(dot))));
  assert.equal(r.status, 'accepted');
  assert.deepEqual(r.notJudged, [{ object: 'screw', what: 'colour' }, { object: 'screw', what: 'shape' }]);
});

test('colour arithmetic matches published values and 8-bit pixels round-trip', () => {
  // IEC 61966-2-1 mid grey, and CIE L* of an 18.42% surface is 50.
  assert.ok(Math.abs(srgbEncode(0.21404114) - 0.5) < 1e-6);
  assert.ok(Math.abs(lab(0.184187, 0.184187, 0.184187)[0] - 50) < 1e-3);
  assert.ok(lab(1, 1, 1).slice(1).every((x) => Math.abs(x) < 1e-4));
  const bytes = Uint8Array.from({ length: 256 * 3 }, (_, i) => Math.floor(i / 3));
  const image = fromDisplay(bytes, 256, 1, new Int32Array(256).fill(-1), []);
  assert.deepEqual(Uint8Array.from(image.linear, (x) => Math.round(srgbEncode(x) * 255)), bytes);
});

test('profile digests are pinned, so a threshold edit has to be deliberate', () => {
  assert.deepEqual(PROFILES.map((p) => [p.id, profileDigest(p).slice(0, 16)]), [['offline-still-cpu', '6e9df3550db4bd39'], ['viewport-software', 'c370ecac5dbfb2f0'], ['viewport-hardware', '71294aa352d9fd25']]);
  assert.equal(comparisonProfile('offline-still-cpu').calibration, 'not-calibrated');
});
