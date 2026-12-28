/**
 * The scene an offline still is drawn from. It is data only: no file paths, no
 * scripts, no native project files. It may come from anywhere, so everything is
 * checked and every size has a limit before the renderer is started.
 */
import { closed, digest, EvaluationRefused, HEX64, ID, isRecord, isUint, matches, oneOf, problem, type Problem } from '../../evaluation/contracts/check.ts';
import { MAX_PIXELS, type Triple } from './manifest.ts';

export const SCENE_SCHEMA = 'sceno.model.offline-scene/v2';
/** Metres, Y up, right-handed. Colours are linear Rec. 709. */
export interface OfflineScene {
  schema: typeof SCENE_SCHEMA;
  id: string;
  revision: number;
  /** `far: null` sees everything in front. */
  camera: { id: string; revision: number; position: Triple; target: Triple; verticalFovDeg: number; near: number; far: number | null };
  /** World positions. `uvs` has one pair per position, v running down, or is null. */
  objects: { id: string; material: string; positions: Triple[]; triangles: Triple[]; uvs: [number, number][] | null }[];
  /** `matte` is Lambert, `standard` is Blender's Principled shader, `glow` shows its colour as it is and lights the scene.
   * `opacity` below 1 lets that share of what is behind through, without bending it. */
  materials: { id: string; kind: 'matte' | 'standard' | 'glow'; color: Triple; roughness: number; metallic: number; texture: string | null; opacity: number }[];
  /** `point` and `spot` in candela, `sun` in lux on a surface facing it. A sun shines from `position` towards `target`. */
  lights: { id: string; kind: 'point' | 'spot' | 'sun'; position: Triple; target: Triple | null; color: Triple; intensity: number; coneDeg: number | null; softness: number | null }[];
  /** PNG files by content. */
  assets: { id: string; digest: string; colorSpace: 'srgb' | 'linear' }[];
  /** What the camera sees behind everything, and the even light that reaches every surface from outside. */
  background: Triple;
  ambient: Triple;
}
export interface RenderSettings {
  backend: 'cpu' | 'gpu';
  width: number;
  height: number;
  samples: number;
  seed: number;
  /** Times light may bounce between surfaces. 0 is direct light only. */
  bounces: number;
  threads: number;
  /** What every value of the picture is multiplied by. 1 leaves it as it is. There is no tone curve. */
  exposure: number;
  /** Memory the renderer may use for its data. More ends the drawing. Only the sandbox enforces it. */
  memoryBytes: number;
}
export const LIMITS = { objects: 5_000, corners: 3_000_000, materials: 1_000, lights: 256, assets: 256, assetBytes: 64 * 1024 * 1024, assetPixels: 8192 * 8192, allAssetPixels: 4 * 8192 * 8192, samples: 4096, bounces: 16, threads: 64, metres: 1e5, light: 1e8 } as const;

const finite = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const three = (v: unknown, lo: number, hi: number): v is Triple => Array.isArray(v) && v.length === 3 && v.every((x) => finite(x, lo, hi));
const point = (v: unknown): v is Triple => three(v, -LIMITS.metres, LIMITS.metres);
const apart = (a: Triple, b: Triple): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 1e-6;

const SHAPES = {
  objects: ['id', 'material', 'positions', 'triangles', 'uvs'], materials: ['id', 'kind', 'color', 'roughness', 'metallic', 'texture', 'opacity'],
  lights: ['id', 'kind', 'position', 'target', 'color', 'intensity', 'coneDeg', 'softness'], assets: ['id', 'digest', 'colorSpace'],
} as const;

