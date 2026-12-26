/**
 * Opt-in: draws a small three.js scene in a real browser with the viewport's
 * renderer settings, then loses the WebGL context for real. It needs
 * SCENO_PLAYWRIGHT (the path of an installed playwright module) as well as
 * SCENO_PRODUCT_PATH. It shows what this browser and rasterizer do. It is not
 * the product's viewport component.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { classifyDevice, compareRenders, fromDisplay, linearDigest, RENDER_SCHEMA, supportedClaim, validateManifest, type Render, type RenderManifest, type ViewportEvent } from '../../../src/production/render/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { codes } from '../../evaluation/contracts/helpers.ts';
import { productSkip } from '../../evaluation/product-tree.ts';
import { request } from './helpers.ts';

const playwright = process.env['SCENO_PLAYWRIGHT'];
const skip = productSkip(true) || (playwright ? false : 'SCENO_PLAYWRIGHT is not set');
const W = 160, H = 96;

const PAGE = `<!doctype html><canvas id=c width=${W} height=${H}></canvas><script type=module>
import * as THREE from '/three.module.js';
const boxes = [['floor', [4, 0.1, 4], [0, 0, 0], 0x808080], ['plinth', [0.8, 1, 0.8], [-0.7, 0.55, 0], 0xb03020], ['case', [0.7, 0.7, 0.7], [0.9, 0.4, 0.3], 0xffffff]];
const texel = { v2: [60, 120, 200, 255], v1: [200, 120, 60, 255] };
window.log = []; let generation = 0, r, canvas = document.getElementById('c');
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); log.push({ type: 'context-lost', generation }); });
canvas.addEventListener('webglcontextrestored', () => log.push({ type: 'context-restored', generation }));
window.build = () => { r = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true }); r.setPixelRatio(1); r.setSize(${W}, ${H}, false); generation++; log.push({ type: 'context-created', generation }); };
window.info = () => { const gl = r.getContext(), x = gl.getExtension('WEBGL_debug_renderer_info'); return { vendor: x && gl.getParameter(x.UNMASKED_VENDOR_WEBGL), adapter: x && gl.getParameter(x.UNMASKED_RENDERER_WEBGL), toneMapping: r.toneMapping, output: r.outputColorSpace, three: THREE.REVISION }; };
window.lose = () => { window.ext = r.getContext().getExtension('WEBGL_lose_context'); ext.loseContext(); };
window.restore = () => ext.restoreContext();
window.isLost = () => r.getContext().isContextLost();
window.draw = (texture, texDigest, sceneDigest, o = {}) => {
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(40, ${W} / ${H}, 0.1, 50);
  cam.position.set(o.dx ?? 0, 2, 5); cam.lookAt(o.dx ?? 0, 0.4, 0); scene.background = new THREE.Color(0x111114);
  const t = new THREE.DataTexture(new Uint8Array(texel[texture]), 1, 1); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
  const meshes = boxes.map(([id, s, p, c]) => { const m = new THREE.Mesh(new THREE.BoxGeometry(...s), new THREE.MeshLambertMaterial(id === 'case' ? { map: t } : { color: c })); m.position.set(...p); m.name = id; m.visible = id !== o.hide; scene.add(m); return m; });
  const key = new THREE.DirectionalLight(0xffffff, 2); key.position.set(2, 4, 3); scene.add(key, new THREE.AmbientLight(0xffffff, 0.3));
  const read = () => { const gl = r.getContext(), b = new Uint8Array(${W * H * 4}); gl.readPixels(0, 0, ${W}, ${H}, gl.RGBA, gl.UNSIGNED_BYTE, b); const out = []; for (let y = ${H - 1}; y >= 0; y--) for (let x = 0; x < ${W}; x++) for (let k = 0; k < 3; k++) out.push(b[(y * ${W} + x) * 4 + k]); return out; };
  // Object mask: a second pass with one flat colour per object.
  const keep = meshes.map((m) => m.material); const bg = scene.background; scene.background = new THREE.Color(0);
  meshes.forEach((m, i) => { m.material = new THREE.MeshBasicMaterial(); m.material.color.setRGB((i + 1) * 0.2, 0, 0, THREE.SRGBColorSpace); });
  r.render(scene, cam); const mask = read();
  meshes.forEach((m, i) => { m.material = keep[i]; }); scene.background = bg;
  r.render(scene, cam); const rgb = read();
  log.push({ type: 'scene-applied', generation, revision: 1, sceneDigest }, { type: 'asset-uploaded', generation, assetId: 'case-map', digest: texDigest }, { type: 'frame-captured', generation, captureId: o.capture ?? 'viewport-1' });
  return { rgb, ids: mask.filter((_, i) => i % 3 === 0).map((v) => Math.round(v / 51) - 1) };
};
build(); window.ready = true;
</script>`;

interface Frame { rgb: number[]; ids: number[] }
interface Page { goto(u: string): Promise<unknown>; waitForFunction(f: string): Promise<unknown>; evaluate<T>(f: string): Promise<T> }
interface Browser { version(): string; newPage(): Promise<Page>; close(): Promise<void> }

test('a software-rasterized viewport repeats, reports itself as software, and survives a real context loss', { skip, timeout: 60_000 }, async (t) => {
  installNetworkGuard('local-only', { relax: true });
  t.after(() => installNetworkGuard('deny-all'));
  const three = join(process.env['SCENO_PRODUCT_PATH']!, 'node_modules/three/build');
  const server = createServer((q, s) => {
    const js = /^\/(three\.[a-z.]+\.js)$/.exec(q.url ?? '')?.[1];
    s.setHeader('content-type', js ? 'text/javascript' : 'text/html');
    s.end(js ? readFileSync(join(three, js)) : PAGE);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const { chromium } = await import(pathToFileURL(join(playwright!, 'index.mjs')).href) as { chromium: { launch(o: object): Promise<Browser> } };
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage(), address = server.address();
  assert.ok(address && typeof address === 'object');
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.waitForFunction('window.ready');
  const info = await page.evaluate<{ vendor: string | null; adapter: string | null; toneMapping: number; output: string; three: string }>('info()');
  t.diagnostic(`three r${info.three}, browser ${browser.version()}, adapter ${info.adapter}`);
  // The product viewport sets neither, so these are the defaults it runs with.
  assert.deepEqual([info.toneMapping, info.output], [0, 'srgb']);
  const device = { executed: 'gpu' as const, vendor: info.vendor, adapter: info.adapter, driver: info.adapter };
  assert.equal(classifyDevice(device).deviceClass, 'software-gpu');

  const v2 = sha256('case-map-v2'), v1 = sha256('case-map-v1'), scene = sha256('viewport-probe');
  const shoot = (o: object = {}, texture = 'v2', d = v2) => page.evaluate<Frame>(`draw('${texture}', '${d}', '${scene}', ${JSON.stringify(o)})`);
  const log = () => page.evaluate<ViewportEvent[]>('log.splice(0)');
  const wrap = (f: Frame, session: ViewportEvent[]): Render => {
    const image = fromDisplay(Uint8Array.from(f.rgb), W, H, Int32Array.from(f.ids), ['floor', 'plinth', 'case']);
    const manifest: RenderManifest = {
      schema: RENDER_SCHEMA, id: 'viewport-1', workload: 'viewport-webgl', evidenceClass: 'measured', scene: { revision: 1, digest: scene }, frame: 0, assets: [{ id: 'case-map', digest: v2 }],
      camera: { id: 'probe', revision: 1, position: [0, 2, 5], target: [0, 0.4, 0], verticalFovDeg: 40, near: 0.1, far: 50 },
      lights: [{ id: 'key', kind: 'directional', position: [2, 4, 3], color: [1, 1, 1], intensity: 2, unit: 'three' }, { id: 'fill', kind: 'ambient', position: [0, 0, 0], color: [1, 1, 1], intensity: 0.3, unit: 'three' }],
      renderer: { name: 'three-webgl', version: `r${info.three}`, sourceSha: PRODUCT_SHA }, runtime: { name: 'chromium', version: browser.version(), os: process.platform },
      device: { ...device, claimed: 'software-gpu' }, request: { backend: 'gpu', fallbackAllowed: false }, seed: 0, samples: 1, width: W, height: H,
      color: { working: 'lin_rec709', transfer: 'srgb-oetf', display: 'sRGB', view: 'Standard', configDigest: digest([info.toneMapping, info.output]) }, exposure: 1, toneMap: 'none', environment: 'none', backgroundLinear: [0.0056, 0.0056, 0.007],
      output: { linearDigest: linearDigest(image), fileSha256: null },
    };
    return { manifest, image, session };
  };
  const reference = wrap(await shoot(), await log());
  assert.deepEqual(validateManifest(reference.manifest), []);
  assert.match(supportedClaim(reference.manifest), /nothing about GPU hardware/);
  const boot: ViewportEvent[] = [{ type: 'context-created', generation: 1 }];
  const against = async (o: object, texture = 'v2', d = v2) => compareRenders(request(reference, wrap(await shoot(o, texture, d), [...boot, ...await log()]), 'viewport-software'));
  const repeat = await against({});
  assert.deepEqual([repeat.status, repeat.reference.linear === repeat.candidate.linear], ['accepted', true], JSON.stringify([repeat.blockers, repeat.findings]));
  assert.ok((await against({ hide: 'plinth' })).findings.some((f) => f.code === 'missing-object'));
  assert.equal((await against({ dx: 0.05 })).status, 'rejected');
  // An old texture that the log admits to is blocked. One the log hides is still seen in the pixels.
  assert.ok(codes((await against({}, 'v1', v1)).blockers).includes('stale-texture'));
  assert.ok((await against({}, 'v1', v2)).findings.some((f) => f.code === 'object-colour' && f.at === 'case'));

  await page.evaluate('lose()');
  await page.waitForFunction('isLost()');
  const dead = compareRenders(request(reference, wrap(await shoot(), [...boot, ...await log()]), 'viewport-software'));
  assert.ok(codes(dead.blockers).includes('captured-after-context-loss'));
  await page.evaluate('restore()');
  await page.waitForFunction('!isLost()');
  await page.evaluate('build()');
  const rebuilt = compareRenders(request(reference, wrap(await shoot(), [...boot, { type: 'context-lost', generation: 1 }, ...await log()]), 'viewport-software'));
  assert.equal(rebuilt.status, 'accepted', JSON.stringify([rebuilt.blockers, rebuilt.findings]));
});
