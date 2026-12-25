// Floor distances from a perspective view, and checks of a claimed camera (#34).
// Scene frame as in the product: metres, right-handed, Y up; the floor is y = 0.
import { byText } from '../research/canonical.ts';
import type { Observation } from './observe.ts';
import type { Point } from './frame.ts';
import { abstain, LIMITS, type Abstained, type Measurement } from './measure.ts';

/** A point on the floor whose position someone measured. `check` points are held back: they test the fit and never shape it. */
export interface FloorLandmark { readonly name: string; readonly x: number; readonly z: number; readonly role: 'fit' | 'check' }
type Pair = { readonly id: string; readonly px: Point; readonly sigma: number; readonly at: Point };
type H = readonly number[];

const apply = (h: H, p: Point): { x: number; y: number; w: number } => {
  const [a, b, c, d, e, f, g, i, j] = h as [number, number, number, number, number, number, number, number, number];
  const w = g * p.x + i * p.y + j;
  return { x: (a * p.x + b * p.y + c) / w, y: (d * p.x + e * p.y + f) / w, w };
};
const times = (a: H, b: H): number[] => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => [0, 1, 2].reduce((s, k) => s + (a[r * 3 + k] as number) * (b[k * 3 + c] as number), 0)));
function normalizer(points: readonly Point[]): { to: H; from: H } {
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length, cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  const k = Math.SQRT2 / (points.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / points.length || 1);
  return { to: [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1], from: [1 / k, 0, cx, 0, 1 / k, cy, 0, 0, 1] };
}
/** Gaussian elimination with pivoting. `null` when the landmarks don't determine the answer. */
function solve(m: number[][]): number[] | null {
  const n = m.length;
  for (let c = 0; c < n; c++) {
    let best = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[best]![c]!)) best = r;
    if (Math.abs(m[best]![c]!) < 1e-10) return null;
    [m[c], m[best]] = [m[best]!, m[c]!];
    for (let r = 0; r < n; r++) if (r !== c) { const k = m[r]![c]! / m[c]![c]!; for (let j = c; j <= n; j++) m[r]![j]! -= k * m[c]![j]!; }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}
/** Least-squares homography from image pixels to floor metres. */
function fit(pairs: readonly Pair[]): H | null {
  const a = normalizer(pairs.map((p) => p.px)), b = normalizer(pairs.map((p) => p.at)), rows: number[][] = [];
  for (const p of pairs) {
    const s = apply(a.to, p.px), t = apply(b.to, p.at);
    rows.push([s.x, s.y, 1, 0, 0, 0, -t.x * s.x, -t.x * s.y, t.x], [0, 0, 0, s.x, s.y, 1, -t.y * s.x, -t.y * s.y, t.y]);
  }
  const h = solve([...Array(8).keys()].map((i) => [...Array(9).keys()].map((j) => rows.reduce((sum, r) => sum + r[i]! * r[j]!, 0))));
  return h && times(b.from, times([...h, 1], a.to));
}
/** Sign of the area that a small pixel square covers on the floor. Seen from above, right and down in the image are +x and +z: positive. */
const handed = (h: H, p: Point): number => {
  const o = apply(h, p), u = apply(h, { x: p.x + 1e-3, y: p.y }), v = apply(h, { x: p.x, y: p.y + 1e-3 });
  return Math.sign((u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x));
};
const cross = (o: Point, a: Point, b: Point): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
function insideHull(points: readonly Point[], p: Point): boolean {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y), half = (list: readonly Point[]): Point[] => {
    const out: Point[] = [];
    for (const q of list) { while (out.length >= 2 && cross(out.at(-2)!, out.at(-1)!, q) <= 0) out.pop(); out.push(q); }
    return out.slice(0, -1);
  };
  const hull = [...half(sorted), ...half([...sorted].reverse())];
  return hull.length >= 3 && hull.every((a, i) => cross(a, hull[(i + 1) % hull.length]!, p) >= -1e-9);
}

/**
 * The distance between two named points on the floor. It takes at least four landmarks
 * to fit and two more to check: four alone fit any four positions exactly, right or wrong.
 */
