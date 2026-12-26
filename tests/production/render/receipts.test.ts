/**
 * Opt-in: one golden scene (#21) drawn by the pinned three.js with the light values
 * of the product's viewport, then drawn wrong in one way at a time (#26). The faults
 * are made in the renderer, not painted into the pixels. Needs SCENO_PLAYWRIGHT and
 * SCENO_PRODUCT_PATH. SCENO_RENDER_RECEIPT names a file to write the receipt to; the
 * committed one is never written by a test.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { compareRenders, comparisonProfile, fromDisplay, linearDigest, profileDigest, RENDER_SCHEMA, supportedClaim, validateManifest, type Render, type RenderManifest, type RenderReport, type Triple, type ViewportEvent } from '../../../src/production/render/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { fixture, type Scene } from '../../../src/scene/fixtures/index.ts';
import { linearOf, VIEWPORT } from '../../../src/scene/look/index.ts';
import { productSkip } from '../../evaluation/product-tree.ts';
import { request } from './helpers.ts';

const playwright = process.env['SCENO_PLAYWRIGHT'], skip = productSkip(true) || (playwright ? false : 'SCENO_PLAYWRIGHT is not set');
const W = 320, H = 180, PROFILE = 'viewport-software', CASE = 'exhibition-scene-main-route';
const CAMERA = { position: [2, 15, 11] as Triple, target: [0, 0, 0] as Triple, fov: VIEWPORT.camera.verticalFovDeg, near: 0.1, far: 100 };
const SUN = [6, 12, 4] as Triple, BACKGROUND = '#111114';
const COLOURS: Record<string, string> = { plinth: '#b03020', 'ex-locked': '#ffffff', bench: '#406080' };
const TEXEL = { now: [60, 120, 200, 255], old: [66, 120, 200, 255] };

type Fault = { hide?: string; move?: [string, number]; eye?: number; fov?: number; tint?: [string, string]; sun?: number; sky?: number; turn?: number; shadows?: false; curve?: 'ACESFilmic' | 'Linear'; exposure?: number; output?: 'linear'; texel?: 'old'; plainTexture?: true };
/** Written before the first run. `same` means not one pixel may differ. */
const FAULTS: readonly { name: string; about: string; fault: Fault; want: 'same' | 'rejected'; code?: string }[] = [
  { name: 'repeat', about: 'drawn again', fault: {}, want: 'same' },
  { name: 'missing-object', about: 'the plinth is not drawn', fault: { hide: 'plinth' }, want: 'rejected', code: 'missing-object' },
  { name: 'moved-object', about: 'the plinth is 5 cm further right', fault: { move: ['plinth', 0.05] }, want: 'rejected' },
  { name: 'camera-drift', about: 'the camera is 5 cm further right', fault: { eye: 0.05 }, want: 'rejected' },
  { name: 'lens', about: 'the lens angle is 46° and not 45°', fault: { fov: 46 }, want: 'rejected' },
  { name: 'object-colour', about: 'the plinth is #b83020 and not #b03020', fault: { tint: ['plinth', '#b83020'] }, want: 'rejected', code: 'object-colour' },
  { name: 'sun-strength', about: 'the sun is 5% stronger', fault: { sun: 1.05 }, want: 'rejected', code: 'object-colour' },
  { name: 'sky-strength', about: 'the sky is 5% stronger', fault: { sky: 1.05 }, want: 'rejected', code: 'object-colour' },
  { name: 'sun-direction', about: 'the sun stands 1 m further left', fault: { turn: -1 }, want: 'rejected' },
  { name: 'no-shadows', about: 'the sun casts no shadow', fault: { shadows: false }, want: 'rejected' },
  { name: 'tone-curve', about: 'an ACES curve is applied, the viewport has none', fault: { curve: 'ACESFilmic' }, want: 'rejected' },
  { name: 'exposure', about: 'exposure 1.1 with a linear curve', fault: { curve: 'Linear', exposure: 1.1 }, want: 'rejected' },
  { name: 'exposure-without-curve', about: 'exposure 1.1 with no curve, as in the viewport: three.js then ignores it', fault: { exposure: 1.1 }, want: 'same' },
  { name: 'output-colour-space', about: 'linear light written as if it were sRGB', fault: { output: 'linear' }, want: 'rejected' },
  { name: 'texture-colour-space', about: 'the picture on ex-locked is read as linear', fault: { plainTexture: true }, want: 'rejected', code: 'object-colour' },
  { name: 'stale-texture', about: 'the picture before its last change: red 66 and not 60', fault: { texel: 'old' }, want: 'rejected' },
];

