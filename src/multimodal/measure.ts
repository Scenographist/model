// Lengths from a flat drawing (#34). A length needs a stated dimension to set the
// scale and a second, independent one that agrees. Without both there is no number.
import { byText } from '../research/canonical.ts';
import type { Observation } from './observe.ts';

export type Axis = 'width' | 'depth' | 'height';
export interface Dimension { readonly axis: Axis | null; readonly metres: number }

/** Reads one dimension and nothing else. Any other text, however it is phrased, is not a dimension. */
export function readDimension(text: string): Dimension | null {
  // No comma: "1,200" is 1.2 in one country and 1200 in another. No unit, no meaning.
  const m = /^(?:(width|depth|height) )?(\d{1,6}(?:\.\d{1,4})?) ?(mm|cm|m)$/.exec(text);
  if (!m) return null;
  const metres = Number(m[2]) * { mm: 0.001, cm: 0.01, m: 1 }[m[3] as 'mm' | 'cm' | 'm'];
  return metres > 0 && metres <= 1_000 ? { axis: (m[1] as Axis | undefined) ?? null, metres } : null;
}

export type Abstention =
  | 'target-not-found' | 'duplicate-object' | 'occluded' | 'perspective-view' | 'no-geometry' | 'missing-scale' | 'no-independent-witness' | 'witness-too-weak' | 'contradictory-references'
  | 'axis-mislabeled' | 'axis-not-in-view' | 'not-along-an-axis' | 'too-uncertain' | 'mixed-sources' | 'duplicate-landmark' | 'mirrored' | 'too-few-landmarks' | 'degenerate-landmarks'
  | 'reprojection-too-large' | 'outside-calibrated-area' | 'camera-mismatch' | 'camera-ambiguous';
const ASK: Readonly<Partial<Record<Abstention, string>>> = {
  'missing-scale': 'Which length in this drawing is known, and what is it?', 'no-independent-witness': 'Is there a second known length to check the scale against?', 'witness-too-weak': 'Is there a longer known length to check the scale against?',
  'contradictory-references': 'Two stated lengths disagree. Which one is right?', occluded: 'Can you send a view where the object is not covered?', 'perspective-view': 'Can you mark at least six points on the floor with known positions?',
  'duplicate-object': 'Several objects have this name. Which one do you mean?', 'axis-mislabeled': 'A dimension is drawn along a different axis from the one it names. Which is right?', 'camera-ambiguous': 'More than one camera position fits. Where was the camera?',
};

export interface Measured {
  readonly status: 'measured';
  readonly metres: number;
  /** One standard deviation, in metres. */
  readonly sigma: number;
  readonly scale: { readonly anchors: readonly string[]; readonly metresPerPixel: number | null };
  readonly witness: { readonly ids: readonly string[]; readonly worstResidualMetres: number };
  readonly target: readonly string[];
}
export interface Abstained { readonly status: 'abstained'; readonly reason: Abstention; readonly question: string | null }
export type Measurement = Measured | Abstained;
export const abstain = (reason: Abstention): Abstained => ({ status: 'abstained', reason, question: ASK[reason] ?? null });

/** Limits of this check, not of any drawing standard. */
export const LIMITS = Object.freeze({ sigmas: 3, stateToleranceMetres: 0.0005, axisDegrees: 2, maxRelativeSigma: 0.05 });
const AXES: Readonly<Record<'plan' | 'elevation', Readonly<Record<'x' | 'y', Axis>>>> = { plan: { x: 'width', y: 'depth' }, elevation: { x: 'width', y: 'height' } };

const length = (o: Observation): number => Math.hypot((o.points[1]?.x ?? 0) - (o.points[0]?.x ?? 0), (o.points[1]?.y ?? 0) - (o.points[0]?.y ?? 0));
function direction(o: Observation): 'x' | 'y' | null {
  const dx = Math.abs((o.points[1]?.x ?? 0) - (o.points[0]?.x ?? 0)), dy = Math.abs((o.points[1]?.y ?? 0) - (o.points[0]?.y ?? 0));
  const limit = Math.tan((LIMITS.axisDegrees * Math.PI) / 180);
  return dx > 0 && dy <= dx * limit ? 'x' : dy > 0 && dx <= dy * limit ? 'y' : null;
}
/** Two readings of one line are one piece of evidence. */
const sameLine = (a: Observation, b: Observation): boolean => {
  const near = (p: number, q: number): boolean => { const s = a.points[p], t = b.points[q]; return !!s && !!t && Math.hypot(s.x - t.x, s.y - t.y) <= LIMITS.sigmas * Math.hypot(a.sigmaPx, b.sigmaPx); };
  return (near(0, 0) && near(1, 1)) || (near(0, 1) && near(1, 0));
};
/** Relative variance of a pixel length whose two ends are each uncertain by `sigmaPx`. */
const relative = (o: Observation): number => (2 * o.sigmaPx ** 2) / length(o) ** 2;