export function measureOnFloor(question: { from: string; to: string }, observations: readonly Observation[], landmarks: readonly FloorLandmark[]): Measurement {
  const first = observations[0]?.provenance;
  if (!first) return abstain('target-not-found');
  if (observations.some((o) => o.provenance.sourceDigest !== first.sourceDigest || o.provenance.page !== first.page || o.provenance.project !== first.project)) return abstain('mixed-sources');
  if (first.view === 'none') return abstain('no-geometry');
  // An elevation does not show the floor as an area.
  if (first.view === 'elevation') return abstain('axis-not-in-view');
  const marks = observations.filter((o) => o.kind === 'landmark'), named = (name: string): Observation[] => marks.filter((o) => o.label.text === name);
  if (new Set(landmarks.map((l) => l.name)).size !== landmarks.length || landmarks.some((l) => named(l.name).length > 1)) return abstain('duplicate-landmark');
  if (question.from === question.to || [question.from, question.to].some((n) => named(n).length > 1)) return abstain('duplicate-object');
  const ends = [question.from, question.to].map((n) => named(n)[0]);
  if (!ends[0] || !ends[1]) return abstain('target-not-found');
  if (ends.some((o) => o?.occluded)) return abstain('occluded');
  // The answer may not be checked with the points it is made of.
  if (landmarks.some((l) => l.name === question.from || l.name === question.to)) return abstain('no-independent-witness');

  const pair = (l: FloorLandmark): Pair[] => { const o = named(l.name)[0]; return o && !o.occluded ? [{ id: o.id, px: o.points[0] as Point, sigma: o.sigmaPx, at: { x: l.x, y: l.z } }] : []; };
  const used = landmarks.filter((l) => l.role === 'fit').flatMap(pair), checks = landmarks.filter((l) => l.role === 'check').flatMap(pair);
  if (!used.length && !checks.length) return abstain('missing-scale');
  if (used.length < 4) return abstain('too-few-landmarks');
  if (checks.length < 2) return abstain('no-independent-witness');
  const h = fit(used);
  if (!h) return abstain('degenerate-landmarks');
  const all = [...used, ...checks].map((p) => p.px), targets = ends.map((o) => (o as Observation).points[0] as Point);
  // The floor must be seen from above, not in a mirror. The sign also turns at the horizon, so all landmarks must be on one side of it.
  const turned = new Set(used.map((p) => handed(h, p.px)));
  if (turned.size !== 1) return abstain('reprojection-too-large');
  if (turned.has(-1)) return abstain('mirrored');
  if (targets.some((p) => !insideHull(all, p))) return abstain('outside-calibrated-area');

  const pixels = (h: H): number[] => [...used, ...checks].map((p) => { const at = apply(h, p.px), jx = apply(h, { x: p.px.x + 1, y: p.px.y }), jy = apply(h, { x: p.px.x, y: p.px.y + 1 });
    // Metres per pixel around this point turn the floor error into an error in pixels.
    return Math.hypot(at.x - p.at.x, at.y - p.at.y) / Math.max(Math.hypot(jx.x - at.x, jx.y - at.y), Math.hypot(jy.x - at.x, jy.y - at.y)); });
  const off = pixels(h);
  // The fit itself is uncertain at the check points too, hence twice the reading error.
  if ([...used, ...checks].some((p, i) => off[i]! > 2 * LIMITS.sigmas * p.sigma)) return abstain('reprojection-too-large');

  const between = (h: H, [p, q]: readonly Point[]): number => { const a = apply(h, p as Point), b = apply(h, q as Point); return Math.hypot(a.x - b.x, a.y - b.y); };
  const metres = between(h, targets), nudge = (p: Point, axis: 'x' | 'y', by: number): Point => ({ ...p, [axis]: p[axis] + by });
  let variance = 0;
  // How far the answer moves when each reading moves by its own uncertainty.
  for (const axis of ['x', 'y'] as const) {
    for (let i = 0; i < used.length; i++) {
      const moved = fit(used.map((p, j) => (i === j ? { ...p, px: nudge(p.px, axis, p.sigma) } : p)));
      if (!moved) return abstain('degenerate-landmarks');
      variance += (between(moved, targets) - metres) ** 2;
    }
    for (let i = 0; i < 2; i++) variance += (between(h, targets.map((p, j) => (i === j ? nudge(p, axis, (ends[i] as Observation).sigmaPx) : p))) - metres) ** 2;
  }
  const sigma = Math.sqrt(variance);
  if (!(sigma / metres <= LIMITS.maxRelativeSigma)) return abstain('too-uncertain');
  const residual = checks.map((p) => { const at = apply(h, p.px); return Math.hypot(at.x - p.at.x, at.y - p.at.y); });
  return { status: 'measured', metres, sigma, scale: { anchors: used.map((p) => p.id), metresPerPixel: null }, witness: { ids: checks.map((p) => p.id), worstResidualMetres: Math.max(...residual) }, target: ends.map((o) => (o as Observation).id) };
}

