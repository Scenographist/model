/**
 * Draws an offline still with Blender's Cycles in a process of its own, and
 * returns it with its manifest, ready for `compareRenders`. Cycles does the
 * drawing. This file freezes the input, watches the process and refuses
 * anything that is not a finished picture of exactly that input.
 */
import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Refusal } from '../../core/refusal.ts';
import { canonical, digest, EvaluationRefused, isRecord, problem, sha256 } from '../../evaluation/contracts/check.ts';
import type { Render } from './compare.ts';
import { readRgb } from './png.ts';
import { imageProblems, linearDigest, srgbEncode, type LinearImage } from './image.ts';
import { RENDER_SCHEMA, validateManifest, type RenderManifest } from './manifest.ts';
import { environment, sandboxed } from './sandbox.ts';
import { LIMITS, sceneDigest, settingProblems, type OfflineScene, type RenderSettings } from './scene.ts';

const SCRIPT = fileURLToPath(new URL('../../../gpu/render/blender.py', import.meta.url));
export const COLOR = { working: 'lin_rec709', transfer: 'srgb', display: 'sRGB', view: 'Standard' } as const;

export interface OfflineRequest {
  id: string;
  scene: OfflineScene;
  /** The revision and content the caller means. Another one is refused as stale. */
  expected: { revision: number; digest: string };
  settings: RenderSettings;
  /** PNG bytes by asset id. */
  assets: ReadonlyMap<string, Uint8Array>;
  /** A Python that can import `bpy`. */
  python: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /**
   * `sandbox` shows the renderer the system's programs, its Python and its own folder, and no network, and is refused where
   * that is not possible. `process` only starts it with an empty environment. There is no default, and the receipt says which it was.
   */
  isolation: 'sandbox' | 'process';
}
export interface OfflineReceipt {
  schema: 'sceno.model.offline-render/v3';
  manifest: string;
  scene: string;
  settings: RenderSettings;
  isolation: OfflineRequest['isolation'];
  /** Of the drawing script and the exact bytes it read. */
  script: string;
  input: string;
  linear: string;
  picture: string;
  renderer: { name: string; version: string; build: string };
  processor: string;
  seconds: { build: number; draw: number; mask: number; total: number };
  peakMemoryBytes: number;
  coincidence: Coincidence;
}
/** How far the renderer looked for surfaces in the same place. What it saw through the middle of a pixel is refused, so this is about the rest. */
export interface Coincidence {
  /** False when a limit was reached. Then such a place may be in the picture without having been noticed. */
  complete: boolean;
  /** Places in front of the camera where two surfaces coincide, hidden ones included. */
  places: number;
  pixels: number;
  /** Places that are in sight but lie between the middles of the pixels. They can darken a part of a pixel. */
  narrow: number;
}
export interface OfflineStill { render: Render; png: Uint8Array; receipt: OfflineReceipt }

const refuse = (code: string, detail: string): never => { throw new Refusal(code, detail); };