const PAGE = `<!doctype html><canvas id=c></canvas><script type=module>
import * as THREE from '/three.module.js';
const r = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: false, preserveDrawingBuffer: true }), gl = r.getContext();
r.setPixelRatio(1); r.setSize(${W}, ${H}, false); r.info.autoReset = false;
window.info = () => { const x = gl.getExtension('WEBGL_debug_renderer_info'); return { vendor: gl.getParameter(x.UNMASKED_VENDOR_WEBGL), adapter: gl.getParameter(x.UNMASKED_RENDERER_WEBGL), three: THREE.REVISION, toneMapping: r.toneMapping, output: r.outputColorSpace }; };
const read = () => { const b = new Uint8Array(${W * H * 4}), out = []; gl.readPixels(0, 0, ${W}, ${H}, gl.RGBA, gl.UNSIGNED_BYTE, b); for (let y = ${H - 1}; y >= 0; y--) for (let x = 0; x < ${W}; x++) for (let k = 0; k < 3; k++) out.push(b[(y * ${W} + x) * 4 + k]); return out; };
window.draw = (doc, set, f) => {
  const s = new THREE.Scene(), cam = new THREE.PerspectiveCamera(f.fov ?? set.camera.fov, ${W} / ${H}, set.camera.near, set.camera.far), rad = THREE.MathUtils.degToRad, [ex, ey, ez] = set.camera.position, [tx, ty, tz] = set.camera.target;
  cam.position.set(ex + (f.eye ?? 0), ey, ez); cam.lookAt(tx + (f.eye ?? 0), ty, tz);
  s.add(new THREE.HemisphereLight(0xffffff, set.ground, set.sky * (f.sky ?? 1)));
  const sun = new THREE.DirectionalLight(0xffffff, set.sun * (f.sun ?? 1)); sun.position.set(set.from[0] + (f.turn ?? 0), set.from[1], set.from[2]); sun.castShadow = f.shadows !== false; sun.shadow.mapSize.set(set.shadowMap, set.shadowMap); Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 0.1, far: 60 }); sun.shadow.camera.updateProjectionMatrix(); s.add(sun);
  r.shadowMap.enabled = true; r.toneMapping = f.curve ? THREE[f.curve + 'ToneMapping'] : THREE.NoToneMapping; r.toneMappingExposure = f.exposure ?? 1; r.outputColorSpace = f.output ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
  const t = new THREE.DataTexture(new Uint8Array(set.texel[f.texel ?? 'now']), 1, 1); t.colorSpace = f.plainTexture ? THREE.NoColorSpace : THREE.SRGBColorSpace; t.needsUpdate = true;
  const floor = new THREE.Mesh(new THREE.BoxGeometry(doc.bounds.width, 0.1, doc.bounds.depth), new THREE.MeshLambertMaterial({ color: '#808080' })); floor.position.y = -0.05; floor.receiveShadow = true;
  const meshes = [floor, ...doc.objects.map((o) => { const m = new THREE.Mesh(new THREE.BoxGeometry(o.size.width, o.size.height, o.size.depth), new THREE.MeshLambertMaterial(o.id === 'ex-locked' ? { map: t } : { color: f.tint?.[0] === o.id ? f.tint[1] : set.colours[o.id] ?? '#a0a0a0' }));
    m.position.set(o.position.x + (f.move?.[0] === o.id ? f.move[1] : 0), o.position.y, o.position.z); m.rotation.set(rad(o.rotation.x), rad(o.rotation.y), rad(o.rotation.z), 'ZYX'); m.visible = f.hide !== o.id; m.castShadow = m.receiveShadow = true; return m; })];
  s.add(...meshes); s.background = new THREE.Color(set.background);
  r.info.reset(); r.render(s, cam); const rgb = read(), load = { calls: r.info.render.calls, triangles: r.info.render.triangles };
  // A second pass with one flat colour per object, without curve and shadow, says which object each pixel shows.
  r.toneMapping = THREE.NoToneMapping; r.outputColorSpace = THREE.SRGBColorSpace; s.background = new THREE.Color(0);
  meshes.forEach((m, i) => { m.material = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(((i + 1) * 20) / 255, 0, 0, THREE.SRGBColorSpace) }); });
  r.render(s, cam); return { rgb, load, ids: read().filter((_, i) => i % 3 === 0).map((v) => Math.round(v / 20) - 1) };
};
window.ready = true;
</script>`;
interface Info { vendor: string; adapter: string; three: string; toneMapping: number; output: string }
interface Frame { rgb: number[]; ids: number[]; load: { calls: number; triangles: number } }
interface Page { goto(u: string): Promise<unknown>; waitForFunction(f: string): Promise<unknown>; evaluate<T>(f: string): Promise<T> }
interface Browser { version(): string; newPage(): Promise<Page>; close(): Promise<void> }

