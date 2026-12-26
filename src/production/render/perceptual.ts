/** Third stage: how the difference would look on an sRGB display. Judged on the worst tile as well as the mean. */
import { srgbEncode, type LinearImage } from './image.ts';
import type { ComparisonProfile } from './profiles.ts';
import type { Finding } from './structural.ts';

const luma = (l: Float32Array, k: number): number => srgbEncode(0.2126 * l[k]! + 0.7152 * l[k + 1]! + 0.0722 * l[k + 2]!);

/** CIE L*a*b* under D65 from clamped linear Rec. 709. */
export function lab(r: number, g: number, b: number): [number, number, number] {
  const c = (x: number) => Math.min(1, Math.max(0, x)), [R, G, B] = [c(r), c(g), c(b)];
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const x = f((0.4123907993 * R + 0.3575843394 * G + 0.1804807884 * B) / 0.9504559271), y = f(0.2126390059 * R + 0.7151686788 * G + 0.0721923154 * B), z = f((0.0193308187 * R + 0.1191947798 * G + 0.9505321522 * B) / 1.0890577508);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export interface PerceptualResult { findings: Finding[]; meanSsim: number; minTileSsim: number; maxTileDeltaE: number }

export function comparePerceptual(reference: LinearImage, candidate: LinearImage, p: ComparisonProfile['perceptual']): PerceptualResult {
  const { width: w, height: h } = reference, a = reference.linear, b = candidate.linear, C1 = 0.01 ** 2, C2 = 0.03 ** 2;
  let total = 0, tiles = 0, minSsim = 1, minAt = '', maxDelta = 0, maxAt = '';
  for (let ty = 0; ty < h; ty += p.tile) for (let tx = 0; tx < w; tx += p.tile) {
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, de = 0;
    for (let y = ty; y < Math.min(h, ty + p.tile); y++) for (let x = tx; x < Math.min(w, tx + p.tile); x++) {
      const k = (y * w + x) * 3, u = luma(a, k), v = luma(b, k);
      n++; sa += u; sb += v; saa += u * u; sbb += v * v; sab += u * v;
      const p1 = lab(a[k]!, a[k + 1]!, a[k + 2]!), p2 = lab(b[k]!, b[k + 1]!, b[k + 2]!);
      de += Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]);
    }
    const ma = sa / n, mb = sb / n, va = Math.max(0, saa / n - ma * ma), vb = Math.max(0, sbb / n - mb * mb), cov = sab / n - ma * mb;
    const ssim = ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2)), at = `tile ${tx / p.tile},${ty / p.tile}`;
    total += ssim; tiles++;
    if (ssim < minSsim) { minSsim = ssim; minAt = at; }
    if (de / n > maxDelta) { maxDelta = de / n; maxAt = at; }
  }
  const meanSsim = total / tiles, findings: Finding[] = [];
  const add = (code: string, at: string, value: number, limit: number): void => { findings.push({ stage: 'perceptual', code, at, value, limit, detail: '' }); };
  if (meanSsim < p.meanSsim) add('mean-similarity', 'image', meanSsim, p.meanSsim);
  if (minSsim < p.minTileSsim) add('tile-similarity', minAt, minSsim, p.minTileSsim);
  if (maxDelta > p.maxTileDeltaE) add('tile-colour-difference', maxAt, maxDelta, p.maxTileDeltaE);
  return { findings, meanSsim, minTileSsim: minSsim, maxTileDeltaE: maxDelta };
}
