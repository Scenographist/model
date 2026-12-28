/**
 * Golden scenes whose right answer is worked out here and not taken from a renderer: shadows, see-through sheets, the
 * order of objects and exposure. Then one scene is drawn by both Cycles and three.js. SCENO_BPY_PYTHON names a Python
 * that can import `bpy` 5.3.1. The last test also needs SCENO_PRODUCT_PATH and SCENO_PLAYWRIGHT.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { compareKinds, comparisonProfile, readRgb, renderOffline, srgbEncode, type LinearImage, type OfflineScene, type OfflineStill, type RenderSettings, type Triple } from '../../../src/production/render/index.ts';
import { productSkip } from '../../evaluation/product-tree.ts';
import { FLOOR, LAMP, onFloor, POSTER, request, scene, SETTINGS } from './offline-scene.ts';

const python = process.env.SCENO_BPY_PYTHON ?? '', skip = python ? false : 'SCENO_BPY_PYTHON is not set: no offline renderer was run';
const { width: W, height: H } = SETTINGS, limits = comparisonProfile('offline-still-cpu');
const still = (s: OfflineScene, over: Partial<RenderSettings> = {}): Promise<OfflineStill> => renderOffline(request(python, s, { settings: { ...SETTINGS, bounces: 0, threads: 1, ...over } }));
const draw = async (s: OfflineScene, over: Partial<RenderSettings> = {}): Promise<LinearImage> => (await still(s, over)).render.image;
const rect = (id: string, material: string, [x0, z0, x1, z1]: number[], y: number): OfflineScene['objects'][number] => ({ id, material, positions: [[x0!, y, z0!], [x0!, y, z1!], [x1!, y, z1!], [x1!, y, z0!]], triangles: [[0, 1, 2], [0, 2, 3]], uvs: null });
const material = (id: string, over: Partial<OfflineScene['materials'][number]> = {}): OfflineScene['materials'][number] => ({ id, kind: 'matte', color: [0.5, 0.5, 0.5], roughness: 1, metallic: 0, texture: null, opacity: 1, ...over });

test('a shadow lies where straight lines from the lamp put it, and a see-through sheet lets its share past', { skip, timeout: 60_000 }, async (t) => {
  // A sheet 1 m above the floor. Its shadow is the sheet, seen from the lamp, on the floor.
  const sheet = [-0.8, -0.2, 0.2, 0.8], lamp = scene().lights[0]!, k = LAMP[1] / (LAMP[1] - 1);
  const shadow = sheet.map((v, i) => LAMP[i % 2 ? 2 : 0]! + k * (v - LAMP[i % 2 ? 2 : 0]!));
  const make = (opacity: number): OfflineScene => ({ ...scene(), objects: [rect('floor', 'boards', [-5, -3, 5, 5], 0), rect('sheet', 'sheet', sheet, 1)], materials: [material('boards', { color: FLOOR }), material('sheet', { opacity })], assets: [], lights: [lamp], ambient: [0, 0, 0] });
  for (const [opacity, image] of [[1, await draw(make(1))], [0.25, await draw(make(0.25))]] as const) {
    let dark = 0, lit = 0;
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      const i = y * W + x, p = onFloor(scene().camera, W, H, x, y);
      if (!p || image.ids[i] !== 0 || [-2, -1, 0, 1, 2].some((dy) => [-2, -1, 0, 1, 2].some((dx) => image.ids[(y + dy) * W + x + dx] !== 0))) continue;
      // Above 0 in the shadow. A pixel whose neighbours are not all on its side of the edge is mixed.
      const depth = (q: Triple): number => Math.min(q[0] - shadow[0]!, q[2] - shadow[1]!, shadow[2]! - q[0], shadow[3]! - q[2]), inside = depth(p);
      if ([[-2, -2], [2, -2], [-2, 2], [2, 2], [0, 2], [0, -2], [2, 0], [-2, 0]].some(([dx, dy]) => { const q = onFloor(scene().camera, W, H, x + dx!, y + dy!); return !q || depth(q) > 0 !== inside > 0; })) continue;
      const open = (FLOOR[0] / Math.PI) * (12 * LAMP[1]) / Math.hypot(p[0] - LAMP[0], LAMP[1], p[2] - LAMP[2]) ** 3, want = inside > 0 ? open * (1 - opacity) : open;
      assert.ok(Math.abs(image.linear[i * 3]! - want) <= 0.01 * open, `${opacity} at ${p}: ${image.linear[i * 3]} for ${want}`);
      if (inside > 0) dark++; else lit++;
    }
    t.diagnostic(`a sheet that hides ${opacity * 100}%: ${dark} pixels in its shadow, ${lit} beside it`);
    assert.ok(dark > 80 && lit > 4_000);
  }
});

test('see-through sheets mix in the order of distance, whatever the order of the list', { skip, timeout: 60_000 }, async () => {
  // Three glowing sheets, seen from above: right of the middle the camera sees the red one, then the green one, then the floor.
  const w = 48, h = 28, red: Triple = [0.9, 0.1, 0.1], green: Triple = [0.1, 0.8, 0.2], ground: Triple = [0.2, 0.3, 0.9], a = 0.25, b = 0.6;
  const parts = [rect('ground', 'ground', [-2, -2, 2, 2], 0), rect('green', 'green', [-1, -1, 1, 1], 1), rect('red', 'red', [0, -1, 1, 1], 2)];
  const make = (objects: OfflineScene['objects']): OfflineScene => ({ ...scene(), camera: { ...scene().camera, position: [0, 6, 0], target: [0, 0, 0] }, objects, lights: [], assets: [], ambient: [0, 0, 0], materials: [material('ground', { kind: 'glow', color: ground }), material('green', { kind: 'glow', color: green, opacity: b }), material('red', { kind: 'glow', color: red, opacity: a })] });
  const [first, turned] = await Promise.all([parts, [...parts].reverse()].map((o) => draw(make(o), { width: w, height: h, samples: 4096, threads: 2 })));
  const at = (i: LinearImage, x: number): number[] => [...i.linear.subarray(((h / 2) * w + w / 2 + x) * 3, ((h / 2) * w + w / 2 + x) * 3 + 3)];
  for (const image of [first!, turned!]) for (const [x, want, seen] of [[4, red.map((r, c) => a * r + (1 - a) * (b * green[c]! + (1 - b) * ground[c]!)), 'red'], [-4, green.map((g, c) => b * g + (1 - b) * ground[c]!), 'green'], [-11, ground, 'ground']] as const) {
    at(image, x).forEach((v, c) => assert.ok(Math.abs(v - want[c]!) < 0.02, `${seen}: ${at(image, x)} for ${want}`));
    assert.equal(image.objects[image.ids[(h / 2) * w + w / 2 + x]!], seen, 'the nearest sheet owns the pixel, however clear it is');
  }
  // The mix of the other order is far from this one, so the check can tell them apart.
  const other = green.map((g, c) => b * g + (1 - b) * (a * red[c]! + (1 - a) * ground[c]!));
  assert.ok(Math.abs(at(first!, 4)[1]! - other[1]!) > 0.1);
  assert.deepEqual(compareKinds(first!, turned!, limits).geometry, { equal: true, findings: [], elsewhere: 0, notJudged: [] });
});

test('the order of objects, materials and lights changes no shape and no value by more than noise', { skip, timeout: 60_000 }, async () => {
  const s = scene(), turned = { ...s, objects: [...s.objects].reverse(), materials: [...s.materials].reverse() };
  const [a, b] = await Promise.all([draw({ ...s, ambient: [0, 0, 0] }, { samples: 256 }), draw({ ...turned, ambient: [0, 0, 0] }, { samples: 256 })]);
  const { geometry, look } = compareKinds(a, b, limits);
  assert.deepEqual([geometry.equal, geometry.elsewhere, look.alike], [true, 0, true], JSON.stringify([geometry, look]));
});

test('exposure multiplies every value, moves nothing, and is in the PNG', { skip, timeout: 60_000 }, async () => {
  const [one, two] = await Promise.all([still(scene()), still(scene(), { exposure: 2.5 })]), a = one.render.image, b = two.render.image;
  assert.deepEqual(a.ids, b.ids);
  a.linear.forEach((v, i) => assert.ok(Math.abs(b.linear[i]! - 2.5 * v) <= 1e-6 + 1e-5 * v, `${b.linear[i]} for 2.5 × ${v}`));
  assert.ok(b.linear.some((v) => v > 1), 'something is brighter than a display can show, and the linear picture keeps it');
  const file = readRgb(two.png)!.pixels;
  a.linear.forEach((v, i) => assert.ok(Math.abs(file[i]! - 255 * srgbEncode(2.5 * v)) <= 1.01));
  assert.deepEqual([one.render.manifest.exposure, two.render.manifest.exposure], [1, 2.5]);
});

test('three kinds of likeness are answered apart', { skip, timeout: 60_000 }, async () => {
  const s = scene(), moved = scene(), bare = scene();
  moved.objects[2]!.positions.forEach((p) => { p[0] += 0.04; });
  bare.materials[2]!.color = [0.2, 0.3, 0.6];
  const [a, again, seed, shifted, blue] = await Promise.all([draw(s, { bounces: 2, samples: 256 }), draw(s, { bounces: 2, samples: 256 }), draw(s, { bounces: 2, samples: 256, seed: 8 }), draw(moved, { bounces: 2, samples: 256 }), draw(bare, { bounces: 2, samples: 256 })]);
  const kinds = (b: LinearImage): boolean[] => { const k = compareKinds(a!, b, limits); return [k.pixels.equal, k.geometry.equal, k.look.alike]; };
  assert.deepEqual(kinds(again!), [true, true, true], 'drawn again');
  assert.deepEqual(kinds(seed!), [false, true, true], 'other noise');
  assert.deepEqual(kinds(shifted!), [false, false, false], 'an object 4 cm further right');
  assert.deepEqual(kinds(blue!), [false, true, false], 'another colour');
});

/** The same data in three.js: positions, materials and candela as they are. Values are read as numbers, before any 8-bit step. */
const PAGE = `<!doctype html><script type=module>
import * as THREE from '/three.module.js';
window.draw = async (s, W, H, poster) => {
  const r = new THREE.WebGLRenderer({ antialias: false }); r.setSize(W, H, false);
  const target = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const read = (scene, cam) => { r.setRenderTarget(target); r.render(scene, cam); const b = new Float32Array(W * H * 4); r.readRenderTargetPixels(target, 0, 0, W, H, b); const out = []; for (let y = H - 1; y >= 0; y--) for (let x = 0; x < W; x++) for (let k = 0; k < 3; k++) out.push(b[(y * W + x) * 4 + k]); return out; };
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(s.camera.verticalFovDeg, W / H, s.camera.near, s.camera.far ?? 1e4), colour = (c) => new THREE.Color().setRGB(...c, THREE.LinearSRGBColorSpace);
  cam.position.set(...s.camera.position); cam.lookAt(...s.camera.target); scene.background = colour(s.background);
  const image = await createImageBitmap(await (await fetch(poster)).blob(), { colorSpaceConversion: 'none' });
  const map = new THREE.Texture(image); map.colorSpace = THREE.SRGBColorSpace; map.flipY = false; map.magFilter = map.minFilter = THREE.NearestFilter; map.generateMipmaps = false; map.needsUpdate = true;
  const meshes = s.objects.map((o) => {
    const g = new THREE.BufferGeometry(), at = o.triangles.flat(), m = s.materials.find((x) => x.id === o.material);
    g.setAttribute('position', new THREE.Float32BufferAttribute(at.flatMap((i) => o.positions[i]), 3));
    if (o.uvs) g.setAttribute('uv', new THREE.Float32BufferAttribute(at.flatMap((i) => o.uvs[i]), 2));
    g.computeVertexNormals();
    const look = { color: colour(m.color), side: THREE.DoubleSide, map: m.texture ? map : null }, mesh = new THREE.Mesh(g, m.kind === 'glow' ? new THREE.MeshBasicMaterial(look) : new THREE.MeshLambertMaterial(look));
    scene.add(mesh); return mesh;
  });
  for (const l of s.lights) { const p = new THREE.PointLight(colour(l.color), l.intensity, 0, 2); p.position.set(...l.position); scene.add(p); }
  const linear = read(scene, cam); scene.background = new THREE.Color(0);
  meshes.forEach((m, i) => { m.material = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(i + 1, 0, 0, THREE.LinearSRGBColorSpace), side: THREE.DoubleSide }); });
  return { linear, ids: read(scene, cam).filter((_, i) => i % 3 === 0).map((v) => Math.round(v) - 1), three: THREE.REVISION };
};
window.ready = true;
</script>`;
const playwright = process.env.SCENO_PLAYWRIGHT, both = skip || productSkip(true) || (playwright ? false : 'SCENO_PLAYWRIGHT is not set');

