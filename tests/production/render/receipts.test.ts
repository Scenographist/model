/**
 * Opt-in: one golden scene (#21) drawn by the pinned three.js with the lights, lens
 * planes and background of the product's viewport, then drawn wrong in one way at a time (#26). The faults
 * are made in the renderer, not painted into the pixels. Needs SCENO_PLAYWRIGHT and
 * SCENO_PRODUCT_PATH. SCENO_RENDER_RECEIPT names a new file to write the receipt to. A file
 * that exists is never replaced, so the committed one cannot be.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { classifyDevice, compareRenders, comparisonProfile, fromDisplay, linearDigest, profileDigest, RENDER_SCHEMA, supportedClaim, validateManifest, type Render, type RenderManifest, type RenderReport, type Triple, type ViewportEvent } from '../../../src/production/render/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { fixture, type Scene } from '../../../src/scene/fixtures/index.ts';
import { linearOf, toDisplay, VIEWPORT } from '../../../src/scene/look/index.ts';
import { productSkip } from '../../evaluation/product-tree.ts';
import { request } from './helpers.ts';

const playwright = process.env['SCENO_PLAYWRIGHT'], skip = productSkip(true) || (playwright ? false : 'SCENO_PLAYWRIGHT is not set');
const W = 320, H = 180, PROFILE = 'viewport-software', CASE = 'exhibition-scene-main-route';
const CAMERA = { position: [2, 15, 11] as Triple, target: [0, 0, 0] as Triple, fov: VIEWPORT.camera.verticalFovDeg, near: VIEWPORT.camera.near, far: VIEWPORT.camera.far };
const SUN = [6, 12, 4] as Triple, BACKGROUND = VIEWPORT.background;
const COLOURS: Record<string, string> = { plinth: '#b03020', 'ex-locked': '#ffffff', bench: '#406080' };
const TEXEL = { now: [60, 120, 200, 255], old: [66, 120, 200, 255] };

type Fault = { hide?: string; move?: [string, number]; eye?: number; fov?: number; tint?: [string, string]; sun?: number; sky?: number; turn?: number; shadows?: false; curve?: 'ACESFilmic' | 'Linear'; exposure?: number; output?: 'linear'; texel?: 'old'; plainTexture?: true };
/** `same` means not one pixel may differ. */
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

