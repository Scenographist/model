/** A render manifest: everything that has to be known before two images may be compared. */
import { closed, HEX64, ID, isRecord, isText, isUint, matches, oneOf, problem, type Problem } from '../../evaluation/contracts/check.ts';
import { EVIDENCE_CLASSES, type EvidenceClass } from '../../evaluation/contracts/outcome.ts';
import { classifyDevice, DEVICE_CLASSES, type DeviceClass, type DeviceReport } from './device.ts';

export const RENDER_SCHEMA = 'sceno.model.render-manifest/v1';
/** The interactive viewport and the offline still are different workloads. They are never compared with each other. */
export const WORKLOADS = ['viewport-webgl', 'offline-still'] as const;
export type Workload = (typeof WORKLOADS)[number];
export type Triple = [number, number, number];

export interface ColorPipeline {
  working: string;
  /** Applied once, after accumulation. */
  transfer: string;
  display: string;
  view: string;
  /** Digest of the colour configuration. */
  configDigest: string;
}
export interface RenderManifest {
  schema: typeof RENDER_SCHEMA;
  id: string;
  workload: Workload;
  evidenceClass: EvidenceClass;
  scene: { revision: number; digest: string };
  frame: number;
  /** Textures, meshes and other files, by content. */
  assets: { id: string; digest: string }[];
  camera: { id: string; revision: number; position: Triple; target: Triple; verticalFovDeg: number; near: number; far: number | null };
  lights: { id: string; kind: string; position: Triple; color: Triple; intensity: number; unit: string }[];
  /** `sourceSha` is the commit the renderer was built from. Blender reports only its first 12 digits. */
  renderer: { name: string; version: string; sourceSha: string };
  runtime: { name: string; version: string; os: string };
  device: DeviceReport & { claimed: DeviceClass };
  /** What was asked for. A fallback counts only when it was allowed beforehand. */
  request: { backend: 'cpu' | 'gpu'; fallbackAllowed: boolean };
  seed: number;
  samples: number;
  width: number;
  height: number;
  color: ColorPipeline;
  exposure: number;
  toneMap: string;
  /** Digest of the environment map, or of the even light of an offline scene, or `none`. */
  environment: string;
  backgroundLinear: Triple;
  /** Digest of the linear pixels and object mask (see image.ts), and of the display file when there is one. */
  output: { linearDigest: string; fileSha256: string | null };
}

const KEYS = ['schema', 'id', 'workload', 'evidenceClass', 'scene', 'frame', 'assets', 'camera', 'lights', 'renderer', 'runtime', 'device', 'request', 'seed', 'samples', 'width', 'height', 'color', 'exposure', 'toneMap', 'environment', 'backgroundLinear', 'output'];
const UNKNOWN = /^(unknown|unavailable|n\/?a|none|latest|\?|-)?$/i;
const known = (v: unknown): v is string => isText(v, 256) && !UNKNOWN.test(v.trim());
const finite = (v: unknown, min = -Infinity): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min;
const triple = (v: unknown, min = -Infinity): boolean => Array.isArray(v) && v.length === 3 && v.every((x) => finite(x, min));
/** Pixels in one image. Checked before anything is allocated. */
export const MAX_PIXELS = 4096 * 2304;

