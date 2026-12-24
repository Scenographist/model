/** Linear-light images with an object mask. All comparison happens on these, before any display transform. */
import { createHash } from 'node:crypto';
import { EvaluationRefused, isRecord, problem, type Problem } from '../../evaluation/contracts/check.ts';
import { MAX_PIXELS } from './manifest.ts';

export interface LinearImage {
  width: number;
  height: number;
  /** Interleaved linear RGB. */
  linear: Float32Array;
  /** One index into `objects` per pixel, or -1 for background. */
  ids: Int32Array;
  /** Stable object ids. The index is local to one image. */
  objects: string[];
}

export function imageProblems(i: LinearImage, at: string): Problem[] {
  if (!isRecord(i) || !(i.linear instanceof Float32Array) || !(i.ids instanceof Int32Array) || !Array.isArray(i.objects) || !i.objects.every((x) => typeof x === 'string')) return [problem('image-shape', at)];
  const n = i.width * i.height;
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_PIXELS || i.linear.length !== n * 3 || i.ids.length !== n) return [problem('image-shape', at)];
  const e: Problem[] = [];
  if (new Set(i.objects).size !== i.objects.length) e.push(problem('duplicate-id', at));
  if (!i.linear.every((x) => Number.isFinite(x) && x >= 0)) e.push(problem('non-finite-pixels', at, 'every linear value must be finite and not negative'));
  if (!i.ids.every((x) => x >= -1 && x < i.objects.length)) e.push(problem('unknown-object', at));
  return e;
}

/** Binds size, pixels, mask and object ids. Little-endian on every machine. */
export function linearDigest(i: LinearImage): string {
  const h = createHash('sha256').update(JSON.stringify(['sceno.model.linear-image/v1', i.width, i.height, i.objects]));
  const b = Buffer.allocUnsafe(i.linear.length * 4 + i.ids.length * 4);
  i.linear.forEach((x, k) => b.writeFloatLE(x, k * 4));
  i.ids.forEach((x, k) => b.writeInt32LE(x, (i.linear.length + k) * 4));
  return h.update(b).digest('hex');
}

/** IEC 61966-2-1, the product's sRGB / Standard view: clamp, then encode. */
export const srgbEncode = (x: number): number => { const c = Math.min(1, Math.max(0, x)); return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055; };
export const srgbDecode = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** 8-bit display pixels back to linear light. Only valid for images that used the plain sRGB transfer with no tone curve. */
export function fromDisplay(rgb: Uint8Array, width: number, height: number, ids: Int32Array, objects: string[]): LinearImage {
  const table = Float32Array.from({ length: 256 }, (_, v) => srgbDecode(v / 255));
  const image = { width, height, linear: Float32Array.from(rgb, (v) => table[v]!), ids, objects };
  const e = imageProblems(image, 'image');
  if (e.length) throw new EvaluationRefused(e);
  return image;
}