/** How small a fault can be. The ones that are let through change pixels too, and an accepted picture says nothing about them. */
const SMALL: readonly [about: string, fault: Fault, caught: boolean][] = [
  ['plinth moved 5 mm', { move: ['plinth', 0.005] }, true], ['camera moved 5 mm', { eye: 0.005 }, true], ['lens 0.1° wider', { fov: 45.1 }, true], ['plinth red 178, not 176', { tint: ['plinth', '#b23020'] }, true], ['sun 10 cm further left', { turn: -0.1 }, true],
  ['sun 3% stronger', { sun: 1.03 }, true], ['sun 2% stronger', { sun: 1.02 }, false], ['sky 2% stronger', { sky: 1.02 }, true], ['sky 1% stronger', { sky: 1.01 }, false],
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
  const sun = new THREE.DirectionalLight(set.sunColour, set.sun * (f.sun ?? 1)); sun.position.set(set.from[0] + (f.turn ?? 0), set.from[1], set.from[2]); sun.castShadow = f.shadows !== false; sun.shadow.mapSize.set(set.shadowMap, set.shadowMap); Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 0.5, far: 96 }); sun.shadow.camera.updateProjectionMatrix(); s.add(sun);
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
  // Every pin that does not depend on the machine is the one of this test, and the others are stated.
  assert.deepEqual([c.pinned.case, c.pinned.renderer, c.pinned.width, c.pinned.height, c.pinned.seed, c.pinned.camera, c.pinned.profile], [CASE, `${VIEWPORT.name} ${VIEWPORT.version}`, W, H, 0, CAMERA, PROFILE]);
  assert.match(c.pinned.runtime, /^chromium \d+(\.\d+){3}$/); assert.match(c.pinned.os, /^\w+\/\w+$/);
  assert.equal(input.kind, 'scene'); assert.match(c.claim, /nothing about GPU hardware/);
  assert.deepEqual(c.rows.map((r) => [r.name, r.status]), [...FAULTS, { name: 'other-process', want: 'same' }].map((f) => [f.name, f.want === 'same' ? 'accepted' : 'rejected']));
  assert.equal(classifyDevice({ executed: 'gpu', vendor: null, adapter: c.pinned.adapter, driver: null }).deviceClass, 'software-gpu', 'the adapter that is named is a software one');
  // 12 boxes and 11 shadow casters, 12 triangles each.
  assert.deepEqual(c.load, { calls: 23, triangles: 276 });
  for (const r of c.rows) {
    assert.equal(Object.values(r.stages).includes('fail'), r.status === 'rejected', r.name);
    if (r.status === 'accepted') { assert.deepEqual([r.linear, r.findings], [c.reference, []], r.name); assert.ok(r.meanSsim! > 1 - 1e-9, r.name); continue; }
    const code = FAULTS.find((f) => f.name === r.name)!.code;
    assert.ok(r.linear !== c.reference && r.findings.length && (!code || r.findings.some((f) => f.startsWith(`${code} at `))), r.name);
  }
  // Most of the wrong pictures are nearly the same as the right one on average. Judged by that alone they would pass.
  const alike = c.rows.filter((r) => r.status === 'rejected' && r.meanSsim! >= comparisonProfile(PROFILE).perceptual.meanSsim).map((r) => r.name);
  assert.deepEqual(alike, ['missing-object', 'moved-object', 'object-colour', 'sun-strength', 'sky-strength', 'sun-direction', 'tone-curve', 'exposure', 'texture-colour-space', 'stale-texture']);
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
  const settings = JSON.stringify({ camera: CAMERA, ground: VIEWPORT.sky.ground, sky: VIEWPORT.sky.intensity, sun: VIEWPORT.sun.intensity, sunColour: VIEWPORT.sun.color, from: SUN, shadowMap: VIEWPORT.sun.shadowMap, texel: TEXEL, colours: COLOURS, background: BACKGROUND });
  // Every manifest says what should have been drawn. A fault is what the log and the settings do not admit to.
  const shoot = async (fault: Fault, at = first): Promise<Render & { load: Frame['load'] }> => {
    const f = await at.page.evaluate<Frame>(`draw(${JSON.stringify(scene)}, ${settings}, ${JSON.stringify(fault)})`), image = fromDisplay(Uint8Array.from(f.rgb), W, H, Int32Array.from(f.ids), objects);
    const manifest: RenderManifest = {
      schema: RENDER_SCHEMA, id: 'golden-exhibition', workload: 'viewport-webgl', evidenceClass: 'measured', scene: { revision: scene.revision, digest: inputDigest }, frame: 0, assets: [{ id: 'poster', digest: poster }],
      camera: { id: 'overview', revision: 1, position: CAMERA.position, target: CAMERA.target, verticalFovDeg: CAMERA.fov, near: CAMERA.near, far: CAMERA.far },
      lights: [{ id: 'sky', kind: 'hemisphere', position: [0, 1, 0], color: [1, 1, 1], intensity: VIEWPORT.sky.intensity, unit: 'three' }, { id: 'sun', kind: 'directional', position: SUN, color: linearOf(VIEWPORT.sun.color), intensity: VIEWPORT.sun.intensity, unit: 'three' }],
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

  // The right picture is worked out too, or a fault in the drawing code would be in both pictures. A face leaves its colour
  // times (sky + sun · cos) / π. The sun stands at (6, 12, 4), 14 m away, so cos is 12/14 on top, 4/14 in front, 6/14 on the
  // right, and 0 in shadow. A top gets all of the sky, an upright face half of it and half of the ground colour.
  const ground = linearOf('#292d30'), sunlight = linearOf('#fff4e0');
  const face = (hex: string, up: boolean, cos: number) => linearOf(hex).map((x, k) => toDisplay(Math.min(1, (x * ((up ? 2 : 1 + ground[k]!) + 3 * cos * sunlight[k]!)) / Math.PI)) * 255);
  for (const [id, colour, share] of [['floor', '#808080', 0.9], ['bench', COLOURS['bench']!, 0.9], ['plinth', COLOURS['plinth']!, 0.9]] as const) {
    const at = objects.indexOf(id), faces = [face(colour, true, 12 / 14), face(colour, true, 0), face(colour, false, 4 / 14), face(colour, false, 6 / 14), face(colour, false, 0)];
    let all = 0, right = 0;
    reference.image.ids.forEach((o, i) => {
      if (o !== at) return;
      const c = [0, 1, 2].map((k) => toDisplay(reference.image.linear[i * 3 + k]!) * 255);
      all++; if (faces.some((w) => w.every((v, k) => Math.abs(v - c[k]!) <= 1))) right++;
    });
    t.diagnostic(`${id}: ${right} of ${all} pixels have a colour that was worked out by hand`);
    assert.ok(right / all >= share, `${id}: ${right} of ${all}`);
  }

  // Which part of the floor is in shadow is worked out too: from the point on the floor, is there a box towards the sun?
  const boxes = scene.objects.map((o) => { assert.deepEqual(Object.values(o.rotation), [0, 0, 0], o.id); const p = [o.position.x, o.position.y, o.position.z], s = [o.size.width, o.size.height, o.size.depth]; return p.map((x, k) => [x - s[k]! / 2, x + s[k]! / 2] as const); });
  const shaded = (x: number, z: number) => boxes.some((b) => { let near = 0, far = Infinity; [x, 0, z].forEach((v, k) => { near = Math.max(near, (b[k]![0] - v) / SUN[k]!); far = Math.min(far, (b[k]![1] - v) / SUN[k]!); }); return near < far; });
  const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v)), cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const ahead = unit(CAMERA.target.map((x, k) => x - CAMERA.position[k]!)), side = unit(cross(ahead, [0, 1, 0])), over = cross(side, ahead), slope = Math.tan((CAMERA.fov * Math.PI) / 360);
  const floorColours = [face('#808080', true, 12 / 14), face('#808080', true, 0)], seen = [0, 0], agree = [0, 0];
  reference.image.ids.forEach((o, i) => {
    if (o !== 0) return;
    const u = ((((i % W) + 0.5) / W) * 2 - 1) * slope * (W / H), v = (1 - ((Math.floor(i / W) + 0.5) / H) * 2) * slope, ray = ahead.map((a, k) => a + u * side[k]! + v * over[k]!), t0 = -CAMERA.position[1] / ray[1]!;
    const dark = shaded(CAMERA.position[0] + t0 * ray[0]!, CAMERA.position[2] + t0 * ray[2]!) ? 1 : 0;
    seen[dark]!++; if (floorColours[dark]!.every((w, k) => Math.abs(w - toDisplay(reference.image.linear[i * 3 + k]!) * 255) <= 1)) agree[dark]!++;
  });
  t.diagnostic(`floor in the sun: ${agree[0]} of ${seen[0]} pixels as worked out; in shadow: ${agree[1]} of ${seen[1]}`);
  // The rest lies on an edge of a shadow or of an object.
  assert.ok(seen[1]! > 1000 && [0, 1].every((k) => agree[k]! / seen[k]! >= 0.95), `${agree} of ${seen}`);

  const row = (name: string, about: string, r: RenderReport): Receipt['rows'][number] => ({ name, about, status: r.status, linear: r.candidate.linear, stages: r.stages, findings: [...new Set(r.findings.map((f) => `${f.code} at ${f.at}`))].sort(), meanSsim: r.overall.meanSsim, minTileSsim: r.overall.minTileSsim, maxTileDeltaE: r.overall.maxTileDeltaE });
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
  for (const [about, fault, caught] of SMALL) {
    const r = compareRenders(request(reference, await shoot(fault), PROFILE));
    assert.notEqual(r.reference.linear, r.candidate.linear, about);
    assert.equal(r.status, caught ? 'rejected' : 'accepted', about);
  }

  const receipt: Receipt = {
    schema: 'sceno.model.render-receipt/v1', evidence: 'measured', claim: supportedClaim(reference.manifest),
    pinned: { case: CASE, sceneDigest: inputDigest, productSha: PRODUCT_SHA, renderer: `${VIEWPORT.name} ${VIEWPORT.version}`, runtime: `chromium ${first.version}`, os: `${process.platform}/${process.arch}`, adapter: info.adapter, deviceClass: 'software-gpu', width: W, height: H, seed: 0, camera: CAMERA, profile: PROFILE, profileDigest: profileDigest(comparisonProfile(PROFILE)) },
    reference: reference.manifest.output.linearDigest, load: reference.load, rows,
  };
  const out = process.env['SCENO_RENDER_RECEIPT'];
  if (out) { writeFileSync(out, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' }); return; }
  const was = committed();
  // Another renderer, browser, system or adapter draws other pixels. That is a new receipt, not a failure and not a pass: everything above held.
  if (digest(was.pinned) !== digest(JSON.parse(JSON.stringify(receipt.pinned)))) t.skip(`NOT COMPARED with the committed receipt: it belongs to ${was.pinned.runtime}, ${was.pinned.adapter}`);
  else assert.deepEqual(JSON.parse(JSON.stringify(receipt)), was, 'the same pins gave other pixels');
});
