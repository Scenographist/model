/**
 * Opt-in: draws with the pinned three.js in a real browser and compares pixels
 * with numbers worked out by hand. Needs SCENO_PLAYWRIGHT (an installed
 * playwright module) and SCENO_PRODUCT_PATH. The rasterizer is software, so
 * this says nothing about a graphics card.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { installNetworkGuard } from "../../../src/net/guard.ts";
import { lensAngles, linearOf, toDisplay, toLinear, upwardGain } from "../../../src/scene/look/index.ts";

const playwright = process.env["SCENO_PLAYWRIGHT"], product = process.env["SCENO_PRODUCT_PATH"], skip = !product ? "SCENO_PRODUCT_PATH is not set" : !playwright ? "SCENO_PLAYWRIGHT is not set" : false;
const N = 200;
const PAGE = `<!doctype html><canvas id=c></canvas><script type=module>
import * as THREE from '/three.module.js';
const r = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: false, preserveDrawingBuffer: true }); r.setPixelRatio(1); r.setSize(${N}, ${N}, false);
const gl = r.getContext(), pixel = (x, y) => { const b = new Uint8Array(4); gl.readPixels(x, ${N} - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); return [b[0], b[1], b[2]]; };
window.info = () => { const x = gl.getExtension('WEBGL_debug_renderer_info'); return { adapter: x && gl.getParameter(x.UNMASKED_RENDERER_WEBGL), three: THREE.REVISION, toneMapping: r.toneMapping, exposure: r.toneMappingExposure, output: r.outputColorSpace }; };
// A floor from above, under the viewport's two fixed lights.
window.floor = (color, kind, metalness) => {
  const s = new THREE.Scene(), cam = new THREE.PerspectiveCamera(45, 1, 0.01, 200000); cam.up.set(0, 0, -1); cam.position.set(0, 5, 0); cam.lookAt(0, 0, 0);
  s.add(new THREE.HemisphereLight(0xffffff, 0x292d30, 2)); const key = new THREE.DirectionalLight(0xffffff, 2); key.position.set(10, 20, 10); s.add(key);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2), kind === 'lambert' ? new THREE.MeshLambertMaterial({ color }) : new THREE.MeshStandardMaterial({ color, roughness: 1, metalness })); s.add(m);
  r.render(s, cam); return pixel(100, 100);
};
// White square of half size h at distance d: its half width in pixels, along one row and one column.
window.square = (fov, h, d) => {
  const s = new THREE.Scene(), cam = new THREE.PerspectiveCamera(fov, 1, 0.01, 200000), m = new THREE.Mesh(new THREE.PlaneGeometry(2 * h, 2 * h), new THREE.MeshBasicMaterial()); m.position.z = -d; s.add(m); r.render(s, cam);
  let row = 0, column = 0; for (let i = 0; i < ${N}; i++) { row += pixel(i, 100)[0] > 127; column += pixel(100, i)[0] > 127; } return [row / 2, column / 2];
};
// One stage light straight down from height h, as the viewport makes it: the pixel at a distance x from the centre.
window.beam = (angle, h, x, wall) => {
  const s = new THREE.Scene(), cam = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100); cam.up.set(0, 0, -1); cam.position.set(0, h + 2, 0); cam.lookAt(0, 0, 0); r.shadowMap.enabled = true;
  const spot = new THREE.SpotLight(0xffffff, 40, 0, THREE.MathUtils.degToRad(angle / 2), 0.3, 1.5); spot.position.set(0, h, 0); s.add(spot, spot.target);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: new THREE.Color(0.5, 0.5, 0.5) })); m.receiveShadow = true; s.add(m);
  if (wall) { const w = new THREE.Mesh(new THREE.BoxGeometry(9, 0.1, 9), new THREE.MeshLambertMaterial({ visible: false })); w.position.y = h / 2; w.castShadow = true; s.add(w); }
  r.render(s, cam); return pixel(100 + Math.round(x * 20), 100)[0];
};
window.ready = true;
</script>`;
interface Page { goto(u: string): Promise<unknown>; waitForFunction(f: string): Promise<unknown>; evaluate<T>(f: string): Promise<T> }
interface Browser { version(): string; newPage(): Promise<Page>; close(): Promise<void> }

test("the renderer draws the hand-worked numbers", { skip, timeout: 60_000 }, async (t) => {
  installNetworkGuard("local-only", { relax: true });
  t.after(() => installNetworkGuard("deny-all"));
  const three = join(product!, "node_modules/three/build");
  const server = createServer((q, s) => { const js = /^\/(three\.[a-z.]+\.js)$/.exec(q.url ?? "")?.[1]; s.setHeader("content-type", js ? "text/javascript" : "text/html"); s.end(js ? readFileSync(join(three, js)) : PAGE); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const { chromium } = await import(pathToFileURL(join(playwright!, "index.mjs")).href) as { chromium: { launch(o: object): Promise<Browser> } };
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage(), address = server.address();
  assert.ok(address && typeof address === "object");
  await page.goto(`http://127.0.0.1:${address.port}/`); await page.waitForFunction("window.ready");
  const info = await page.evaluate<{ adapter: string; three: string; toneMapping: number; exposure: number; output: string }>("info()");
  t.diagnostic(`three r${info.three}, browser ${browser.version()}, ${info.adapter}`);
  assert.deepEqual([info.toneMapping, info.exposure, info.output], [0, 1, "srgb"]);

  const code = (linear: number) => Math.round(Math.min(1, toDisplay(linear)) * 255), close = (got: number, want: number, by: number, what: string) => assert.ok(Math.abs(got - want) <= by, `${what}: drew ${got}, worked out ${want}`);
  const floor = (hex: string, kind = "lambert", metalness = 0) => page.evaluate<number[]>(`floor('${hex}', '${kind}', ${metalness})`);
  for (const hex of ["#808080", "#b03020", "#efefef", "#101010"]) { const drawn = await floor(hex); linearOf(hex).forEach((c, k) => close(drawn[k]!, code(c * upwardGain), 1, `${hex} channel ${k}`)); }
  assert.ok((await floor("#ededed"))[0]! < 255); assert.deepEqual(await floor("#f0f0f0"), await floor("#ffffff"), "two whites that a designer can tell apart are drawn the same");
  const [metal, paint] = [await floor("#c0c0c0", "standard", 1), await floor("#c0c0c0", "standard", 0)];
  t.diagnostic(`#c0c0c0 is drawn as ${paint[0]} when painted and ${metal[0]} when metal`);
  assert.ok(toLinear(metal[0]! / 255) < toLinear(paint[0]! / 255) / 3, `metal ${metal[0]}, paint ${paint[0]}`);

  // Half size h at distance d covers 100 · (h/d) / tan(fov/2) pixels either side.
  for (const p of [{ sensorWidth: 36, sensorHeight: 24, focalLength: 35, aspect: "1.85:1" }, { sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 85, aspect: "4:3" }]) {
    const { vertical } = lensAngles(p)!, want = (100 * 0.1) / Math.tan((vertical * Math.PI) / 360), got = await page.evaluate<number[]>(`square(${vertical}, 0.5, 5)`);
    for (const g of got) close(g, want, 1, `${p.focalLength} mm`);
  }
  // Straight below: 40 cd / 4^1.5 = 5, times 0.5 / π = 0.79577. 26° from 4 m reaches 0.9235 m.
  const beam = (x: number, wall = false) => page.evaluate<number>(`beam(26, 4, ${x}, ${wall})`);
  close(await beam(0), code((40 / 4 ** 1.5) * (0.5 / Math.PI)), 1, "under the light"); assert.ok(await beam(0.85) > 0); assert.equal(await beam(1), 0);
  assert.equal(await beam(0, true), await beam(0), "a stage light goes through a solid slab");
});