/** What the renderer left. It may have put a link, a pipe or something huge there, and this process has more rights than it had. */
function left(folder: string, name: string, most: number): Buffer {
  let file: number;
  try { file = openSync(join(folder, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return refuse('RENDER_FAILED', `${name} is missing or no plain file`); }
  try {
    const s = fstatSync(file);
    return s.isFile() && s.size <= most ? readFileSync(file) : refuse('RENDER_FAILED', `${name} is no plain file of at most ${most} bytes`);
  } finally { closeSync(file); }
}
function leftRecord(folder: string, name: string): Record<string, unknown> {
  let r: unknown;
  try { r = JSON.parse(left(folder, name, 2 ** 20).toString('utf8')); } catch (e) { if (e instanceof Refusal) throw e; }
  return isRecord(r) ? r : refuse('RENDER_FAILED', `${name} is no record`);
}

/** Width and height from the header, so that a small file cannot unpack into a huge picture. */
function pngSize(b: Uint8Array): [number, number] | null {
  const v = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  return v.length > 33 && v.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && v.toString('latin1', 12, 16) === 'IHDR' ? [v.readUInt32BE(16), v.readUInt32BE(20)] : null;
}
function checkedAssets(q: OfflineRequest): [string, Uint8Array][] {
  let pixels = 0;
  return q.scene.assets.map((a) => {
    const bytes = q.assets.get(a.id);
    if (!bytes) return refuse('ASSET_MISSING', a.id);
    if (bytes.length > LIMITS.assetBytes) return refuse('ASSET_TOO_LARGE', a.id);
    if (sha256(bytes) !== a.digest) return refuse('ASSET_CHANGED', `${a.id} is not the file the scene names`);
    const size = pngSize(bytes);
    if (!size || !size[0] || !size[1]) return refuse('ASSET_UNREADABLE', `${a.id} is not a PNG file`);
    if (size[0] * size[1] > LIMITS.assetPixels) return refuse('ASSET_TOO_LARGE', `${a.id} is ${size[0]}×${size[1]}`);
    pixels += size[0] * size[1];
    if (pixels > LIMITS.allAssetPixels) return refuse('ASSET_TOO_LARGE', 'all textures together');
    return [a.digest, bytes];
  });
}

/** Runs the script. Kills its whole process group when time is up or the caller stops it. */
function run(q: OfflineRequest, folder: string): Promise<void> {
  return new Promise((done, fail) => {
    const seconds = Math.ceil(q.timeoutMs / 1e3) + 5, args = (caller: number): string[] => ['-I', join(folder, 'blender.py'), folder, String(seconds), String(caller)];
    // Inside the sandbox its first process, number 1, takes the caller's place, and ends with the caller. No file is larger than four 32-bit values for each pixel, and 16 MiB.
    const bounds = { folder, memoryBytes: q.settings.memoryBytes, fileBytes: q.settings.width * q.settings.height * 16 + 2 ** 24, seconds: seconds * q.settings.threads };
    const [program, all] = q.isolation === 'sandbox' ? sandboxed(q.python, args(1), bounds) : [q.python, args(process.pid)];
    const child = spawn(program, all, { cwd: folder, detached: true, stdio: ['ignore', 'ignore', 'pipe'], env: environment(folder) });
    let why: Refusal | null = null, tail = '';
    const kill = (r: Refusal): void => { why ??= r; if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* It has already ended. */ } };
    const timer = setTimeout(() => kill(new Refusal('TIMED_OUT', `no picture after ${q.timeoutMs} ms`)), q.timeoutMs);
    const stop = (): void => kill(new Refusal('CANCELLED', q.id));
    q.signal?.addEventListener('abort', stop, { once: true });
    if (q.signal?.aborted) stop();
    child.stderr.on('data', (b: Buffer) => { tail = (tail + b.toString('utf8')).slice(-2_000); });
    const end = (r: Refusal | null): void => { clearTimeout(timer); q.signal?.removeEventListener('abort', stop); if (r) fail(r); else done(); };
    child.on('error', (e) => end(why ?? new Refusal('RENDERER_MISSING', e.message)));
    child.on('close', (code, signal) => {
      if (why || code === 0) return end(why);
      // The sandbox reports a program that a signal ended as 128 and its number.
      const ended = signal ?? (q.isolation === 'sandbox' && code! > 128 ? `signal ${code! - 128}` : null);
      if (code === 3) try {
        const r = leftRecord(folder, 'refused.json');
        return end(new Refusal(String(r.code), String(r.detail)));
      } catch { /* Reported below. */ }
      end(new Refusal(ended ? 'RENDERER_LOST' : 'RENDER_FAILED', `${ended ?? `exit ${code}`}: ${tail.trim().split('\n').at(-1) ?? ''}`));
    });
  });
}

/** Whether the file shows the linear picture: every value within one step of its place on the sRGB curve. */
function shows(png: Uint8Array, { width, height, linear }: LinearImage): boolean {
  const file = readRgb(png);
  return file !== null && file.width === width && file.height === height
    && file.pixels.every((v, i) => Math.abs(v - 255 * srgbEncode(Math.min(1, Math.max(0, linear[i]!)))) <= 1.001);
}

export async function renderOffline(asked: OfflineRequest): Promise<OfflineStill> {
  // The caller may change its objects while the picture is drawn. What is described afterwards has to be what was drawn.
  const q: OfflineRequest = { ...asked, scene: structuredClone(asked.scene), expected: { ...asked.expected }, settings: structuredClone(asked.settings) };
  const scene = sceneDigest(q.scene), wrong = settingProblems(q.settings);
  if (wrong.length) throw new EvaluationRefused(wrong);
  if (!Number.isSafeInteger(q.timeoutMs) || q.timeoutMs < 1 || q.timeoutMs > 86_400_000) throw new EvaluationRefused([problem('timeout', 'timeoutMs')]);
  if (q.isolation !== 'sandbox' && q.isolation !== 'process') throw new EvaluationRefused([problem('isolation', 'isolation', 'sandbox or process')]);
  if (q.expected.revision !== q.scene.revision || q.expected.digest !== scene) refuse('STALE_SCENE', `revision ${q.expected.revision} was asked for, this is another state of the scene`);
  const code = readFileSync(SCRIPT), files = checkedAssets(q), started = performance.now(), folder = mkdtempSync(join(tmpdir(), 'sceno-still-'));
  try {
    const input = canonical({ ...q.scene, render: q.settings });
    writeFileSync(join(folder, 'blender.py'), code);
    writeFileSync(join(folder, 'scene.json'), input);
    for (const [name, bytes] of files) writeFileSync(join(folder, `${name}.png`), bytes);
    await run(q, folder);
    return collect(q, folder, scene, sha256(code), sha256(input), (performance.now() - started) / 1e3);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function collect(q: OfflineRequest, folder: string, scene: string, script: string, input: string, total: number): OfflineStill {
  const { width, height, samples, seed } = q.settings, s = q.scene;
  const read = (name: string): Buffer => left(folder, name, width * height * 16 + 2 ** 24), found = leftRecord(folder, 'report.json');
  const report = found as unknown as { sceneSha256: string; renderer: OfflineReceipt['renderer']; runtime: RenderManifest['runtime']; processor: string; seconds: { build: number; draw: number; mask: number }; peakMemoryBytes: number; coincidence: Coincidence };
  if (report.sceneSha256 !== input) refuse('INPUT_CHANGED', 'the renderer read something else than it was given');
  const colours = read('linear.f32'), mask = read('mask.i32'), png = new Uint8Array(read('still.png')), n = width * height;
  if (colours.length !== n * 12 || mask.length !== n * 4) refuse('RENDER_FAILED', 'the picture has another size');
  if (![report.renderer, report.runtime, report.seconds].every(isRecord)) refuse('RENDER_FAILED', 'report.json leaves something out');
  const image: LinearImage = { width, height, linear: Float32Array.from({ length: n * 3 }, (_, i) => colours.readFloatLE(i * 4)), ids: Int32Array.from({ length: n }, (_, i) => mask.readInt32LE(i * 4)), objects: s.objects.map((o) => o.id) };
  const { complete, places, pixels, narrow } = isRecord(report.coincidence) ? report.coincidence : refuse('RENDER_FAILED', 'report.json does not say how far it looked for coinciding surfaces');
  if (typeof complete !== 'boolean' || ![places, pixels, narrow].every((v) => Number.isSafeInteger(v) && v >= 0)) refuse('RENDER_FAILED', 'report.json does not say how far it looked for coinciding surfaces');
  const linear = linearDigest(image);
  const manifest: RenderManifest = {
    schema: RENDER_SCHEMA, id: q.id, workload: 'offline-still', evidenceClass: 'measured', scene: { revision: s.revision, digest: scene }, frame: 0,
    assets: s.assets.map(({ id, digest: d }) => ({ id, digest: d })), camera: s.camera,
    lights: s.lights.map((l) => ({ id: l.id, kind: l.kind, position: l.position, color: l.color, intensity: l.intensity, unit: l.kind === 'sun' ? 'lx' : 'cd' })),
    renderer: { name: report.renderer.name, version: report.renderer.version, sourceSha: report.renderer.build }, runtime: report.runtime,
    device: { executed: 'cpu', vendor: null, adapter: report.processor, driver: null, claimed: 'cpu' }, request: { backend: q.settings.backend, fallbackAllowed: false },
    // Bounces belong to how the picture is made, so they are part of the colour configuration that has to be equal.
    seed, samples, width, height, color: { ...COLOR, configDigest: digest({ ...COLOR, bounces: q.settings.bounces }) }, exposure: q.settings.exposure, toneMap: 'none', environment: s.ambient.some((v) => v > 0) ? digest({ ambient: s.ambient }) : 'none', backgroundLinear: s.background,
    output: { linearDigest: linear, fileSha256: sha256(png) },
  };
  const wrong = [...validateManifest(manifest), ...imageProblems(image, 'image')];
  if (wrong.length) throw new EvaluationRefused(wrong);
  if (!shows(png, image)) refuse('RENDER_FAILED', 'the PNG file does not show the picture that was drawn');
  return {
    render: { manifest, image }, png,
    receipt: {
      schema: 'sceno.model.offline-render/v3', manifest: digest(manifest), scene, settings: q.settings, isolation: q.isolation, script, input, linear, picture: sha256(png),
      renderer: report.renderer, processor: report.processor, seconds: { ...report.seconds, total }, peakMemoryBytes: report.peakMemoryBytes, coincidence: { complete, places, pixels, narrow },
    },
  };
}
