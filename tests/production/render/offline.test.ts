/** What is refused before, during and after drawing. A shell script stands in for the renderer, so none is needed. */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { renderOffline, sceneProblems, settingProblems, type OfflineRequest, type OfflineScene } from '../../../src/production/render/index.ts';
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
  for (const [code, over] of [['resolution', { width: 0 }], ['resolution', { width: 9000, height: 9000 }], ['samples', { samples: 0 }], ['seed', { seed: 1.5 }], ['bounces', { bounces: 99 }], ['threads', { threads: 0 }], ['backend', { backend: 'tpu' }]] as const) {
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