const committed = () => JSON.parse(readFileSync(new URL('../../../docs/evidence/render-receipt.json', import.meta.url), 'utf8')) as Receipt;
interface Receipt {
  schema: string; evidence: string; claim: string;
  pinned: { case: string; sceneDigest: string; productSha: string; renderer: string; runtime: string; os: string; adapter: string; deviceClass: string; width: number; height: number; seed: number; camera: typeof CAMERA; profile: string; profileDigest: string };
  reference: string; load: { calls: number; triangles: number };
  rows: { name: string; about: string; status: string; linear: string; stages: RenderReport['stages']; findings: string[]; meanSsim: number | null; minTileSsim: number | null; maxTileDeltaE: number | null }[];
}

test('the committed receipt names its pins, uses the approved thresholds and claims a software renderer only', () => {
  const c = committed(), { input, manifest } = fixture(CASE);
  assert.deepEqual([c.schema, c.evidence, c.pinned.deviceClass], ['sceno.model.render-receipt/v1', 'measured', 'software-gpu']);
  assert.deepEqual([c.pinned.sceneDigest, c.pinned.productSha, c.pinned.profileDigest], [manifest.inputDigest, PRODUCT_SHA, profileDigest(comparisonProfile(PROFILE))]);
  assert.equal(input.kind, 'scene'); assert.match(c.claim, /nothing about GPU hardware/);
  assert.deepEqual(c.rows.map((r) => [r.name, r.status]), [...FAULTS, { name: 'other-process', want: 'same' }].map((f) => [f.name, f.want === 'same' ? 'accepted' : 'rejected']));
  for (const r of c.rows) if (r.status === 'accepted') assert.equal(r.linear, c.reference, r.name);
  // Most of the wrong pictures are nearly the same as the right one on average. Judged by that alone they would pass.
  const alike = c.rows.filter((r) => r.status === 'rejected' && r.meanSsim! >= comparisonProfile(PROFILE).perceptual.meanSsim).map((r) => r.name);
  assert.deepEqual(alike, ['missing-object', 'moved-object', 'object-colour', 'sun-strength', 'sky-strength', 'tone-curve', 'exposure', 'texture-colour-space', 'stale-texture']);
});

