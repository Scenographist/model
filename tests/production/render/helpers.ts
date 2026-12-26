/** A flat test scene painted straight into linear light. It is a test double, not a renderer. */
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import { comparisonProfile, linearDigest, profileDigest, RENDER_SCHEMA, type ComparisonRequest, type LinearImage, type Render, type RenderManifest, type Triple, type ViewportEvent } from '../../../src/production/render/index.ts';

export const W = 96, H = 64;
export interface Box { id: string; x: number; y: number; w: number; h: number; color: Triple }
export const BOXES: Box[] = [
  { id: 'wall', x: 8, y: 6, w: 60, h: 36, color: [0.4, 0.38, 0.35] },
  { id: 'plinth', x: 40, y: 30, w: 24, h: 24, color: [0.7, 0.2, 0.1] },
  { id: 'lamp', x: 76, y: 10, w: 10, h: 10, color: [0.9, 0.85, 0.5] },
];
export const BACKGROUND: Triple = [0.02, 0.02, 0.025];

export function paint(boxes: Box[] = BOXES, o: { dx?: number; pixel?: (rgb: Triple, x: number, y: number, id: string | null) => Triple } = {}): LinearImage {
  const linear = new Float32Array(W * H * 3), ids = new Int32Array(W * H).fill(-1), objects = boxes.map((b) => b.id);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let k = -1;
    boxes.forEach((b, i) => { const xx = x - (o.dx ?? 0); if (xx >= b.x && xx < b.x + b.w && y >= b.y && y < b.y + b.h) k = i; });
    const base = k < 0 ? BACKGROUND : boxes[k]!.color;
    ids[y * W + x] = k;
    linear.set(o.pixel ? o.pixel(base, x, y, k < 0 ? null : objects[k]!) : base, (y * W + x) * 3);
  }
  return { width: W, height: H, linear, ids, objects };
}

export function manifest(image: LinearImage, over: Partial<RenderManifest> = {}): RenderManifest {
  return {
    schema: RENDER_SCHEMA, id: 'frame-1', workload: 'offline-still', evidenceClass: 'synthetic', scene: { revision: 3, digest: sha256('scene') }, frame: 0,
    assets: [{ id: 'poster', digest: sha256('poster-v2') }],
    camera: { id: 'cam-a', revision: 1, position: [0, 1.6, 6], target: [0, 1, 0], verticalFovDeg: 40, near: 0.1, far: null },
    lights: [{ id: 'key', kind: 'point', position: [2, 3, 2], color: [1, 1, 1], intensity: 800, unit: 'cd' }],
    renderer: { name: 'test-double', version: '1.0.0', sourceSha: 'a'.repeat(40) }, runtime: { name: 'node', version: '22', os: 'linux' },
    device: { executed: 'mock', vendor: null, adapter: null, driver: null, claimed: 'synthetic' }, request: { backend: 'cpu', fallbackAllowed: false },
    seed: 7, samples: 1, width: image.width, height: image.height,
    color: { working: 'lin_rec709', transfer: 'srgb', display: 'sRGB', view: 'Standard', configDigest: sha256('color') }, exposure: 1, toneMap: 'none', environment: 'none', backgroundLinear: BACKGROUND,
    output: { linearDigest: linearDigest(image), fileSha256: null }, ...over,
  };
}
export const render = (image: LinearImage, over: Partial<RenderManifest> = {}, session?: ViewportEvent[]): Render => ({ manifest: manifest(image, over), image, ...(session ? { session } : {}) });
export function request(reference: Render, candidate: Render, profileId = 'offline-still-cpu'): ComparisonRequest {
  return { reference, candidate, approvedReference: digest(reference.manifest), profileId, approvedProfile: profileDigest(comparisonProfile(profileId)) };
}
