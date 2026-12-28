// Draws the geometry of a registered scene (#292) with the product's own passes, as a second renderer.
//   cd <product with native/render/passes.ts> && node --import tsx <model>/gpu/render/registered-product.mjs <scenes.json> <scene> <width> <new folder> [camera]
// The product's camera is level and looks through the middle, so a scene with another camera is refused. For `camera`:
//   move-scene   turns and shears the scene in front of a level camera instead. The picture is the same, so this tests the
//                geometry of the renderer without its camera. It does not show that the product can take such a camera.
//   ignore-roll  gives the product the place and the direction only, which is wrong on purpose.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [source, name, size, folder, how = 'as-given'] = process.argv.slice(2), width = Number(size), height = width * 3 / 4;
const { geometryPasses } = await import(pathToFileURL(path.resolve('native/render/passes.ts')).href);
const contract = JSON.parse(readFileSync(source, 'utf8')), scene = contract.scenes.find(s => s.id === name), [w, h] = contract.resolutions[0], { camera } = scene;
if (!['as-given', 'move-scene', 'ignore-roll'].includes(how)) throw new Error(`no such camera: ${how}`);
const m = camera.worldFromCamera, turn = m.slice(0, 3).map(r => r.slice(0, 3)), eye = m.slice(0, 3).map(r => r[3]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
if (how === 'as-given' && (camera.cx !== w / 2 || camera.cy !== h / 2 || Math.abs(m[1][0]) > 1e-12)) { console.error('CAMERA_UNSUPPORTED: this renderer has no roll and no shifted lens'); process.exit(3); }
// Seen from the camera, sliding x and y along with the depth moves the whole picture, as a shifted lens does.
const moved = how === 'move-scene', slideX = (camera.cx - w / 2) / camera.fx, slideY = (h / 2 - camera.cy) / camera.fy, axis = k => turn.map(r => r[k]);
const place = p => { if (!moved) return p; const d = p.map((v, a) => v - eye[a]), [x, y, z] = [0, 1, 2].map(k => dot(d, axis(k))); return [x - slideX * z, y - slideY * z, z]; };
const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
// A normal goes the other way round: with the inverse, turned over.
const there = n => { if (!moved) return n; const [x, y, z] = [0, 1, 2].map(k => dot(n, axis(k))); return unit([x, y, z + slideX * x + slideY * y]); };
const back = ([x, y, z]) => { const c = [x, y, z - slideX * x - slideY * y]; return unit(turn.map(r => dot(r, c))); };
const position = moved ? [0, 0, 0] : eye, target = moved ? [0, 0, -1] : turn.map((r, a) => eye[a] - r[2]);

const triangles = [], sides = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
scene.objects.forEach((o, instance) => o.boxes.forEach(({ center, size, yawDeg }) => {
  const c = Math.cos(yawDeg * Math.PI / 180), s = Math.sin(yawDeg * Math.PI / 180);
  const at = i => { const [x, y, z] = size.map((v, a) => (i >> a & 1 ? v : -v) / 2); return [center[0] + c * x + s * z, center[1] + y, center[2] - s * x + c * z]; };
  sides.forEach((side, k) => {
    // The product works a normal out from the corners; here it comes from the box, as in its own meshes.
    const local = [0, 1, 2].map(a => (a === k >> 1 ? (k & 1 ? 1 : -1) : 0)), normal = [c * local[0] + s * local[2], local[1], -s * local[0] + c * local[2]], p = side.map(i => place(at(i)));
    for (const [a, b, d] of [[0, 1, 2], [0, 2, 3]]) triangles.push({ p: [p[a], p[b], p[d]], uv: [[0, 0], [0, 0], [0, 0]], normal: there(normal), instance, material: instance });
  });
}));
const resolved = { triangles, instances: scene.objects.map(o => ({ id: o.name, name: o.name, proxy: false })), materials: scene.objects.map(o => ({ id: o.name, version: 1, base: o.color, unlit: false, texture: null })), lights: [] };
const start = performance.now(), out = geometryPasses(resolved, { id: name, revision: 1, position, target, verticalFovDeg: 2 * Math.atan(h / 2 / camera.fy) * 180 / Math.PI, near: camera.near }, { width, height }), seconds = (performance.now() - start) / 1000;

if (moved) for (let p = 0; p < out.normal.length; p += 3) if (out.object[p / 3]) out.normal.set(back(out.normal.slice(p, p + 3)), p);

mkdirSync(folder);
const files = {};
for (const [label, data] of [['rgb', out.albedo], ['depth', out.depth.map(d => (Number.isFinite(d) ? d : 0))], ['normal', out.normal], ['object', Int32Array.from(out.object)]]) {
  const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  writeFileSync(path.join(folder, `${label}.bin`), raw);
  files[label] = createHash('sha256').update(raw).digest('hex');
}
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
writeFileSync(path.join(folder, 'capture.json'), `${JSON.stringify({ schema: 'scenographist.registered-capture.v1', scene: name, revision: scene.revision, width, height, rgbKind: 'base', files, about: { source: 'renderer', evidence: 'synthetic', renderer: 'Scenographist geometry passes', version: revision, device: 'cpu', camera: how, seconds: { all: Math.round(seconds * 1e3) / 1e3 } } }, null, 1)}\n`);
