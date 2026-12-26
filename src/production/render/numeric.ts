/**
 * Second stage: linear light, away from edges. Limits apply per object, per
 * tile and per pixel. The whole-image mean is reported and never decides
 * anything, because a small wrong patch disappears in it.
 */
import { srgbDecode, srgbEncode, type LinearImage } from './image.ts';
import type { ComparisonProfile } from './profiles.ts';
import type { Finding, Structure } from './structural.ts';

export interface NumericResult { findings: Finding[]; globalMeanAbs: number }
const CHANNELS = ['red', 'green', 'blue'] as const;

export function compareNumeric(reference: LinearImage, candidate: LinearImage, s: Structure, p: ComparisonProfile['numeric']): NumericResult {
  const w = reference.width, a = reference.linear, b = candidate.linear, slots = s.names.length + 1;
  const cols = Math.ceil(w / p.tile), tiles = cols * Math.ceil(reference.height / p.tile);
  const sumA = new Float64Array(slots * 3), sumB = new Float64Array(slots * 3), count = new Float64Array(slots), tileSum = new Float64Array(tiles), tileCount = new Float64Array(tiles);
  let global = 0, worst = 0, worstAt = 0;
  for (let i = 0; i < s.ids.length; i++) {
    const slot = s.ids[i]! + 1, x = i % w, t = Math.floor((i - x) / w / p.tile) * cols + Math.floor(x / p.tile);
    for (let ch = 0; ch < 3; ch++) global += Math.abs(a[i * 3 + ch]! - b[i * 3 + ch]!);
    if (!s.interior[i]) continue;
    count[slot]! += 1; tileCount[t]! += 1;
    for (let ch = 0; ch < 3; ch++) {
      const u = a[i * 3 + ch]!, v = b[i * 3 + ch]!, d = Math.abs(u - v);
      sumA[slot * 3 + ch]! += u; sumB[slot * 3 + ch]! += v; tileSum[t]! += d / 3;
      if (d > worst) { worst = d; worstAt = i; }
    }
  }
  const findings: Finding[] = [], add = (code: string, at: string, value: number, limit: number, detail = ''): void => { findings.push({ stage: 'numeric', code, at, value, limit, detail }); };
  for (let k = 0; k < slots; k++) for (let ch = 0; ch < 3; ch++) {
    const n = count[k]!;
    if (!n) continue;
    const ma = sumA[k * 3 + ch]! / n, mb = sumB[k * 3 + ch]! / n, limit = p.patchAbs + p.patchRel * ma;
    if (Math.abs(ma - mb) > limit) add('object-colour', k ? s.names[k - 1]! : 'background', Math.abs(ma - mb), limit, `${CHANNELS[ch]!}: ${ma.toFixed(5)} became ${mb.toFixed(5)}`);
  }
  let worstTile = -1, tileValue = 0;
  tileSum.forEach((x, t) => { const v = tileCount[t] ? x / tileCount[t]! : 0; if (v > tileValue) { tileValue = v; worstTile = t; } });
  if (tileValue > p.tileMeanAbs) add('tile-colour', `tile ${worstTile % cols},${Math.floor(worstTile / cols)}`, tileValue, p.tileMeanAbs, 'worst tile');
  if (worst > p.maxAbs) add('pixel-colour', `pixel ${worstAt % w},${Math.floor(worstAt / w)}`, worst, p.maxAbs, 'worst pixel');
  if (!count.some((n) => n > 0)) add('nothing-compared', 'image', 0, 1, 'no interior pixels are left');
  if (findings.length) {
    const cause = likelyTransform(a, b, s.interior);
    if (cause) add('colour-transform', 'image', 0, 0, cause);
  }
  return { findings, globalMeanAbs: global / a.length };
}

/** Names a transform that explains the difference far better than equality does. A hint for whoever investigates, not a verdict. */
function likelyTransform(a: Float32Array, b: Float32Array, interior: Uint8Array): string | null {
  const pairs: [string, (k: number, ch: number) => number][] = [
    ['the candidate looks display-encoded where linear light was expected', (k, ch) => srgbEncode(a[k + ch]!)],
    ['the candidate looks decoded twice', (k, ch) => srgbDecode(a[k + ch]!)],
    ['red and blue look swapped', (k, ch) => a[k + 2 - ch]!],
  ];
  const error = (f: (k: number, ch: number) => number): number => { let e = 0; for (let i = 0; i < interior.length; i++) if (interior[i]) for (let ch = 0; ch < 3; ch++) e += Math.abs(f(i * 3, ch) - b[i * 3 + ch]!); return e; };
  const plain = error((k, ch) => a[k + ch]!);
  const best = pairs.map(([name, f]) => ({ name, e: error(f) })).sort((x, y) => x.e - y.e)[0]!;
  return best.e < plain / 10 ? best.name : null;
}
