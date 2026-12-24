/** First stage: is every object there, in the same place and shape? Works on the object mask, never on colour. */
import { byText } from '../../evaluation/contracts/check.ts';
import type { LinearImage } from './image.ts';
import type { ComparisonProfile } from './profiles.ts';

export interface Finding {
  stage: 'structural' | 'numeric' | 'perceptual';
  code: string;
  /** An object id, a tile such as `tile 3,4`, or `image`. */
  at: string;
  value: number | null;
  limit: number | null;
  detail: string;
}
const EMPTY = '';

/** Object id per pixel as a shared numbering, so two images can list objects in different orders. */
function shared(reference: LinearImage, candidate: LinearImage): { names: string[]; r: Int32Array; c: Int32Array } {
  const names = [...new Set([...reference.objects, ...candidate.objects])].sort(byText), index = new Map(names.map((n, i) => [n, i]));
  const map = (i: LinearImage) => { const t = i.objects.map((o) => index.get(o)!); return i.ids.map((x) => (x < 0 ? -1 : t[x]!)); };
  return { names, r: map(reference), c: map(candidate) };
}

/** Pixels within `radius` of an object boundary. */
function band(ids: Int32Array, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(ids.length);
  const mark = (x: number, y: number): void => {
    for (let yy = Math.max(0, y - radius + 1); yy <= Math.min(h - 1, y + radius - 1); yy++) for (let xx = Math.max(0, x - radius + 1); xx <= Math.min(w - 1, x + radius - 1); xx++) out[yy * w + xx] = 1;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = ids[y * w + x];
    if (x + 1 < w && ids[y * w + x + 1] !== v) { mark(x, y); mark(x + 1, y); }
    if (y + 1 < h && ids[(y + 1) * w + x] !== v) { mark(x, y); mark(x, y + 1); }
  }
  return out;
}

export interface Structure {
  findings: Finding[];
  /** Pixels showing the same object in both images and away from every edge in either. */
  interior: Uint8Array;
  /** Shared object numbering of the reference, -1 for background. */
  ids: Int32Array;
  names: string[];
  /** What was too small to judge. Listed so that a pass is not read as covering it. */
  notJudged: { object: string; what: 'shape' | 'colour' }[];
}

export function compareStructure(reference: LinearImage, candidate: LinearImage, p: ComparisonProfile['structural']): Structure {
  const { names, r, c } = shared(reference, candidate), { width: w, height: h } = reference, n = names.length;
  const rb = band(r, w, h, p.bandRadius), cb = band(c, w, h, p.bandRadius);
  const stat = () => ({ px: new Float64Array(n), x: new Float64Array(n), y: new Float64Array(n) });
  const rs = stat(), cs = stat(), both = new Float64Array(n), outside = new Float64Array(n), interior = new Uint8Array(w * h);
  let backgroundLost = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!, b = c[i]!, x = i % w, y = (i - x) / w;
    if (a >= 0) { rs.px[a]! += 1; rs.x[a]! += x; rs.y[a]! += y; }
    if (b >= 0) { cs.px[b]! += 1; cs.x[b]! += x; cs.y[b]! += y; }
    if (a === b) { if (a >= 0) both[a]! += 1; if (!rb[i] && !cb[i]) interior[i] = 1; continue; }
    if (rb[i]) continue;
    if (a >= 0) outside[a]! += 1;
    if (b >= 0) outside[b]! += 1;
    if (a < 0) backgroundLost++;
  }
  const f: Finding[] = [], add = (code: string, at: string, value: number | null, limit: number | null, detail = EMPTY): void => { f.push({ stage: 'structural', code, at, value, limit, detail }); };
  const notJudged: Structure['notJudged'] = [], inner = new Float64Array(n);
  interior.forEach((v, i) => { if (v && r[i]! >= 0) inner[r[i]!]! += 1; });
  let judged = 0, moved = 0;
  names.forEach((name, k) => {
    const a = rs.px[k]!, b = cs.px[k]!;
    if (!a && !b) return;
    if (!b) { add('missing-object', name, 0, a, `${a} pixels in the reference`); return; }
    if (!a) { add('extra-object', name, b, 0); return; }
    if (!inner[k]) notJudged.push({ object: name, what: 'colour' });
    // Small in both: an object that grew from nothing much is judged.
    if (Math.max(a, b) < p.minPixels) { notJudged.push({ object: name, what: 'shape' }); return; }
    judged++;
    const iou = both[k]! / (a + b - both[k]!), out = outside[k]! / a, shift = Math.hypot(rs.x[k]! / a - cs.x[k]! / b, rs.y[k]! / a - cs.y[k]! / b);
    if (iou < p.objectIoU) add('shape-changed', name, iou, p.objectIoU, 'intersection over union');
    if (out > p.outsideBand) add('mask-outside-edge', name, out, p.outsideBand);
    if (shift > p.maxShift) { moved++; add('object-moved', name, shift, p.maxShift, 'pixels'); }
  });
  // A hint about the cause. Objects near the point the camera turns around may stay still, so a majority is
  // enough. Two are not: one moved object also shifts the visible part of whatever it covers.
  if (moved > 2 && moved > judged / 2) add('camera-drift', 'image', moved, judged, `${moved} of ${judged} objects moved, which is what a moved camera or lens looks like`);
  if (!names.length && backgroundLost) add('extra-object', 'image', backgroundLost, 0);
  if (!rs.px.some((x) => x > 0)) add('empty-reference', 'image', 0, null, 'a reference with no visible object cannot show that anything was drawn');
  return { findings: f, interior, ids: r, names, notJudged };
}