test('three.js and Cycles show the same objects in the same places, and the same direct light', { skip: both, timeout: 60_000 }, async (t) => {
  installNetworkGuard('local-only', { relax: true });
  t.after(() => installNetworkGuard('deny-all'));
  const three = join(process.env.SCENO_PRODUCT_PATH!, 'node_modules/three/build');
  const server = createServer((q, r) => {
    const js = /^\/(three\.[a-z.]+\.js)$/.exec(q.url ?? '')?.[1];
    r.setHeader('content-type', js ? 'text/javascript' : q.url === '/poster.png' ? 'image/png' : 'text/html');
    r.end(js ? readFileSync(join(three, js)) : q.url === '/poster.png' ? POSTER : PAGE);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const { chromium } = await import(pathToFileURL(join(playwright!, 'index.mjs')).href) as { chromium: { launch(o: object): Promise<{ newPage(): Promise<{ goto(u: string): Promise<unknown>; waitForFunction(f: string): Promise<unknown>; evaluate<T>(f: string): Promise<T> }>; close(): Promise<void> }> } };
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage(), address = server.address();
  assert.ok(address && typeof address === 'object');
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.waitForFunction('window.ready');
  const viewport = async (s: OfflineScene): Promise<LinearImage> => {
    const f = await page.evaluate<{ linear: number[]; ids: number[]; three: string }>(`draw(${JSON.stringify(s)}, ${W}, ${H}, '/poster.png')`);
    return { width: W, height: H, linear: Float32Array.from(f.linear), ids: Int32Array.from(f.ids), objects: s.objects.map((o) => o.id) };
  };
  // Shapes, on the whole exhibition, by the limits for a viewport. They differ only along edges, where a point in the middle of a pixel can fall on either side.
  const screen = comparisonProfile('viewport-software'), whole = scene(), offline = await draw(whole), seen = await viewport(whole), shapes = compareKinds(seen, offline, screen);
  t.diagnostic(`${shapes.geometry.elsewhere} of ${W * H} pixels show another object`);
  assert.deepEqual([shapes.geometry.findings, shapes.pixels.equal], [[], false]);
  seen.ids.forEach((id, i) => assert.ok(id === offline.ids[i] || [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1].some((d) => offline.ids[i + d] === id), `pixel ${i} is no edge`));
  // Were it upside down, mirrored or through another lens, this would show.
  for (const [what, change] of [['a lens of 41°', (s: OfflineScene) => { s.camera.verticalFovDeg = 41; }], ['5 cm to the right', (s: OfflineScene) => { s.camera.position[0] += 0.05; }], ['no sign', (s: OfflineScene) => { s.objects.pop(); }]] as const) {
    const s = scene(); change(s);
    assert.equal(compareKinds(await viewport(s), offline, screen).geometry.equal, false, what);
  }
  // Light, before the poster, which casts a shadow behind it: three.js draws none unless it is told to. No sign, whose glow lights only Cycles.
  const s = scene(), open: OfflineScene = { ...s, objects: s.objects.filter((o) => ['floor', 'poster'].includes(o.id)), lights: [s.lights[0]!], ambient: [0, 0, 0] }, a = await viewport(open), b = await draw(open);
  const worst = open.objects.map((o, id) => {
    let off = 0, n = 0;
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      const i = y * W + x, near = [-2, -1, 0, 1, 2].flatMap((dy) => [-2, -1, 0, 1, 2].map((dx) => i + dy * W + dx));
      // Away from edges, also those between two colours of the poster.
      if (near.some((j) => a.ids[j] !== id || b.ids[j] !== id || (o.id !== 'floor' && [0, 1, 2].some((c) => Math.abs(a.linear[j * 3 + c]! - a.linear[i * 3 + c]!) > 0.1 * a.linear[i * 3 + c]!)))) continue;
      if (o.id === 'floor' && onFloor(open.camera, W, H, x, y - 2)![2] < -1.9) continue;
      n++;
      for (let c = 0; c < 3; c++) off = Math.max(off, Math.abs(a.linear[i * 3 + c]! - b.linear[i * 3 + c]!) / b.linear[i * 3 + c]!);
    }
    t.diagnostic(`${o.id}: ${n} pixels, at most ${(off * 100).toFixed(3)}% apart`);
    return { n, off };
  });
  assert.ok(worst.every(({ n, off }) => n > 10 && off < 0.01), JSON.stringify(worst));
});
