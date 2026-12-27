/** What is refused before, during and after drawing. A shell script stands in for the renderer, so none is needed. */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { readRgb, renderOffline, sceneProblems, srgbEncode, settingProblems, type OfflineRequest, type OfflineScene } from '../../../src/production/render/index.ts';
import { png, POSTER, request, scene, SETTINGS } from './offline-scene.ts';

/** `$F` is the working folder that the script is given. */
function standIn(t: TestContext, body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'stand-in-')), file = join(dir, 'python');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(file, `#!/bin/sh\nF="$3"\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}
const refused = (q: OfflineRequest, code: RegExp): Promise<void> => assert.rejects(renderOffline(q), code);
// A folder for this file alone: other drawings may run at the same time.
const own = process.env.TMPDIR = mkdtempSync(join(tmpdir(), 'offline-test-'));
process.on('exit', () => rmSync(own, { recursive: true, force: true }));
const leftovers = (): string[] => readdirSync(tmpdir()).filter((x) => x.startsWith('sceno-still-'));

test('a scene from anywhere is checked before anything starts', () => {
  assert.deepEqual(sceneProblems(scene()), []);
  const broken: [string, (s: OfflineScene) => unknown][] = [
    ['unknown-field', (s) => ({ ...s, script: 'import os' })], ['missing-field', ({ ambient: _, ...s }) => s], ['not-object', () => null], ['not-a-list', (s) => ({ ...s, lights: {} })],
    ['not-object', (s) => ({ ...s, objects: [null] })],
    ['color-space', (s) => { (s.assets[0] as { colorSpace: string }).colorSpace = 'aces'; return s; }], ['asset', (s) => { s.assets[0]!.digest = '../../etc/passwd'; return s; }],
    ['missing-asset', (s) => { s.assets = []; return s; }], ['missing-material', (s) => { s.materials.pop(); return s; }], ['duplicate-id', (s) => { s.objects.push(s.objects[0]!); return s; }],
    ['id', (s) => { s.objects[0]!.id = 'a/../b'; return s; }], ['geometry', (s) => { s.objects[0]!.triangles[0] = [0, 1, 99]; return s; }], ['geometry', (s) => { s.objects[0]!.positions[0] = [NaN, 0, 0]; return s; }],
    ['uvs', (s) => { s.objects[4]!.uvs!.pop(); return s; }], ['camera', (s) => { s.camera.verticalFovDeg = 180; return s; }], ['camera', (s) => { s.camera.target = s.camera.position; return s; }],
    ['light', (s) => { s.lights[0]!.intensity = -1; return s; }], ['light', (s) => { s.lights[1]!.target = null; return s; }], ['material', (s) => { s.materials[0]!.color = [1.2, 0, 0]; return s; }],
    ['empty-scene', (s) => { s.objects = []; return s; }], ['too-many', (s) => { s.lights = Array.from({ length: 300 }, () => s.lights[0]!); return s; }],
  ];
  for (const [code, change] of broken) { const found = sceneProblems(change(scene())); assert.ok(found.some((p) => p.code === code), `${code}: ${JSON.stringify(found)}`); }
  for (const [code, over] of [['resolution', { width: 0 }], ['resolution', { height: 3 }], ['resolution', { width: 9000, height: 9000 }], ['samples', { samples: 0 }], ['seed', { seed: 1.5 }], ['bounces', { bounces: 99 }], ['threads', { threads: 0 }], ['backend', { backend: 'tpu' }]] as const) {
    assert.deepEqual(settingProblems({ ...SETTINGS, ...over } as typeof SETTINGS).map((p) => p.code), [code]);
  }
});

test('a stale scene and a missing, changed or unreadable texture are refused before the renderer starts', async (t) => {
  const started = join(mkdtempSync(join(tmpdir(), 'stand-in-')), 'started'), python = standIn(t, `touch ${started}`);
  await refused(request(python, scene(), { expected: { ...request(python).expected, revision: 3 } }), /STALE_SCENE/);
  const moved = scene(); moved.objects[2]!.positions[0]![0] += 0.01;
  await refused(request(python, moved, { expected: request(python).expected }), /STALE_SCENE/);
  await refused(request(python, scene(), { assets: new Map() }), /ASSET_MISSING: poster-file/);
  await refused(request(python, scene(), { assets: new Map([['poster-file', png(4, 4, () => [0, 0, 0])]]) }), /ASSET_CHANGED/);
  const { sha256 } = await import('../../../src/evaluation/contracts/index.ts');
  const huge = Buffer.from(POSTER); huge.writeUInt32BE(100_000, 16); huge.writeUInt32BE(100_000, 20);
  for (const [bytes, code] of [[Buffer.from('GIF89a and more than thirty-three bytes of it'), /ASSET_UNREADABLE/], [huge, /ASSET_TOO_LARGE/]] as const) {
    const s = scene(); s.assets[0]!.digest = sha256(bytes);
    await refused(request(python, s, { assets: new Map([['poster-file', bytes]]) }), code);
  }
  assert.equal(existsSync(started), false);
});

test('a renderer that is missing, fails, dies or has no device gives no picture and leaves nothing behind', async (t) => {
  const before = leftovers();
  await refused(request('/nowhere/python'), /RENDERER_MISSING/);
  await refused(request(standIn(t, 'echo "Error: it broke" >&2; exit 1')), /RENDER_FAILED: exit 1: Error: it broke/);
  await refused(request(standIn(t, 'kill -9 $$')), /RENDERER_LOST: SIGKILL/);
  await refused(request(standIn(t, `echo '{"code":"DEVICE_UNAVAILABLE","detail":"no GPU"}' > "$F/refused.json"; exit 3`)), /DEVICE_UNAVAILABLE: no GPU/);
  await refused(request(standIn(t, 'exit 0')), /RENDER_FAILED: report.json is missing/);
  await refused(request(standIn(t, `echo '{"sceneSha256":"other"}' > "$F/report.json"`)), /INPUT_CHANGED/);
  const half = standIn(t, `printf '{"sceneSha256":"%s"}' "$(sha256sum "$F/scene.json" | cut -d' ' -f1)" > "$F/report.json"; touch "$F/still.png" "$F/mask.i32"; printf 1234 > "$F/linear.f32"`);
  await refused(request(half), /RENDER_FAILED: the picture has another size/);
  assert.deepEqual(leftovers(), before);
});

/** Writes everything that a finished drawing leaves: an even grey picture. `show` is the 8-bit value in the PNG. */
function finished(t: TestContext, grey: number, show: (x: number, y: number) => number, before = ''): string {
  const dir = mkdtempSync(join(tmpdir(), 'stand-in-')), { width, height } = SETTINGS;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'linear.f32'), Buffer.from(new Float32Array(width * height * 3).fill(grey).buffer));
  writeFileSync(join(dir, 'mask.i32'), Buffer.from(new Int32Array(width * height).buffer));
  writeFileSync(join(dir, 'still.png'), png(width, height, (x, y) => [show(x, y), show(x, y), show(x, y)]));
  const rest = JSON.stringify({ renderer: { name: 'stand-in', version: '1', build: 'a'.repeat(12) }, runtime: { name: 'sh', version: '1', os: 'Linux' }, processor: 'none', coincidence: { complete: true, places: 0, pixels: 0, narrow: 0 }, seconds: { build: 0, draw: 0, mask: 0 }, peakMemoryBytes: 1 }).slice(1);
  return standIn(t, `${before}\ncp ${dir}/* "$F/"; printf '{"sceneSha256":"%s",%s' "$(sha256sum "$F/scene.json" | cut -d' ' -f1)" '${rest}' > "$F/report.json"`);
}

test('the manifest and receipt describe what was drawn, whatever the caller changes meanwhile', async (t) => {
  const right = Math.round(255 * srgbEncode(0.25)), q = request(finished(t, 0.25, () => right, 'sleep 0.3'), scene(), { settings: { ...SETTINGS } }), calm = await renderOffline(request(q.python));
  const drawing = renderOffline(q);
  q.settings.seed = 99; q.settings.samples = 4_000; q.scene.revision = 77; q.scene.camera.position[0] += 1; q.expected.digest = 'other';
  const still = await drawing;
  assert.deepEqual(still.render.manifest, calm.render.manifest);
  assert.deepEqual([still.receipt.settings, still.receipt.scene, still.receipt.input], [calm.receipt.settings, calm.receipt.scene, calm.receipt.input]);
  assert.equal(still.render.manifest.seed, SETTINGS.seed);
});

test('a PNG file that is empty, cut or shows something else is no finished picture', async (t) => {
  const right = Math.round(255 * srgbEncode(0.25)), wrong = /RENDER_FAILED: the PNG file does not show/;
  await refused(request(finished(t, 0.25, () => right + 2)), wrong);
  await refused(request(finished(t, 0.25, (x, y) => (x === 100 && y === 50 ? 0 : right))), wrong);
  const good = png(5, 4, (x, y) => [x * 50, y * 60, 7]);
  assert.deepEqual([...readRgb(good)!.pixels.subarray(15 + 3, 15 + 6)], [50, 60, 7]);
  for (const bad of [Buffer.alloc(0), good.subarray(0, 60), good.subarray(0, good.length - 12), Buffer.from('GIF89a'.repeat(20))]) assert.equal(readRgb(bad), null);
});

test('a Python without Blender is a missing renderer', async () => {
  await refused(request('/usr/bin/python3'), /RENDERER_MISSING: this Python has no Blender module/);
});

test('time that runs out and a caller who stops it end every process of the renderer', async (t) => {
  const pid = join(mkdtempSync(join(tmpdir(), 'stand-in-')), 'pid'), slow = standIn(t, `sleep 60 & echo $! > ${pid}.new; mv ${pid}.new ${pid}; wait`);
  // A zombie has ended: only its parent has not looked yet.
  const alive = (): boolean => { try { return !/\) Z/.test(readFileSync(`/proc/${Number(readFileSync(pid, 'utf8'))}/stat`, 'utf8')); } catch { return false; } };
  const gone = async (): Promise<void> => { for (let i = 0; i < 100 && alive(); i++) await wait(20); assert.equal(alive(), false); };
  const { signal } = new AbortController();
  await refused(request(slow, scene(), { timeoutMs: 1_000, signal }), /TIMED_OUT: no picture after 1000 ms/);
  await gone();
  rmSync(pid);
  const stop = new AbortController(), drawing = refused(request(slow, scene(), { signal: stop.signal }), /CANCELLED/);
  while (!existsSync(pid)) await wait(20);
  assert.ok(alive());
  stop.abort();
  await drawing;
  await gone();
  await refused(request(slow, scene(), { signal: AbortSignal.abort() }), /CANCELLED/);
});

test('the renderer sees nothing of the caller\'s environment', async (t) => {
  process.env.SCENO_TEST_SECRET = 'do-not-pass';
  t.after(() => { delete process.env.SCENO_TEST_SECRET; });
  await refused(request(standIn(t, 'echo "secret=[$SCENO_TEST_SECRET]" >&2; exit 1')), /secret=\[\]/);
});