export function sceneProblems(v: unknown): Problem[] {
  const e = closed(v, ['schema', 'id', 'revision', 'camera', ...Object.keys(SHAPES), 'background', 'ambient'], 'scene');
  if (e.length || !isRecord(v)) return e;
  e.push(...closed(v.camera, ['id', 'revision', 'position', 'target', 'verticalFovDeg', 'near', 'far'], 'scene.camera'));
  for (const [k, keys] of Object.entries(SHAPES)) {
    const list = v[k], most = LIMITS[k as keyof typeof SHAPES];
    if (!Array.isArray(list)) e.push(problem('not-a-list', `scene.${k}`));
    else if (list.length > most) e.push(problem('too-many', `scene.${k}`, `at most ${most}`));
    else {
      list.forEach((x, i) => e.push(...closed(x, keys, `scene.${k}[${i}]`)));
      if (new Set(list.map((x) => isRecord(x) && x.id)).size !== list.length) e.push(problem('duplicate-id', `scene.${k}`));
    }
  }
  if (e.length) return e;
  const s = v as unknown as OfflineScene;
  const need = (ok: boolean, code: string, at: string, detail = ''): void => { if (!ok) e.push(problem(code, `scene.${at}`, detail)); };
  need(s.schema === SCENE_SCHEMA, 'schema', 'schema');
  need(matches(s.id, ID) && isUint(s.revision), 'id', 'id');
  const c = s.camera;
  need(matches(c.id, ID) && isUint(c.revision) && point(c.position) && point(c.target) && apart(c.position, c.target) && finite(c.verticalFovDeg, 1, 170) && finite(c.near, 1e-4, 1e4) && (c.far === null || (finite(c.far, 1e-3, 1e7) && c.far > c.near)), 'camera', 'camera');
  need(three(s.background, 0, LIMITS.light) && three(s.ambient, 0, LIMITS.light), 'light', 'background');
  const materials = new Set(s.materials.map((m) => m.id)), assets = new Set(s.assets.map((a) => a.id));
  s.assets.forEach((a, i) => {
    need(matches(a.id, ID) && matches(a.digest, HEX64), 'asset', `assets[${i}]`);
    need(oneOf(a.colorSpace, ['srgb', 'linear'] as const), 'color-space', `assets[${i}]`, 'srgb or linear');
  });
  s.materials.forEach((m, i) => {
    need(matches(m.id, ID) && oneOf(m.kind, ['matte', 'standard', 'glow'] as const) && three(m.color, 0, m.kind === 'glow' ? LIMITS.light : 1) && finite(m.roughness, 0, 1) && finite(m.metallic, 0, 1) && finite(m.opacity, 0, 1), 'material', `materials[${i}]`);
    need(m.texture === null || assets.has(m.texture), 'missing-asset', `materials[${i}]`, String(m.texture).slice(0, 128));
  });
  s.lights.forEach((l, i) => {
    const aims = l.kind === 'point' ? l.target === null : point(l.target) && point(l.position) && apart(l.position, l.target);
    const cone = l.kind === 'spot' ? finite(l.coneDeg, 1, 180) && finite(l.softness, 0, 1) : l.coneDeg === null && l.softness === null;
    need(matches(l.id, ID) && oneOf(l.kind, ['point', 'spot', 'sun'] as const) && point(l.position) && aims && cone && three(l.color, 0, 1) && finite(l.intensity, 0, LIMITS.light), 'light', `lights[${i}]`);
  });
  need(s.objects.length > 0, 'empty-scene', 'objects', 'a picture of nothing shows nothing');
  const textured = new Set(s.materials.filter((m) => m.texture !== null).map((m) => m.id));
  let corners = 0;
  s.objects.forEach((o, i) => {
    need(matches(o.id, ID), 'id', `objects[${i}]`);
    need(materials.has(o.material), 'missing-material', `objects[${i}]`, String(o.material).slice(0, 128));
    if (!Array.isArray(o.positions) || !Array.isArray(o.triangles) || !(o.uvs === null || Array.isArray(o.uvs))) return need(false, 'geometry', `objects[${i}]`);
    corners += o.positions.length + 3 * o.triangles.length;
    if (corners > LIMITS.corners) return;
    need(o.uvs !== null || !textured.has(o.material), 'uvs', `objects[${i}]`, 'a texture needs them');
    const n = o.positions.length;
    need(o.positions.every(point) && o.triangles.length > 0 && o.triangles.every((t) => three(t, 0, n - 1) && t.every(Number.isInteger) && new Set(t).size === 3), 'geometry', `objects[${i}]`);
    need(o.uvs === null || (o.uvs.length === n && o.uvs.every((u) => Array.isArray(u) && u.length === 2 && u.every((x) => finite(x, -1e4, 1e4)))), 'uvs', `objects[${i}]`);
  });
  need(corners <= LIMITS.corners, 'too-many', 'objects', `at most ${LIMITS.corners} corners`);
  return e;
}
export function settingProblems(r: RenderSettings): Problem[] {
  const e = closed(r, ['backend', 'width', 'height', 'samples', 'seed', 'bounces', 'threads', 'exposure', 'memoryBytes'], 'render');
  if (e.length) return e;
  if (!oneOf(r.backend, ['cpu', 'gpu'] as const)) e.push(problem('backend', 'render.backend'));
  if (!isUint(r.width, 16_384) || !isUint(r.height, 16_384) || r.width < 4 || r.height < 4 || r.width * r.height > MAX_PIXELS) e.push(problem('resolution', 'render.width', 'at least 4 pixels each way'));
  if (!isUint(r.samples, LIMITS.samples) || r.samples < 1) e.push(problem('samples', 'render.samples'));
  if (!isUint(r.seed, 0x7fffffff)) e.push(problem('seed', 'render.seed', 'a whole number of 31 bits'));
  if (!isUint(r.bounces, LIMITS.bounces)) e.push(problem('bounces', 'render.bounces'));
  if (!isUint(r.threads, LIMITS.threads) || r.threads < 1) e.push(problem('threads', 'render.threads'));
  if (!finite(r.exposure, 0.01, 10)) e.push(problem('exposure', 'render.exposure', 'from 0.01 to 10'));
  if (!isUint(r.memoryBytes, 2 ** 40) || r.memoryBytes < 2 ** 28) e.push(problem('memory', 'render.memoryBytes', 'at least 256 MiB'));
  return e;
}
/** Names a scene by its content. Refuses a scene that breaks a rule. */
export function sceneDigest(s: OfflineScene): string {
  const e = sceneProblems(s);
  if (e.length) throw new EvaluationRefused(e);
  return digest(s);
}
