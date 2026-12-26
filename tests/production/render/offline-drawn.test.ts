/**
 * Stills drawn by Blender's Cycles on this CPU. SCENO_BPY_PYTHON names a Python
 * that can import `bpy` 5.3.1. Brightness is checked against sums done by hand,
 * then the scene is drawn wrong in one way at a time.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import { compareRenders, comparisonProfile, profileDigest, renderOffline, srgbEncode, type OfflineScene, type OfflineStill, type Render } from '../../../src/production/render/index.ts';
import { FLOOR, LAMP, onFloor, png, request, scene, SETTINGS } from './offline-scene.ts';

const python = process.env.SCENO_BPY_PYTHON ?? '', skip = python ? false : 'SCENO_BPY_PYTHON is not set: no offline renderer was run';
const { width: W, height: H } = SETTINGS;
const compare = (reference: Render, candidate: Render) => compareRenders({ reference, candidate, approvedReference: digest(reference.manifest), profileId: 'offline-still-cpu', approvedProfile: profileDigest(comparisonProfile('offline-still-cpu')) });
/** The rows of an 8-bit RGB PNG. */
function display(file: Uint8Array): Buffer {
  const b = Buffer.from(file), data: Buffer[] = [];
  for (let at = 8; at < b.length; at += b.readUInt32BE(at) + 12) if (b.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(b.subarray(at + 8, at + 8 + b.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(data)), line = W * 3, out = Buffer.alloc(line * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < line; x++) {
    const left = x < 3 ? 0 : out[y * line + x - 3]!, up = y ? out[(y - 1) * line + x]! : 0, corner = y && x >= 3 ? out[(y - 1) * line + x - 3]! : 0, p = left + up - corner;
    const paeth = Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner) ? left : Math.abs(p - up) <= Math.abs(p - corner) ? up : corner;
    out[y * line + x] = raw[y * (line + 1) + 1 + x]! + [0, left, up, (left + up) >> 1, paeth][raw[y * (line + 1)]!]!;
  }
  return out;
}

test('brightness and place agree with sums done by hand', { skip, timeout: 60_000 }, async (t) => {
  const bare = (lights: OfflineScene['lights'], ambient = 0): OfflineScene => ({ ...scene(), objects: scene().objects.slice(0, 1), lights, ambient: [ambient, ambient, ambient] });
  const sun = { id: 'sun', kind: 'sun' as const, position: [0, 4, 0] as [number, number, number], target: [3, 0, 0] as [number, number, number], color: [1, 0.5, 0.25] as [number, number, number], intensity: 2, coneDeg: null, softness: null };
  // Lambert: colour / π · lux. The point lamp gives I·cosθ/d², the sun its lux times 4/5, and even light its own value.
  const cases: [string, OfflineScene, (x: number, z: number, ch: number) => number][] = [
    ['point', bare([scene().lights[0]!]), (x, z) => (12 * LAMP[1]) / Math.hypot(x - LAMP[0], LAMP[1], z - LAMP[2]) ** 3 / Math.PI], ['sun', bare([sun]), (_x, _z, ch) => (2 * 0.8 * sun.color[ch]!) / Math.PI], ['even', bare([], 0.3), () => 0.3],
  ];
  const direct = await Promise.all(cases.map(([, s]) => renderOffline(request(python, s, { settings: { ...SETTINGS, bounces: 0, threads: 1 } }))));
  cases.forEach(([name, s, light], k) => {
    const { linear, ids } = direct[k]!.render.image;
    let worst = 0, checked = 0, misplaced = 0, beyond = 0;
    const exact = (x: number, y: number, ch: number): number => { const p = onFloor(s.camera, W, H, x, y)!; return FLOOR[ch]! * light(p[0], p[2], ch); };
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x, p = onFloor(s.camera, W, H, x, y), inside = p !== null && Math.abs(p[0]) < 5 && p[2] > -3 && p[2] < 5;
      if (inside !== (ids[i] === 0)) misplaced++;
      const reach = [-2, -1, 0, 1, 2], around = reach.flatMap((dy) => reach.map((dx) => [x + dx, y + dy] as const));
      if (x < 2 || y < 2 || x > W - 3 || y > H - 3 || !around.every(([u, v]) => ids[v * W + u] === 0)) continue;
      checked++;
      for (let ch = 0; ch < 3; ch++) {
        // The pixel filter of Cycles reaches 1.5 pixels, so a value lies among those of the pixels up to two away.
        const want = exact(x, y, ch), near = around.map(([u, v]) => Math.abs(exact(u, v, ch) - want)), off = Math.abs(linear[i * 3 + ch]! - want);
        if (off > Math.max(...near) + 1e-5 * want) beyond++;
        worst = Math.max(worst, off / want);
      }
    }
    t.diagnostic(`${name}: ${checked} pixels, worst ${(worst * 100).toFixed(4)}%, ${misplaced} in another place`);
    assert.ok(checked > 7_000 && beyond === 0 && misplaced === 0, `${name}: ${beyond} of ${checked} beyond their neighbours, ${misplaced} misplaced`);
  });
});

