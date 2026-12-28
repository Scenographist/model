/**
 * Stills drawn by Blender's Cycles on this CPU. SCENO_BPY_PYTHON names a Python
 * that can import `bpy` 5.3.1. Brightness is checked against sums done by hand,
 * then the scene is drawn wrong in one way at a time.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import { compareRenders, comparisonProfile, profileDigest, readRgb, renderOffline, srgbDecode, srgbEncode, type OfflineScene, type OfflineStill, type Render, type Triple } from '../../../src/production/render/index.ts';
import { box, FLOOR, LAMP, onFloor, png, request, scene, SETTINGS } from './offline-scene.ts';

const python = process.env.SCENO_BPY_PYTHON ?? '', skip = python ? false : 'SCENO_BPY_PYTHON is not set: no offline renderer was run';
const { width: W, height: H } = SETTINGS;
const compare = (reference: Render, candidate: Render) => compareRenders({ reference, candidate, approvedReference: digest(reference.manifest), profileId: 'offline-still-cpu', approvedProfile: profileDigest(comparisonProfile('offline-still-cpu')) });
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

test('textures, spots, glow, metal, background, near and far agree with sums done by hand', { skip, timeout: 60_000 }, async () => {
  // Seen from 4 m above, looking straight down: right is +X and up in the picture is −Z.
  type Part = Partial<OfflineScene>; const base = scene(), color: Triple = [0.5, 0.4, 0.3];
  const plate = (y = 0): OfflineScene['objects'][number] => ({ id: 'plate', material: 'm', positions: [[-2, y, -2], [2, y, -2], [2, y, 2], [-2, y, 2]], triangles: [[0, 3, 2], [0, 2, 1]], uvs: [[0, 0], [1, 0], [1, 1], [0, 1]] });
  const material = (over: Partial<OfflineScene['materials'][number]>): Part => ({ materials: [{ id: 'm', kind: 'matte', color, roughness: 1, metallic: 0, texture: null, opacity: 1, ...over }] });
  const down = (part: Part, over: Partial<OfflineScene['camera']> = {}): OfflineScene => ({ ...base, camera: { ...base.camera, position: [0, 4, 0], target: [0, 0, 0], verticalFovDeg: 40, ...over }, objects: [plate()], lights: [], assets: [], ambient: [0, 0, 0], ...material({}), ...part });
  const spot = (softness: number): Part => ({ lights: [{ id: 'spot', kind: 'spot', position: [0, 2, 0], target: [0, 0, 0], color: [1, 0.5, 1], intensity: 20, coneDeg: 40, softness }] });
  const at = async (s: OfflineScene, points: [number, number][], bounces = 0): Promise<number[][]> => {
    const { image } = (await renderOffline(request(python, s, { settings: { ...SETTINGS, samples: 16, bounces, threads: 1 } }))).render;
    // Points in metres on a plate that is 4 m below the camera.
    const scale = H / 2 / (4 * Math.tan(Math.PI / 9));
    return points.map(([x, z]) => { const i = Math.floor(H / 2 + z * scale) * W + Math.floor(W / 2 + x * scale); return [...image.linear.subarray(i * 3, i * 3 + 3)]; });
  };
  const close = (got: number[][], want: number[][], what: string, within = 0.005): void => got.forEach((g, i) => g.forEach((v, ch) => assert.ok(Math.abs(v - want[i]![ch]!) <= within * want[i]![ch]! + 1e-6, `${what} ${i}: ${g} for ${want[i]}`)));
  const ring = (r: number): [number, number][] => [[r, 0], [-r, 0], [0, r], [0, -r]], none = [0, 0, 0];
  const lit = (r: number): number[] => color.map((c, ch) => (c / Math.PI) * 20 * [1, 0.5, 1][ch]! * 2 / Math.hypot(r, 2) ** 3);
  const print: Part = { assets: base.assets, ambient: [1, 1, 1], ...material({ texture: 'poster-file', color: [1, 1, 0.5] }) };
  const ceiling: Part = { objects: [plate(), { ...plate(9), id: 'ceiling', material: 'lamp' }], materials: [{ id: 'm', kind: 'standard', color, roughness: 0, metallic: 1, texture: null, opacity: 1 }, { id: 'lamp', kind: 'glow', color: [3, 2, 1], roughness: 1, metallic: 0, texture: null, opacity: 1 }] };
  const texel = (r: number, g: number, b: number): number[] => [srgbDecode(r / 255), srgbDecode(g / 255), srgbDecode(b / 255) / 2];
  await Promise.all([
    // The four corners of the poster file, by its own bytes.
    at(down(print), [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]).then((g) => close(g, [texel(200, 30, 30), texel(30, 160, 60), texel(40, 60, 190), texel(128, 128, 128)], 'texture', 1e-4)),
    // A cone of 40° reaches 0.728 m from its middle, 2 m below.
    at(down(spot(0)), [[0, 0], ...ring(0.6), ...ring(0.85)]).then((g) => close(g, [lit(0), ...ring(0.6).map(() => lit(0.6)), ...ring(0.85).map(() => none)], 'spot', 0.01)),
    at(down(spot(1)), [[0.6, 0]]).then(([g]) => assert.ok(g![0]! > 0 && g![0]! < 0.7 * lit(0.6)[0]!, `a soft edge: ${g}`)),
    at(down(material({ kind: 'glow', color: [3, 2, 1] })), [[0, 0]]).then((g) => close(g, [[3, 2, 1]], 'glow', 1e-4)),
    // A polished metal shows the ceiling, times its own colour. Without a bounce there is nothing to see in it.
    at(down(ceiling), [[0.3, 0.3]], 1).then((g) => close(g, [[1.5, 0.8, 0.3]], 'metal', 0.01)),
    at(down({ ...ceiling, objects: [plate(), { ...plate(9), id: 'ceiling' }], ambient: [1, 1, 1] }), [[0.3, 0.3]], 0).then((g) => close(g, [none], 'metal without a bounce')),
    at(down({}, { far: 3.5 }), [[0, 0]]).then((g) => close(g, [base.background], 'beyond far', 1e-4)),
    at(down({ ambient: [1, 1, 1] }, { near: 4.5 }), [[0, 0]]).then((g) => close(g, [base.background], 'before near', 1e-4)),
    // Far from the origin a target 10 µm away still says where to look.
    at(down({ ambient: [1, 1, 1], objects: [{ ...plate(), positions: plate().positions.map(([x, y, z]): Triple => [x + 1000, y, z + 1000]) }] }, { position: [1000, 4, 1000], target: [1000, 3.99999, 1000] }), [[0, 0]]).then((g) => close(g, [color], 'near target', 1e-4)),
  ]);
});

test('surfaces in the same place are refused where the camera sees them', { skip, timeout: 60_000 }, async () => {
  const s = scene(), sheet = { ...s.objects[4]!, material: 'paint' }, other = (o: Partial<typeof sheet>): OfflineScene => ({ ...s, objects: [...s.objects, { ...sheet, id: 'sheet', ...o }] });
  const quick = { settings: { ...SETTINGS, samples: 1, threads: 1 } };
  // The scene itself has a plinth and a case that stand on the floor. That is not refused, and the other tests draw it.
  await Promise.all([
    { triangles: sheet.triangles.map(([a, b, c]): Triple => [c, b, a]) }, // The other side of the same sheet.
    { triangles: [[0, 3, 1], [1, 3, 2]] as Triple[] }, // Cut along the other diagonal.
    { positions: sheet.positions.map(([x, y, z]): Triple => [x + 0.5, y + 0.3, z]) }, // Half over it.
  ].map((o) => assert.rejects(renderOffline(request(python, other(o), quick)), /SURFACES_COINCIDE: (poster and sheet|sheet and poster)/)));
  const beside = sheet.positions.map(([x, y, z]): Triple => [x + 1, y, z]), before = sheet.positions.map(([x, y, z]): Triple => [x, y, z + 1e-4]);
  // Also behind something see-through.
  const covered = other({}); covered.materials = [...covered.materials, { ...covered.materials[0]!, id: 'glass', texture: null, opacity: 0.1 }];
  covered.objects = [...covered.objects, { id: 'pane', material: 'glass', positions: sheet.positions.map(([x, y, z]): Triple => [x, y, z + 0.5]), triangles: sheet.triangles, uvs: null }];
  await assert.rejects(renderOffline(request(python, covered, quick)), /SURFACES_COINCIDE/);
  await Promise.all([beside, before].map((positions) => renderOffline(request(python, other({ positions }), quick))));
});

test('a strip narrower than the grid of looked-at pixels is found, and what was not looked at is said', { skip, timeout: 100_000 }, async () => {
  // The camera looks straight at the wall, 8 m away, so the strip stands upright in the picture. The grid takes every fifth column, and 762 and 767 are two of them.
  const base = scene(), s = { ...base, camera: { ...base.camera, position: [0, 1.6, 6] as Triple, target: [0, 1.6, 0] as Triple } }, column = (x: number): number => ((x + 0.5) / 640 - 1) * 8 * Math.tan(Math.PI / 9) * (16 / 9);
  const big = { settings: { ...SETTINGS, width: 1280, height: 720, samples: 1 } }, W = (width: number, x: number, z = -2): OfflineScene => ({ ...s, objects: [...s.objects, { id: 'strip', material: 'paint', positions: [[x, 1, z], [x + width, 1, z], [x + width, 2.8, z], [x, 2.8, z]], triangles: [[0, 1, 2], [0, 2, 3]], uvs: null }] });
  await assert.rejects(renderOffline(request(python, W(0.02, column(763.2)), big)), /SURFACES_COINCIDE: (wall and strip|strip and wall) .* 76[45],/);
  // The same strip a millimetre before the wall, one behind a screen, and one far narrower than a pixel.
  const strip = W(0.02, column(763.2)), screen = { id: 'screen', material: 'red', ...box([1, 0, -1.5], [1.6, 3, 0.1]) };
  const [before, hidden, hair] = await Promise.all([W(0.02, column(763.2), -1.999), { ...strip, objects: [...strip.objects, screen] }, W(1e-4, column(764.4))].map((x) => renderOffline(request(python, x, big))));
  assert.deepEqual([before!, hidden!].map((x) => [x.receipt.coincidence.complete, x.receipt.coincidence.narrow]), [[true, 0], [true, 0]]);
  assert.ok(hidden!.receipt.coincidence.places > before!.receipt.coincidence.places, 'it was found and is hidden');
  assert.ok(hair!.receipt.coincidence.complete && hair!.receipt.coincidence.narrow > 0, JSON.stringify(hair!.receipt.coincidence));
});

test('a scene with more to compare than the limit is drawn and called incomplete', { skip, timeout: 100_000 }, async () => {
  // Many equal triangles around one point are all neighbours of each other. They are behind the wall, so nothing is seen.
  const s = scene(), n = 3_300, positions = Array.from({ length: n }, (_, i): Triple[] => { const a = (2 * Math.PI * i) / n; return [[0, 1, -6], [Math.cos(a), 1 + Math.sin(a), -6 + i / n], [Math.cos(a + 1), 1 + Math.sin(a + 1), -7 + i / n]]; }).flat();
  const still = await renderOffline(request(python, { ...s, objects: [...s.objects, { id: 'knot', material: 'red', positions, triangles: Array.from({ length: n }, (_, i): Triple => [3 * i, 3 * i + 1, 3 * i + 2]), uvs: null }] }, { settings: { ...SETTINGS, samples: 1 } }));
  assert.equal(still.receipt.coincidence.complete, false);
});

test('the renderer ends when its caller dies', { skip: skip || (process.platform !== 'linux' && 'needs Linux'), timeout: 30_000 }, async () => {
  const long = { width: 1920, height: 1080, samples: 4096 }, code = `const { renderOffline } = await import(${JSON.stringify(new URL('../../../src/production/render/index.ts', import.meta.url).href)}); const { request, SETTINGS } = await import(${JSON.stringify(new URL('./offline-scene.ts', import.meta.url).href)}); await renderOffline(request(${JSON.stringify(python)}, undefined, { settings: { ...SETTINGS, ...${JSON.stringify(long)} } }));`;
  const TMPDIR = mkdtempSync(join(tmpdir(), 'orphan-')), running = (): string => spawnSync('pgrep', ['-f', TMPDIR], { encoding: 'utf8' }).stdout.trim();
  const caller = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TMPDIR }, stdio: 'ignore' }), until = async (ok: () => boolean): Promise<void> => { while (!ok()) { assert.equal(caller.exitCode, null, 'the caller ended by itself'); await new Promise((r) => setTimeout(r, 50)); } };
  // Long enough for the script to have asked for its end. The case of a caller that is dead by then is the last line.
  try { await until(() => running() !== ''); await new Promise((r) => setTimeout(r, 700)); caller.kill('SIGKILL'); await until(() => running() === ''); await new Promise((r) => setTimeout(r, 1_000)); assert.equal(running(), ''); } finally { caller.kill('SIGKILL'); rmSync(TMPDIR, { recursive: true, force: true }); }
  const script = fileURLToPath(new URL('../../../gpu/render/blender.py', import.meta.url));
  assert.equal(spawnSync(python, ['-I', script, '/nowhere', '20', '1']).status, 4);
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
  const shown = Buffer.from(readRgb(right.png)!.pixels);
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
