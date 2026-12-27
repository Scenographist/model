/** A small synthetic exhibition for the offline still, and the sums to check it by. Nothing here comes from a renderer. */
import { crc32, deflateSync } from 'node:zlib';
import { sha256 } from '../../../src/evaluation/contracts/index.ts';
import { SCENE_SCHEMA, sceneDigest, type OfflineRequest, type OfflineScene, type RenderSettings, type Triple } from '../../../src/production/render/index.ts';

export function png(width: number, height: number, rgb: (x: number, y: number) => Triple): Uint8Array {
  const part = (type: string, data: Buffer): Buffer => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.from([0, ...Array.from({ length: width }, (_, x) => rgb(x, y)).flat()])));
  return new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', head), part('IDAT', deflateSync(rows)), part('IEND', Buffer.alloc(0))]));
}
/** Red, green, blue and grey quarters, so that a flipped or turned picture shows. */
export const POSTER = png(4, 4, (x, y) => (y < 2 ? (x < 2 ? [200, 30, 30] : [30, 160, 60]) : x < 2 ? [40, 60, 190] : [128, 128, 128]));

type Mesh = Pick<OfflineScene['objects'][number], 'positions' | 'triangles' | 'uvs'>;
export function box([x, y, z]: Triple, [w, h, d]: Triple): Mesh {
  const positions = Array.from({ length: 8 }, (_, i): Triple => [x + (i & 1 ? w : -w) / 2, y + (i & 2 ? h : 0), z + (i & 4 ? d : -d) / 2]);
  const sides: [number, number, number, number][] = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  return { positions, triangles: sides.flatMap(([a, b, c, d]): Triple[] => [[a, b, c], [a, c, d]]), uvs: null };
}
/** A flat picture facing +Z, its top left corner first. */
const picture = (x: number, y: number, z: number, w: number, h: number): Mesh => ({ positions: [[x, y + h, z], [x + w, y + h, z], [x + w, y, z], [x, y, z]], triangles: [[0, 3, 2], [0, 2, 1]], uvs: [[0, 0], [1, 0], [1, 1], [0, 1]] });
const matte = (id: string, color: Triple, texture: string | null = null) => ({ id, kind: 'matte' as const, color, roughness: 1, metallic: 0, texture, opacity: 1 });

export const FLOOR: Triple = [0.5, 0.45, 0.4], LAMP: Triple = [1.5, 3.5, 2];
export const scene = (): OfflineScene => ({
  schema: SCENE_SCHEMA, id: 'small-exhibition', revision: 4,
  camera: { id: 'visitor', revision: 1, position: [0.5, 1.6, 6], target: [0, 0.9, 0], verticalFovDeg: 40, near: 0.1, far: null },
  objects: [
    { id: 'floor', material: 'boards', positions: [[-5, 0, -3], [-5, 0, 5], [5, 0, 5], [5, 0, -3]], triangles: [[0, 1, 2], [0, 2, 3]], uvs: null },
    { id: 'wall', material: 'paint', positions: [[-5, 0, -2], [5, 0, -2], [5, 3, -2], [-5, 3, -2]], triangles: [[0, 1, 2], [0, 2, 3]], uvs: null },
    { id: 'plinth', material: 'red', ...box([-0.9, 0, 0.5], [0.8, 1, 0.8]) },
    { id: 'case', material: 'metal', ...box([1.2, 0, -0.5], [0.7, 1.3, 0.7]) },
    { id: 'poster', material: 'print', ...picture(-0.3, 1.2, -1.95, 1, 1) },
    { id: 'sign', material: 'glow', ...box([2.2, 1.8, -1.9], [0.5, 0.2, 0.1]) },
  ],
  materials: [matte('boards', FLOOR), matte('paint', [0.7, 0.7, 0.68]), matte('red', [0.6, 0.05, 0.04]), { id: 'metal', kind: 'standard', color: [0.5, 0.52, 0.55], roughness: 0.6, metallic: 0, texture: null, opacity: 1 }, matte('print', [1, 1, 1], 'poster-file'), { id: 'glow', kind: 'glow', color: [0.1, 0.6, 0.2], roughness: 1, metallic: 0, texture: null, opacity: 1 }],
  lights: [
    { id: 'key', kind: 'point', position: LAMP, target: null, color: [1, 1, 1], intensity: 12, coneDeg: null, softness: null },
    { id: 'spot', kind: 'spot', position: [-3, 3, 3], target: [-0.9, 0.8, 0.5], color: [1, 0.9, 0.7], intensity: 15, coneDeg: 30, softness: 0.2 },
  ],
  assets: [{ id: 'poster-file', digest: sha256(POSTER), colorSpace: 'srgb' }], background: [0.02, 0.02, 0.025], ambient: [0.05, 0.05, 0.05],
});
export const SETTINGS: RenderSettings = { backend: 'cpu', width: 192, height: 108, samples: 64, seed: 7, bounces: 2, threads: 4, exposure: 1, memoryBytes: 4 * 2 ** 30 };
export const request = (python: string, s: OfflineScene = scene(), over: Partial<OfflineRequest> = {}): OfflineRequest => ({ id: 'still-1', scene: s, expected: { revision: s.revision, digest: sceneDigest(s) }, settings: SETTINGS, assets: new Map([['poster-file', POSTER]]), python, timeoutMs: 60_000, isolation: 'process', ...over });

const sub = (a: Triple, b: Triple): Triple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], unit = (a: Triple): Triple => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: Triple, b: Triple): Triple => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Where the middle of a pixel meets the floor, by the geometry of a pinhole camera. */
export function onFloor(c: OfflineScene['camera'], w: number, h: number, x: number, y: number): Triple | null {
  const f = unit(sub(c.target, c.position)), r = unit(cross(f, [0, 1, 0])), u = cross(r, f), t = Math.tan((c.verticalFovDeg * Math.PI) / 360);
  const sx = ((2 * (x + 0.5)) / w - 1) * t * (w / h), sy = (1 - (2 * (y + 0.5)) / h) * t, d = f.map((v, k) => v + r[k]! * sx + u[k]! * sy) as Triple;
  if (d[1] >= 0) return null;
  const k = -c.position[1] / d[1];
  return [c.position[0] + k * d[0], 0, c.position[2] + k * d[2]];
}