export function measure(question: { target: string; axis: Axis }, observations: readonly Observation[]): Measurement {
  const first = observations[0]?.provenance;
  if (!first) return abstain('target-not-found');
  if (observations.some((o) => o.provenance.sourceDigest !== first.sourceDigest || o.provenance.page !== first.page || o.provenance.project !== first.project)) return abstain('mixed-sources');
  if (first.view === 'none') return abstain('no-geometry');
  if (first.view === 'perspective') return abstain('perspective-view');
  const segments = observations.filter((o) => o.kind === 'segment' && length(o) > 0);
  const targets = segments.filter((o) => o.label.text === question.target);
  if (!targets.length) return abstain('target-not-found');
  if (targets.length > 1) return abstain('duplicate-object');
  const target = targets[0] as Observation, along = direction(target), axes = AXES[first.view];
  if (target.occluded) return abstain('occluded');
  if (!along) return abstain('not-along-an-axis');
  if (question.axis !== axes.x && question.axis !== axes.y) return abstain('axis-not-in-view');
  if (axes[along] !== question.axis) return abstain('axis-mislabeled');

  const stated = segments.flatMap((o) => { const d = readDimension(o.label.text); return d && !o.occluded ? [{ o, d, along: direction(o) }] : []; });
  // A wrong axis name anywhere means that the names or the orientation can't be trusted here.
  if (stated.some((s) => s.d.axis !== null && s.along !== null && axes[s.along] !== s.d.axis)) return abstain('axis-mislabeled');
  // Drawings can be stretched, so only dimensions along the same direction set or check the scale.
  const usable = stated.filter((s) => s.along === along).sort((a, b) => length(b.o) - length(a.o) || byText(a.o.id, b.o.id));
  const anchor = usable[0];
  if (!anchor) return abstain('missing-scale');
  const perPixel = anchor.d.metres / length(anchor.o);
  const stateVariance = (metres: number): number => (LIMITS.stateToleranceMetres / metres) ** 2;
  const scaleVariance = relative(anchor.o) + stateVariance(anchor.d.metres);

  const others = usable.slice(1), residual = (s: typeof anchor): number => Math.abs(length(s.o) * perPixel - s.d.metres);
  const spread = (s: typeof anchor): number => s.d.metres * Math.sqrt(relative(s.o) + scaleVariance + stateVariance(s.d.metres));
  // Contradictions count even on the anchor's own line: two numbers on one line can't both be right.
  if (others.some((s) => residual(s) > LIMITS.sigmas * spread(s))) return abstain('contradictory-references');
  const witnesses = others.filter((s) => !sameLine(s.o, anchor.o));
  if (!witnesses.length) return abstain('no-independent-witness');
  // A check that would accept any value has not checked anything.
  const strong = witnesses.filter((s) => spread(s) / s.d.metres <= LIMITS.maxRelativeSigma);
  if (!strong.length) return abstain('witness-too-weak');
  const metres = length(target) * perPixel, sigma = metres * Math.sqrt(relative(target) + scaleVariance);
  if (sigma / metres > LIMITS.maxRelativeSigma) return abstain('too-uncertain');
  return { status: 'measured', metres, sigma, scale: { anchors: [anchor.o.id], metresPerPixel: perPixel }, witness: { ids: strong.map((s) => s.o.id), worstResidualMetres: Math.max(...strong.map(residual)) }, target: [target.id] };
}

/** The same length from two sources. They must agree before either is used. */
export function agree(a: Measurement, b: Measurement): boolean {
  return a.status === 'measured' && b.status === 'measured' && Math.abs(a.metres - b.metres) <= LIMITS.sigmas * Math.hypot(a.sigma, b.sigma) + LIMITS.stateToleranceMetres;
}