test('a golden scene drawn wrong in one way at a time', { skip, timeout: 110_000 }, async (t) => {
  installNetworkGuard('local-only', { relax: true });
  t.after(() => installNetworkGuard('deny-all'));
  const three = join(process.env['SCENO_PRODUCT_PATH']!, 'node_modules/three/build');
  const server = createServer((q, s) => { const js = /^\/(three\.[a-z.]+\.js)$/.exec(q.url ?? '')?.[1]; s.setHeader('content-type', js ? 'text/javascript' : 'text/html'); s.end(js ? readFileSync(join(three, js)) : PAGE); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const { chromium } = await import(pathToFileURL(join(playwright!, 'index.mjs')).href) as { chromium: { launch(o: object): Promise<Browser> } };
  const start = async () => {
    const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    t.after(() => browser.close());
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${address.port}/`); await page.waitForFunction('window.ready');
    return { page, info: await page.evaluate<Info>('info()'), version: browser.version() };
  };
  const first = await start(), { info } = first;
  assert.deepEqual([info.toneMapping, info.output, `0.${info.three}.0`], [0, VIEWPORT.output, VIEWPORT.version], 'the settings that the viewport leaves alone');
  const { input, manifest: { inputDigest } } = fixture(CASE), scene = (input as { scene: Scene }).scene, objects = ['floor', ...scene.objects.map((o) => o.id)], poster = sha256(JSON.stringify(TEXEL.now));
  const settings = JSON.stringify({ camera: CAMERA, ground: VIEWPORT.sky.ground, sky: VIEWPORT.sky.intensity, sun: VIEWPORT.sun.intensity, from: SUN, shadowMap: VIEWPORT.sun.shadowMap, texel: TEXEL, colours: COLOURS, background: BACKGROUND });
  // Every manifest says what should have been drawn. A fault is what the log and the settings do not admit to.
  const shoot = async (fault: Fault, at = first): Promise<Render & { load: Frame['load'] }> => {
    const f = await at.page.evaluate<Frame>(`draw(${JSON.stringify(scene)}, ${settings}, ${JSON.stringify(fault)})`), image = fromDisplay(Uint8Array.from(f.rgb), W, H, Int32Array.from(f.ids), objects);
    const manifest: RenderManifest = {
      schema: RENDER_SCHEMA, id: 'golden-exhibition', workload: 'viewport-webgl', evidenceClass: 'measured', scene: { revision: scene.revision, digest: inputDigest }, frame: 0, assets: [{ id: 'poster', digest: poster }],
      camera: { id: 'overview', revision: 1, position: CAMERA.position, target: CAMERA.target, verticalFovDeg: CAMERA.fov, near: CAMERA.near, far: CAMERA.far },
      lights: [{ id: 'sky', kind: 'hemisphere', position: [0, 1, 0], color: [1, 1, 1], intensity: VIEWPORT.sky.intensity, unit: 'three' }, { id: 'sun', kind: 'directional', position: SUN, color: [1, 1, 1], intensity: VIEWPORT.sun.intensity, unit: 'three' }],
      renderer: { name: VIEWPORT.name, version: VIEWPORT.version, sourceSha: PRODUCT_SHA }, runtime: { name: 'chromium', version: at.version, os: `${process.platform}/${process.arch}` },
      device: { executed: 'gpu', vendor: at.info.vendor, adapter: at.info.adapter, driver: at.info.adapter, claimed: 'software-gpu' }, request: { backend: 'gpu', fallbackAllowed: false }, seed: 0, samples: 1, width: W, height: H,
      color: { working: 'lin_rec709', transfer: 'srgb-oetf', display: 'sRGB', view: 'Standard', configDigest: digest([VIEWPORT.toneMapping, VIEWPORT.output]) }, exposure: VIEWPORT.exposure, toneMap: 'none', environment: 'none', backgroundLinear: linearOf(BACKGROUND),
      output: { linearDigest: linearDigest(image), fileSha256: null },
    };
    const session: ViewportEvent[] = [{ type: 'context-created', generation: 1 }, { type: 'scene-applied', generation: 1, revision: scene.revision, sceneDigest: inputDigest }, { type: 'asset-uploaded', generation: 1, assetId: 'poster', digest: poster }, { type: 'frame-captured', generation: 1, captureId: manifest.id }];
    return { manifest, image, session, load: f.load };
  };
  const reference = await shoot({});
  assert.deepEqual(validateManifest(reference.manifest), []);
  // Counted before drawing: 12 boxes of 12 triangles, and the 11 that cast a shadow once more.
  assert.deepEqual(reference.load, { calls: 12 + 11, triangles: 12 * 12 + 11 * 12 });
  assert.deepEqual((await shoot({ shadows: false })).load, { calls: 12, triangles: 12 * 12 });
  assert.equal(new Set(reference.image.ids).size, objects.length + 1, 'every object and the background are in the picture');

  const row = (name: string, about: string, r: RenderReport): Receipt['rows'][number] => ({ name, about, status: r.status, linear: r.candidate.linear, stages: r.stages, findings: [...new Set(r.findings.map((f) => `${f.code} at ${f.at}`))].sort().slice(0, 8), meanSsim: r.overall.meanSsim, minTileSsim: r.overall.minTileSsim, maxTileDeltaE: r.overall.maxTileDeltaE });
  const rows: Receipt['rows'] = [], wrong: string[] = [];
  const judge = (name: string, about: string, want: string, code: string | undefined, r: RenderReport) => {
    rows.push(row(name, about, r));
    const same = r.reference.linear === r.candidate.linear;
    if (want === 'same' ? r.status !== 'accepted' || !same : r.status !== 'rejected' || (code !== undefined && !r.findings.some((f) => f.code === code))) wrong.push(`${name}: ${r.status}, ${JSON.stringify([r.blockers, r.findings.slice(0, 3), r.overall])}`);
    t.diagnostic(`${name}: ${r.status}; whole-picture likeness ${r.overall.meanSsim?.toFixed(4)}`);
  };
  for (const f of FAULTS) judge(f.name, f.about, f.want, f.code, compareRenders(request(reference, await shoot(f.fault), PROFILE)));
  judge('other-process', 'drawn by a second browser process', 'same', undefined, compareRenders(request(reference, await shoot({}, await start()), PROFILE)));
  assert.deepEqual(wrong, []);

  const receipt: Receipt = {
    schema: 'sceno.model.render-receipt/v1', evidence: 'measured', claim: supportedClaim(reference.manifest),
    pinned: { case: CASE, sceneDigest: inputDigest, productSha: PRODUCT_SHA, renderer: `${VIEWPORT.name} ${VIEWPORT.version}`, runtime: `chromium ${first.version}`, os: `${process.platform}/${process.arch}`, adapter: info.adapter, deviceClass: 'software-gpu', width: W, height: H, seed: 0, camera: CAMERA, profile: PROFILE, profileDigest: profileDigest(comparisonProfile(PROFILE)) },
    reference: reference.manifest.output.linearDigest, load: reference.load, rows,
  };
  const out = process.env['SCENO_RENDER_RECEIPT'];
  if (out) { writeFileSync(out, `${JSON.stringify(receipt, null, 2)}\n`); return; }
  const was = committed();
  // Another renderer, browser, system or adapter draws other pixels. That is a new receipt, not a failure and not a pass.
  if (digest(was.pinned) !== digest(JSON.parse(JSON.stringify(receipt.pinned)))) t.diagnostic(`NOT COMPARED with the committed receipt: it belongs to ${was.pinned.runtime}, ${was.pinned.adapter}`);
  else assert.deepEqual(JSON.parse(JSON.stringify(receipt)), was, 'the same pins gave other pixels');
});