/** An unknown name or version is a problem, not a value: two unknowns are not a match. */
export function validateManifest(v: unknown, at = 'manifest'): Problem[] {
  const e = closed(v, KEYS, at);
  if (e.length || !isRecord(v)) return e;
  const sub: [string, string[]][] = [
    ['scene', ['revision', 'digest']], ['camera', ['id', 'revision', 'position', 'target', 'verticalFovDeg', 'near', 'far']], ['renderer', ['name', 'version', 'sourceSha']],
    ['runtime', ['name', 'version', 'os']], ['device', ['executed', 'vendor', 'adapter', 'driver', 'claimed']], ['request', ['backend', 'fallbackAllowed']],
    ['color', ['working', 'transfer', 'display', 'view', 'configDigest']], ['output', ['linearDigest', 'fileSha256']],
  ];
  for (const [k, keys] of sub) e.push(...closed(v[k], keys, `${at}.${k}`));
  if (!Array.isArray(v.assets) || !Array.isArray(v.lights)) e.push(problem('not-a-list', at, 'assets and lights'));
  else {
    v.assets.forEach((a, i) => e.push(...closed(a, ['id', 'digest'], `${at}.assets[${i}]`)));
    v.lights.forEach((l, i) => e.push(...closed(l, ['id', 'kind', 'position', 'color', 'intensity', 'unit'], `${at}.lights[${i}]`)));
  }
  if (e.length) return e;
  const m = v as unknown as RenderManifest;
  const need = (ok: boolean, code: string, where: string, detail = ''): void => { if (!ok) e.push(problem(code, `${at}.${where}`, detail)); };
  need(m.schema === RENDER_SCHEMA, 'schema', 'schema');
  need(matches(m.id, ID), 'id', 'id');
  need(oneOf(m.workload, WORKLOADS), 'workload', 'workload');
  need(oneOf(m.evidenceClass, EVIDENCE_CLASSES), 'evidence-class', 'evidenceClass');
  need(isUint(m.scene.revision) && matches(m.scene.digest, HEX64), 'scene', 'scene');
  need(isUint(m.frame), 'frame', 'frame');
  need(m.assets.every((a) => isText(a.id, 256) && matches(a.digest, HEX64)) && new Set(m.assets.map((a) => a.id)).size === m.assets.length, 'assets', 'assets');
  const c = m.camera;
  need(isText(c.id, 256) && isUint(c.revision) && triple(c.position) && triple(c.target) && c.position.some((x, i) => x !== c.target[i]) && finite(c.verticalFovDeg) && c.verticalFovDeg > 0 && c.verticalFovDeg < 180 && finite(c.near) && c.near > 0 && (c.far === null || (finite(c.far) && c.far > c.near)), 'camera', 'camera');
  need(m.lights.every((l) => isText(l.id, 256) && known(l.kind) && known(l.unit) && triple(l.position) && triple(l.color, 0) && finite(l.intensity, 0)) && new Set(m.lights.map((l) => l.id)).size === m.lights.length, 'lights', 'lights');
  for (const [where, value] of [['renderer.name', m.renderer.name], ['renderer.version', m.renderer.version], ['runtime.name', m.runtime.name], ['runtime.version', m.runtime.version], ['runtime.os', m.runtime.os], ['color.working', m.color.working], ['color.transfer', m.color.transfer], ['color.display', m.color.display], ['color.view', m.color.view]] as const) need(known(value), 'unknown-version', where, 'must be known before the image can be compared');
  need(isText(m.toneMap, 256) && !/^(unknown|default|\?)$/i.test(m.toneMap), 'unknown-version', 'toneMap', 'say `none` when no curve is applied');
  need(matches(m.renderer.sourceSha, /^[0-9a-f]{12,40}$/), 'renderer-build', 'renderer.sourceSha');
  need(matches(m.color.configDigest, HEX64), 'color', 'color.configDigest');
  need(isUint(m.seed, 0xffffffff), 'seed', 'seed');
  need(isUint(m.samples, 4096) && m.samples >= 1, 'samples', 'samples');
  need(isUint(m.width) && isUint(m.height) && m.width > 0 && m.height > 0 && m.width * m.height <= MAX_PIXELS, 'resolution', 'width');
  need(finite(m.exposure) && m.exposure > 0, 'exposure', 'exposure');
  need(m.environment === 'none' || matches(m.environment, HEX64), 'environment', 'environment');
  need(triple(m.backgroundLinear, 0), 'background', 'backgroundLinear');
  need(matches(m.output.linearDigest, HEX64) && (m.output.fileSha256 === null || matches(m.output.fileSha256, HEX64)), 'output', 'output');

  const { claimed, ...report } = m.device;
  const strings = [report.vendor, report.adapter, report.driver].every((x) => x === null || isText(x, 512));
  need(strings && oneOf(report.executed, ['cpu', 'gpu', 'mock', 'none'] as const) && oneOf(claimed, DEVICE_CLASSES), 'device', 'device');
  need(oneOf(m.request.backend, ['cpu', 'gpu'] as const) && typeof m.request.fallbackAllowed === 'boolean', 'request', 'request');
  if (e.length) return e;
  const { deviceClass, reason } = classifyDevice(report);
  need(deviceClass !== 'unavailable', 'nothing-executed', 'device', 'an image cannot exist');
  need(deviceClass !== 'unknown', 'unknown-device', 'device', reason);
  need(deviceClass === claimed, 'misreported-device', 'device.claimed', `claimed ${claimed}, the report reads as ${deviceClass}`);
  need(report.executed !== 'gpu' || known(report.driver), 'absent-driver', 'device.driver');
  need((deviceClass === 'synthetic') <= (m.evidenceClass === 'synthetic'), 'evidence-class', 'evidenceClass', 'a test double cannot produce measured evidence');
  if (report.executed !== 'mock' && report.executed !== m.request.backend) need(m.request.backend === 'gpu' && m.request.fallbackAllowed, 'unapproved-fallback', 'request', `${m.request.backend} was requested, ${report.executed} executed`);
  return e;
}

/** The most a run on this device can show. A GPU name alone never proves hardware. */
export function supportedClaim(m: RenderManifest): string {
  const c = classifyDevice(m.device).deviceClass, what = m.workload === 'viewport-webgl' ? 'interactive viewport' : 'offline still';
  if (m.evidenceClass === 'synthetic' || c === 'synthetic') return 'The comparison code works on synthetic pixels. It says nothing about a renderer or a device.';
  if (c === 'cpu') return `The ${what} on this CPU, for this scene and these settings.`;
  if (c === 'software-gpu') return `The ${what} through a software rasterizer, for this scene and these settings. It says nothing about GPU hardware.`;
  if (c === 'physical-gpu') return `The ${what} on a device that reports itself as a hardware GPU. The report is not attested.`;
  return 'Nothing.';
}
