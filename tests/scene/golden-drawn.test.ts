/**
 * Opt-in: the golden film scenes (#21) drawn with the pinned three.js through
 * their own camera, against a coverage worked out by hand, with a render
 * manifest and the image comparison of #26. Needs SCENO_PLAYWRIGHT and
 * SCENO_PRODUCT_PATH. The rasterizer is software: no graphics card is tested.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { digest } from "../../src/evaluation/contracts/index.ts";
import { installNetworkGuard } from "../../src/net/guard.ts";
import { compareRenders, fromDisplay, linearDigest, RENDER_SCHEMA, validateManifest, type Render, type RenderManifest, type ViewportEvent } from "../../src/production/render/index.ts";
import { PRODUCT_SHA } from "../../src/product/pin.ts";
import { fixture, type Scene } from "../../src/scene/fixtures/index.ts";
import { request } from "../production/render/helpers.ts";
import { project, records } from "./graph/support.ts";
import { assistant } from "./query/support.ts";

const playwright = process.env["SCENO_PLAYWRIGHT"], product = process.env["SCENO_PRODUCT_PATH"], skip = !product ? "SCENO_PRODUCT_PATH is not set" : !playwright ? "SCENO_PLAYWRIGHT is not set" : false;
const W = 320, H = 180;
const PAGE = `<!doctype html><canvas id=c></canvas><script type=module>
import * as THREE from '/three.module.js';
const r = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: false, preserveDrawingBuffer: true }); r.setPixelRatio(1); r.setSize(${W}, ${H}, false); const gl = r.getContext();
window.info = () => { const x = gl.getExtension('WEBGL_debug_renderer_info'); return { vendor: gl.getParameter(x.UNMASKED_VENDOR_WEBGL), adapter: gl.getParameter(x.UNMASKED_RENDERER_WEBGL), three: THREE.REVISION }; };
const read = () => { const b = new Uint8Array(${W * H * 4}), out = []; gl.readPixels(0, 0, ${W}, ${H}, gl.RGBA, gl.UNSIGNED_BYTE, b); for (let y = ${H - 1}; y >= 0; y--) for (let x = 0; x < ${W}; x++) for (let k = 0; k < 3; k++) out.push(b[(y * ${W} + x) * 4 + k]); return out; };
window.draw = (doc, cameraId, fov, drift) => {
  const s = new THREE.Scene(), o = doc.objects.find((x) => x.id === cameraId), cam = new THREE.PerspectiveCamera(fov, ${W} / ${H}, 0.01, 1000), rad = THREE.MathUtils.degToRad, pose = (n, x) => { n.position.set(x.position.x, x.position.y, x.position.z); n.rotation.set(rad(x.rotation.x), rad(x.rotation.y), rad(x.rotation.z), 'ZYX'); };
  pose(cam, o); cam.position.x += drift; s.add(new THREE.HemisphereLight(0xffffff, 0x292d30, 2)); const key = new THREE.DirectionalLight(0xffffff, 2); key.position.set(10, 20, 10); s.add(key);
  const meshes = doc.objects.filter((x) => x.id !== cameraId).map((x) => { const m = new THREE.Mesh(new THREE.BoxGeometry(x.size.width, x.size.height, x.size.depth), new THREE.MeshLambertMaterial({ color: 0x808080 })); pose(m, x); s.add(m); return m; });
  r.render(s, cam); const rgb = read(); meshes.forEach((m, i) => { m.material = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB((i + 1) * 0.2, 0, 0, THREE.SRGBColorSpace) }); });
  r.render(s, cam); return { rgb, ids: read().filter((_, i) => i % 3 === 0).map((v) => Math.round(v / 51) - 1) };
};
window.ready = true;
</script>`;
interface Page { goto(u: string): Promise<unknown>; waitForFunction(f: string): Promise<unknown>; evaluate<T>(f: string): Promise<T> }
interface Browser { version(): string; newPage(): Promise<Page>; close(): Promise<void> }

test("the golden film scenes fill the frame as worked out by hand, and repeat", { skip, timeout: 60_000 }, async (t) => {
  installNetworkGuard("local-only", { relax: true });
  t.after(() => installNetworkGuard("deny-all"));
  const three = join(product!, "node_modules/three/build"), server = createServer((q, s) => { const js = /^\/(three\.[a-z.]+\.js)$/.exec(q.url ?? "")?.[1]; s.setHeader("content-type", js ? "text/javascript" : "text/html"); s.end(js ? readFileSync(join(three, js)) : PAGE); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const { chromium } = await import(pathToFileURL(join(playwright!, "index.mjs")).href) as { chromium: { launch(o: object): Promise<Browser> } };
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage(), address = server.address();
  assert.ok(address && typeof address === "object");
  await page.goto(`http://127.0.0.1:${address.port}/`); await page.waitForFunction("window.ready");
  const info = await page.evaluate<{ vendor: string; adapter: string; three: string }>("info()");

  const shoot = async (caseId: string, drift = 0): Promise<Render & { covered: { across: number; down: number } }> => {
    const c = fixture(caseId), live = structuredClone((c.input as { scene: Scene }).scene), base = records({ projectId: live.projectId, sceneId: live.id, live });
    // The angle comes from the scene question, not from this test.
    const lens = (await assistant(base)).query({ kind: "camera", of: { id: "cam-a" }, subject: null }); assert.ok(lens.status === "answered");
    const fov = (lens.claims[0]!.value as { verticalDeg: number }).verticalDeg, eye = live.objects.find((o) => o.id === "cam-a")!.position, sceneDigest = (await project(base)).sceneDigest;
    const f = await page.evaluate<{ rgb: number[]; ids: number[] }>(`draw(${JSON.stringify(live)}, 'cam-a', ${fov}, ${drift})`), image = fromDisplay(Uint8Array.from(f.rgb), W, H, Int32Array.from(f.ids), ["flat"]);
    const manifest: RenderManifest = {
      schema: RENDER_SCHEMA, id: caseId, workload: "viewport-webgl", evidenceClass: "measured", scene: { revision: live.revision, digest: sceneDigest }, frame: 0, assets: [],
      camera: { id: "cam-a", revision: live.revision, position: [eye.x, eye.y, eye.z], target: [eye.x, eye.y, eye.z - 1], verticalFovDeg: fov, near: 0.01, far: 1000 },
      lights: [{ id: "sky", kind: "hemisphere", position: [0, 1, 0], color: [1, 1, 1], intensity: 2, unit: "three" }, { id: "key", kind: "directional", position: [10, 20, 10], color: [1, 1, 1], intensity: 2, unit: "three" }],
      renderer: { name: "three-webgl", version: `r${info.three}`, sourceSha: PRODUCT_SHA }, runtime: { name: "chromium", version: browser.version(), os: process.platform },
      device: { executed: "gpu", vendor: info.vendor, adapter: info.adapter, driver: info.adapter, claimed: "software-gpu" }, request: { backend: "gpu", fallbackAllowed: false }, seed: 0, samples: 1, width: W, height: H,
      color: { working: "lin_rec709", transfer: "srgb-oetf", display: "sRGB", view: "Standard", configDigest: digest(["none", "srgb"]) }, exposure: 1, toneMap: "none", environment: "none", backgroundLinear: [0, 0, 0], output: { linearDigest: linearDigest(image), fileSha256: null },
    };
    assert.deepEqual(validateManifest(manifest), []);
    const session: ViewportEvent[] = [{ type: "context-created", generation: 1 }, { type: "scene-applied", generation: 1, revision: live.revision, sceneDigest }, { type: "frame-captured", generation: 1, captureId: caseId }], row = f.ids.slice(90 * W, 91 * W), column = Array.from({ length: H }, (_, y) => f.ids[y * W + 160]!);
    return { manifest, image, session, covered: { across: row.filter((x) => x === 0).length, down: column.filter((x) => x === 0).length } };
  };
  // At its near face, 3.99 m away, the frame is 0.72 · 3.99 = 2.8728 m by 0.405 · 3.99 = 1.61595 m.
  const fits = await shoot("film-flat-in-frame"), wide = await shoot("film-flat-too-wide"), near = (got: number, want: number) => assert.ok(Math.abs(got - want) <= 1, `${got} pixels, ${want.toFixed(1)} by hand`);
  near(fits.covered.across, (320 * 2.4) / 2.8728); near(fits.covered.down, (180 * 1.4) / 1.61595);
  assert.equal(wide.covered.across, W, "the 3.2 m flat runs out of both sides"); near(wide.covered.down, (180 * 1.4) / 1.61595);

  const against = async (id: string, drift?: number) => compareRenders(request(fits, await shoot(id, drift), "viewport-software")), again = await against("film-flat-in-frame");
  assert.deepEqual([again.status, again.reference.linear], ["accepted", again.candidate.linear], JSON.stringify([again.blockers, again.findings]));
  assert.equal((await against("film-flat-in-frame", 0.05)).status, "rejected", "a camera that moved 5 cm is not the same picture");
  t.diagnostic(`flat covers ${fits.covered.across} × ${fits.covered.down} of ${W} × ${H}; three r${info.three}, browser ${browser.version()}, ${info.adapter}`);
});