test('a still repeats exactly, and one drawn wrong is rejected however alike the whole picture is', { skip, timeout: 110_000 }, async (t) => {
  const draw = (s: OfflineScene, over: Partial<typeof SETTINGS> = {}, assets?: Map<string, Uint8Array>): Promise<OfflineStill> => renderOffline(request(python, s, { settings: { ...SETTINGS, ...over }, ...(assets ? { assets } : {}) }));
  const right = await draw(scene()), again = await draw(scene(), { threads: 1 });
  assert.equal(right.receipt.linear, again.receipt.linear, 'the number of threads changes nothing');
  assert.equal(right.receipt.picture, again.receipt.picture);
  assert.equal(sha256(right.png), right.receipt.picture);
  const ok = compare(right.render, again.render);
  assert.deepEqual([ok.status, ok.evidenceClass], ['accepted', 'measured'], JSON.stringify([ok.blockers, ok.findings]));
  assert.equal(right.render.manifest.renderer.sourceSha, '6dba84d904e6', 'the bpy 5.3.1 this was written for');
  assert.ok(right.receipt.peakMemoryBytes > 1e8 && right.receipt.seconds.draw > 0);

  // The picture for people is the linear one through the sRGB curve, and nothing else.
  const shown = display(right.png);
  let off = 0;
  right.render.image.linear.forEach((v, i) => { off = Math.max(off, Math.abs(shown[i]! - srgbEncode(v) * 255)); });
  assert.ok(off <= 1, `a pixel is ${off} steps from the curve`);

  const change = (f: (s: OfflineScene) => void): OfflineScene => { const s = scene(); f(s); return s; };
  const shift = (s: OfflineScene, id: string, dx: number): void => { s.objects.find((o) => o.id === id)!.positions.forEach((p) => { p[0] += dx; }); };
  const old = png(4, 4, (x, y) => (y < 2 ? (x < 2 ? [185, 30, 30] : [30, 160, 60]) : x < 2 ? [40, 60, 190] : [128, 128, 128]));
  const wrong: [string, OfflineScene, string, Map<string, Uint8Array>?][] = [
    ['the sign is missing', change((s) => { s.objects.pop(); }), 'missing-object'],
    ['the plinth is 4 cm further right', change((s) => shift(s, 'plinth', 0.04)), 'object-moved'],
    ['the camera is 5 cm further right', change((s) => { s.camera.position[0] += 0.05; }), 'object-moved'],
    ['the lens is 41° for 40°', change((s) => { s.camera.verticalFovDeg = 41; }), 'object-moved'],
    ['the red is 5% brighter', change((s) => { s.materials[2]!.color = [0.63, 0.0525, 0.042]; }), 'object-colour'],
    ['the lamp is 3% stronger', change((s) => { s.lights[0]!.intensity *= 1.03; }), 'object-colour'],
    ['the poster is an older print', change((s) => { s.assets[0]!.digest = sha256(old); }), 'object-colour', new Map([['poster-file', old]])],
    ['the poster is read as linear', change((s) => { s.assets[0]!.colorSpace = 'linear'; }), 'object-colour'],
  ];
  const drawn: OfflineStill[] = [];
  for (let k = 0; k < wrong.length; k += 4) drawn.push(...await Promise.all(wrong.slice(k, k + 4).map(([, s, , a]) => draw(s, { threads: 1 }, a))));
  const rows = wrong.map(([name, , code], k) => {
    // The fault is not declared: the candidate says that it is the approved scene. Declared, it is blocked.
    const { image, manifest } = drawn[k]!.render, lie = { ...right.render.manifest, output: manifest.output }, r = compare(right.render, { image, manifest: lie });
    assert.equal(compare(right.render, drawn[k]!.render).status, 'blocked', name);
    assert.ok(r.status === 'rejected' && r.findings.some((f) => f.code === code), `${name}: ${r.findings.map((f) => f.code).join() || r.status}`);
    return { drawn: name, found: [...new Set(r.findings.map((f) => f.code))], wholePictureLikeness: Number(r.overall.meanSsim!.toFixed(4)) };
  });
  for (const r of rows) t.diagnostic(`${r.drawn}: ${r.found.join(', ')}; whole picture ${r.wholePictureLikeness}`);
  assert.ok(rows.filter((r) => r.wholePictureLikeness > 0.99).length >= 4, 'most faults leave the whole picture alike');
  if (process.env.SCENO_OFFLINE_RECEIPT) writeFileSync(process.env.SCENO_OFFLINE_RECEIPT, `${JSON.stringify({ note: 'Written by tests/production/render/offline-drawn.test.ts from a synthetic scene.', profile: ok.profile, right: right.receipt, again: { linear: again.receipt.linear, picture: again.receipt.picture, status: ok.status }, wrong: rows }, null, 1)}\n`, { flag: 'wx' });
});

test('a GPU is refused, and never replaced by the CPU', { skip, timeout: 60_000 }, async () => {
  await assert.rejects(renderOffline(request(python, scene(), { settings: { ...SETTINGS, backend: 'gpu' } })), /DEVICE_UNAVAILABLE|DEVICE_NOT_QUALIFIED/);
});