export interface Camera { readonly id: string; readonly fx: number; readonly fy: number; readonly cx: number; readonly cy: number; readonly position: { readonly x: number; readonly y: number; readonly z: number }; readonly yawDeg: number; readonly pitchDeg: number }
export interface SpacePoint { readonly name: string; readonly x: number; readonly y: number; readonly z: number }

/** Pinhole projection. At yaw 0 the camera looks along -z; pitch tilts it down, as in the product's `fit.ts`. */
export function project(c: Camera, p: Omit<SpacePoint, 'name'>): Point | null {
  const t = (c.pitchDeg * Math.PI) / 180, y = (c.yawDeg * Math.PI) / 180, d = [p.x - c.position.x, p.y - c.position.y, p.z - c.position.z] as const;
  const dot = (v: readonly number[]): number => v.reduce((s, k, i) => s + k * d[i]!, 0);
  const right = dot([Math.cos(y), 0, -Math.sin(y)]), up = dot([-Math.sin(y) * Math.sin(t), Math.cos(t), -Math.cos(y) * Math.sin(t)]), ahead = dot([-Math.sin(y) * Math.cos(t), -Math.sin(t), -Math.cos(y) * Math.cos(t)]);
  return ahead > 1e-9 ? { x: c.fx * (right / ahead) + c.cx, y: c.fy * (-up / ahead) + c.cy } : null;
}
export interface CameraFit { readonly camera: string; readonly rmsSigmas: number; readonly worstPx: number }
/** Which of the claimed cameras explains the landmarks. Two that both do leave the question open. */
export function checkCameras(cameras: readonly Camera[], observations: readonly Observation[], points: readonly SpacePoint[]): { readonly status: 'consistent'; readonly fit: CameraFit } | (Abstained & { readonly fits: readonly CameraFit[] }) {
  const seen = observations.filter((o) => o.kind === 'landmark' && !o.occluded);
  if (points.some((p) => seen.filter((o) => o.label.text === p.name).length > 1)) return { ...abstain('duplicate-landmark'), fits: [] };
  const pairs = points.flatMap((p) => { const o = seen.find((x) => x.label.text === p.name); return o ? [{ p, o }] : []; });
  if (pairs.length < 4) return { ...abstain('too-few-landmarks'), fits: [] };
  const fits = cameras.map((c): CameraFit => {
    const off = pairs.map(({ p, o }) => { const at = project(c, p), px = o.points[0] as Point; return { px: at ? Math.hypot(at.x - px.x, at.y - px.y) : Infinity, sigma: o.sigmaPx }; });
    return { camera: c.id, rmsSigmas: Math.sqrt(off.reduce((s, e) => s + (e.px / e.sigma) ** 2, 0) / off.length), worstPx: Math.max(...off.map((e) => e.px)) };
  }).sort((a, b) => a.rmsSigmas - b.rmsSigmas || byText(a.camera, b.camera));
  const fitting = fits.filter((f) => f.rmsSigmas <= LIMITS.sigmas);
  if (!fitting.length) return { ...abstain('camera-mismatch'), fits };
  return fitting.length > 1 ? { ...abstain('camera-ambiguous'), fits } : { status: 'consistent', fit: fitting[0]! };
}
