/**
 * Measured CPU evidence: the pinned product's own reference renderer draws its
 * synthetic take here, then draws it wrong on purpose. SCENO_PRODUCT_PATH names
 * a checkout that holds the pin and has its dependencies installed.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { digest } from '../../../src/evaluation/contracts/index.ts';
import { classifyDevice, compareRenders, fromDisplay, linearDigest, RENDER_SCHEMA, type LinearImage, type Render, type RenderManifest, type Triple } from '../../../src/production/render/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { productSkip, productTree } from '../../evaluation/product-tree.ts';
import { request } from './helpers.ts';

const HARNESS = `
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fixtureTake } from './native/render/testing/fixture.ts';
import { renderStill } from './native/render/still.ts';
import { rasterize, RENDER_DEFAULTS } from './native/render/raster.ts';
import { compareStills } from './native/render/compare.ts';
import { encodePng } from './native/render/png.ts';
import { COLOR_CONFIG, COLOR_CONFIG_DIGEST, toDisplay } from './native/render/color.ts';
import { classifyDevice } from './scripts/intelligence/domain/gpu/classify.mjs';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
const t = fixtureTake(), req = { takeDigest: t.digest, cameraId: 'cam-1', profile: 'preview', seed: 7 };
const r = renderStill(t.bundle, req, 'pinned-reference'), size = { width: 320, height: 180, samples: 4, seed: 7 };
const images = {}, put = (name, x, scene) => { images[name] = { linear: b64(x.linear), ids: b64(x.ids), objects: scene.instances.map((i) => i.id) }; };
put('reference', r.raster, r.scene);
put('repeat', renderStill(fixtureTake().bundle, req, 'pinned-reference').raster, r.scene);
const less = fixtureTake({ instances: (l) => l.filter((i) => i.id !== 'graphic') });
const m = renderStill(less.bundle, { ...req, takeDigest: less.digest }, 'pinned-reference'); put('missing-graphic', m.raster, m.scene);
const cam = { ...r.camera, position: [r.camera.position[0] + 0.05, r.camera.position[1], r.camera.position[2]] };
put('camera-5cm', rasterize(r.scene, cam, size), r.scene);
const mats = (f) => ({ ...r.scene, materials: r.scene.materials.map(f) });
put('amber-tint', rasterize(mats((x) => (x.id === 'exhibit-amber' ? { ...x, base: [0.8, 0.47, 0.05] } : x)), r.camera, size), r.scene);
put('stale-texture', rasterize(mats((x) => (x.texture ? { ...x, texture: { ...x.texture, linear: x.texture.linear.map((v, i) => (i < 3 ? v * 0.8 : v)) } } : x)), r.camera, size), r.scene);
put('unlit-light', rasterize({ ...r.scene, lights: r.scene.lights.map((l) => ({ ...l, intensityCd: l.intensityCd * 1.05 })) }, r.camera, size), r.scene);
// A 6 by 6 pixel error on the red panel, judged by the product's own comparison.
const rgb = toDisplay(r.raster.linear, 320, 180), bad = Uint8Array.from(rgb), panel = r.scene.instances.findIndex((i) => i.id === 'screen');
let at = -1;
for (let y = 0; y < 170 && at < 0; y++) for (let x = 0; x < 310; x++) { let ok = true; for (let dy = -2; dy < 8 && ok; dy++) for (let dx = -2; dx < 8 && ok; dx++) if (r.raster.ids[(y + dy) * 320 + x + dx] !== panel) ok = false; if (ok) { at = y * 320 + x; break; } }
for (let dy = 0; dy < 6; dy++) for (let dx = 0; dx < 6; dx++) bad[(at + dy * 320 + dx) * 3 + 1] = 200;
const png = encodePng(bad, 320, 180, {}), meta = { ...r.metadata, output: { ...r.metadata.output, bytes: png.length, sha256: sha(png) } };
const theirs = compareStills({ reference: r.png, referenceMeta: r.metadata, candidate: png, candidateMeta: meta, expectedTakeDigest: t.digest, background: [...toDisplay(Float32Array.from(RENDER_DEFAULTS.background), 1, 1)] });
const devices = JSON.parse(readFileSync(0, 'utf8')).map((d) => classifyDevice(d).deviceClass);
console.log(JSON.stringify({ meta: r.metadata, camera: r.camera, lights: r.scene.lights, defaults: RENDER_DEFAULTS, color: { ...COLOR_CONFIG, configDigest: COLOR_CONFIG_DIGEST }, assets: t.manifest.files, images,
  rgbSha256: sha(rgb), pinned: JSON.parse(readFileSync('native/render/fixtures/reference-still.json', 'utf8')).preview.rgbSha256, reference: b64(rgb), patched: b64(bad), theirs: { status: theirs.status, metrics: theirs.metrics }, devices }));`;

const DEVICES = [
  { executed: 'gpu', adapter: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', device: 'SwiftShader', driver: '5.0.0' },
  { executed: 'gpu', adapter: 'Mesa', device: 'llvmpipe (LLVM 17.0.6, 256 bits)', driver: '24.0.9' },
  { executed: 'gpu', adapter: 'NVIDIA', device: 'NVIDIA RTX A4000', driver: '550.54' },
  { executed: 'gpu', adapter: 'Mystery', device: 'Mystery 9000', driver: '1.0' },
];

test('the pinned CPU reference repeats exactly, and every deliberate fault in it is rejected', { skip: productSkip(true) }, (t) => {
  const product = productTree();
  t.after(product.dispose);
  const out = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', HARNESS], { cwd: product.dir, encoding: 'utf8', input: JSON.stringify(DEVICES), maxBuffer: 256 * 1024 * 1024 }).trim().split('\n').at(-1)!);
  const view = (s: string) => { const b = Buffer.from(s, 'base64'); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  const image = (n: string): LinearImage => ({ width: 320, height: 180, linear: new Float32Array(view(out.images[n].linear)), ids: new Int32Array(view(out.images[n].ids)), objects: out.images[n].objects });
  const manifest = (im: LinearImage): RenderManifest => ({
    schema: RENDER_SCHEMA, id: 'product-preview-cam-1', workload: 'offline-still', evidenceClass: 'measured',
    scene: { revision: out.meta.take.sceneRevision, digest: out.meta.take.takeDigest }, frame: 0, assets: out.assets.map((f: { path: string; sha256: string }) => ({ id: f.path, digest: f.sha256 })),
    camera: { ...out.camera, far: null }, lights: out.lights.map((l: { id: string; position: Triple; color: Triple; intensityCd: number }) => ({ id: l.id, kind: 'point', position: l.position, color: l.color, intensity: l.intensityCd, unit: 'cd' })),
    renderer: { name: out.meta.renderer.name, version: out.meta.renderer.version, sourceSha: PRODUCT_SHA }, runtime: { name: 'node', version: process.versions.node, os: `${process.platform}/${process.arch}` },
    device: { executed: 'cpu', vendor: null, adapter: out.meta.backend.cpu, driver: null, claimed: 'cpu' }, request: { backend: 'cpu', fallbackAllowed: false }, seed: 7, samples: 4, width: 320, height: 180,
    color: { working: out.color.working, transfer: out.color.transform, display: out.color.display, view: out.color.view, configDigest: out.color.configDigest }, exposure: out.defaults.exposure, toneMap: 'none', environment: 'none', backgroundLinear: out.defaults.background,
    output: { linearDigest: linearDigest(im), fileSha256: null },
  });
  const render = (n: string): Render => { const im = image(n); return { manifest: manifest(im), image: im }; };
  // The product committed this digest, so the reference here is the one its authors reviewed.
  assert.equal(out.rgbSha256, out.pinned);
  const reference = render('reference'), against = (n: string) => compareRenders(request(reference, render(n)));
  const again = against('repeat');
  assert.deepEqual([again.status, again.evidenceClass, again.reference.linear === again.candidate.linear], ['accepted', 'measured', true], JSON.stringify([again.blockers, again.findings]));
  assert.match(again.claim, /on this CPU/);
  const want: [string, string][] = [['missing-graphic', 'missing-object'], ['camera-5cm', 'camera-drift'], ['amber-tint', 'object-colour'], ['stale-texture', 'object-colour'], ['unlit-light', 'object-colour']];
  for (const [name, code] of want) {
    const r = against(name);
    assert.equal(r.status, 'rejected', name);
    assert.ok(r.findings.some((f) => f.code === code), `${name}: ${r.findings.map((f) => f.code).join()}`);
    t.diagnostic(`${name}: ${[...new Set(r.findings.map((f) => f.code))].join(', ')}; whole-image SSIM ${r.overall.meanSsim!.toFixed(4)}`);
  }
  // The gap the product records as "localised-error": its mean metric accepts a small, badly wrong patch.
  assert.equal(out.theirs.status, 'accepted', JSON.stringify(out.theirs.metrics));
  const shown = (s: string): Render => { const im = fromDisplay(new Uint8Array(view(s)), 320, 180, image('reference').ids, image('reference').objects); return { manifest: manifest(im), image: im }; };
  const ours = compareRenders(request(shown(out.reference), shown(out.patched)));
  assert.ok(ours.status === 'rejected' && ours.findings.some((f) => f.code === 'tile-colour'), digest(ours.findings));
  // Device classes agree with the product's classifier, under this repository's names.
  const names: Record<string, string> = { physical: 'physical-gpu', software: 'software-gpu', virtual: 'unknown', unknown: 'unknown', 'cpu-reference': 'cpu' };
  DEVICES.forEach((d, i) => assert.equal(classifyDevice({ executed: 'gpu', vendor: d.adapter, adapter: d.device, driver: d.driver }).deviceClass, names[out.devices[i]], d.device));
});
