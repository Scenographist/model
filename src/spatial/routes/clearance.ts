/** Does the body fit, along a drawn route or by any way at all? */
import type { P2 } from '../geometry/exact.ts';
import { CONTACT_M, type ClaimResult, type Footprint, type Portal, type RouteScene, type Unknown, type Witness } from './contract.ts';
import { couldCarry, portalCentre, portalChain, portalWidth, roomsAt } from './graph.ts';
import { pathLength, plan, type Plan } from './planner.ts';
import { obstacles, sweep, type Contact, type Obstacle, type Sweep } from './sweep.ts';

const need = (f: Footprint) => f.diameterM + 2 * f.marginM;
const assumptions = (f: Footprint) => [
  `The body is an upright cylinder ${f.diameterM} m across with ${f.marginM} m more on every side. A body that must turn is not covered.`,
  'The floor is level and free of steps. Nothing outside the scene is known.',
  ...(f.heightM === null ? ['The height of the body is unknown, so nothing is assumed to pass overhead.'] : []),
];
const contactWitness = (kind: Witness['kind'], c: Contact, detail: string): Witness => ({ kind, ids: [c.id], at: c.at, clearanceM: c.clearanceM, detail });
const heightUnknowns = (s: Sweep): Unknown[] => s.blockers.filter((b) => !b.certain).map((b) => ({ code: 'UNKNOWN_HEIGHT', subject: b.id, detail: 'would block the body unless it is overhead' }));

/** Unmeasured portals a path goes through. */
function unmeasured(scene: RouteScene, path: readonly P2[]): Portal[] {
  const side = (p: Portal, q: P2) => (p.jambs[1][0] - p.jambs[0][0]) * (q[1] - p.jambs[0][1]) - (p.jambs[1][1] - p.jambs[0][1]) * (q[0] - p.jambs[0][0]);
  const on = (p: Portal, a: P2, b: P2) => {
    const s = side(p, a), t = side(p, b);
    if (s * t > 0 || s === t) return false;
    const k = s / (s - t), x: P2 = [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])], c = portalCentre(p);
    return Math.hypot(x[0] - c[0], x[1] - c[1]) <= portalWidth(p) / 2;
  };
  return scene.portals.filter((p) => p.provenance === 'unknown' && path.some((a, i) => i > 0 && on(p, path[i - 1]!, a)));
}
const widthUnknown = (p: Portal): Unknown => ({ code: 'UNMEASURED_PORTAL', subject: p.id, detail: 'its width was never measured or authored' });

/** Sweep a drawn route exactly as drawn. */
export function routeClearance(scene: RouteScene, path: readonly P2[], f: Footprint): ClaimResult {
  const s = sweep(path, f, obstacles(scene, f)), open = unmeasured(scene, path).map(widthUnknown);
  const base = { claim: 'clearance' as const, assumptions: assumptions(f) };
  const tight: Witness[] = s.bottleneck ? [contactWitness('bottleneck', s.bottleneck, `tightest point of ${pathLength(path).toFixed(3)} m, leg ${s.bottleneck.leg + 1}`)] : [];
  if (s.result === 'blocked') return { ...base, answer: 'no', witnesses: s.blockers.filter((b) => b.certain).map((b) => contactWitness('blocker', b, `leg ${b.leg + 1} of the route`)), unknowns: [] };
  if (s.result === 'clear' && !open.length) return { ...base, answer: 'yes', witnesses: tight, unknowns: [] };
  const flush: Unknown[] = s.result === 'contact' ? s.blockers.filter((b) => b.certain).map((b) => ({ code: 'FLUSH_CONTACT', subject: b.id, detail: 'the body touches it exactly, so neither answer is safe' })) : [];
  return { ...base, answer: 'unknown', witnesses: tight, unknowns: [...flush, ...heightUnknowns(s), ...open] };
}

export interface WayResult extends ClaimResult { /** The path that was swept, for a yes. */ readonly path: readonly P2[] | null }

/** Is there any way from one point to another? */
export function wayClearance(scene: RouteScene, from: P2, to: P2, f: Footprint, maxCells?: number): WayResult {
  const base = { claim: 'clearance' as const, assumptions: assumptions(f), path: null };
  const a = roomsAt(scene, from), b = roomsAt(scene, to), all = obstacles(scene, f);
  for (const [name, at] of [['start', from], ['end', to]] as const) {
    const s = sweep([at], f, all);
    if (s.result === 'blocked') return { ...base, answer: 'no', unknowns: [], witnesses: s.blockers.filter((x) => x.certain).map((x) => contactWitness('blocker', x, `the body does not fit at the ${name}`)) };
  }
  if (!portalChain(scene.portals, a, b)) return { ...base, answer: 'no', unknowns: [], witnesses: [{ kind: 'missing-link', ids: [...a, ...b], at: null, clearanceM: null, detail: 'no chain of portals joins the two' }] };
  // Exact, and needs no grid: a disc crossing a portal narrower than itself overlaps a jamb.
  const narrow = scene.portals.filter((p) => p.provenance !== 'unknown' && portalWidth(p) < need(f) - CONTACT_M);
  if (narrow.length && !portalChain(scene.portals.filter((p) => !narrow.includes(p)), a, b))
    return { ...base, answer: 'no', unknowns: [], witnesses: narrow.filter((p) => couldCarry(scene.portals, p, a, b)).map((p) => tooNarrow(p, f)) };
  const measuredOnly: RouteScene = { ...scene, portals: scene.portals.filter((p) => p.provenance !== 'unknown') };
  const attempt = (s: RouteScene, around: readonly Obstacle[]): Plan => plan(s, from, to, f, around, maxCells);
  const sure = attempt(measuredOnly, obstacles(measuredOnly, f));
  if (sure.result === 'path') {
    const c = sure.sweep.bottleneck;
    return { ...base, answer: 'yes', unknowns: [], path: sure.path, witnesses: c ? [contactWitness('bottleneck', c, `tightest point of the ${pathLength(sure.path).toFixed(3)} m path found; a wider one may exist`)] : [] };
  }
  const unknowns: Unknown[] = [], uncertain = all.filter((o) => !o.certain).map((o) => o.id), vague = scene.portals.filter((p) => p.provenance === 'unknown' && couldCarry(scene.portals, p, a, b));
  // A no must hold with every doubtful solid removed and every unmeasured portal left out of the argument.
  const certain = uncertain.length ? attempt(measuredOnly, obstacles(measuredOnly, f).filter((o) => o.certain)) : sure;
  if (certain.result === 'proven-blocked') {
    if (!vague.length) return { ...base, answer: 'no', unknowns: [], witnesses: blockedAt(measuredOnly, certain, f) };
    unknowns.push(...vague.map(widthUnknown));
  }
  if (sure.result === 'undecided') unknowns.push(...(sure.reason === 'contact' ? sure.near : ['search']).map((subject): Unknown => sure.reason === 'contact' ? { code: 'FLUSH_CONTACT', subject, detail: 'the body touches it exactly' } : { code: 'SEARCH_EXHAUSTED', subject, detail: `no path found and none ruled out at ${sure.cellM.toFixed(4)} m cells` }));
  if (certain.result !== 'proven-blocked' && certain !== sure) unknowns.push(...uncertain.map((subject): Unknown => ({ code: 'UNKNOWN_HEIGHT', subject, detail: 'the answer depends on whether the body passes under it' })));
  const at = sure.at;
  return { ...base, answer: 'unknown', unknowns, witnesses: at ? [{ kind: 'bottleneck', ids: sure.near, at, clearanceM: null, detail: 'where the search stopped' }] : [] };
}

const tooNarrow = (d: Portal, f: Footprint): Witness => ({ kind: 'portal', ids: [d.id], at: portalCentre(d), clearanceM: portalWidth(d) / 2 - f.diameterM / 2, detail: `${portalWidth(d).toFixed(3)} m between jambs, ${need(f).toFixed(3)} m needed` });
/** The tight place, and for a portal that is too narrow its exact figures. */
function blockedAt(scene: RouteScene, p: Extract<Plan, { result: 'proven-blocked' }>, f: Footprint): Witness[] {
  const narrow = scene.portals.filter((d) => portalWidth(d) < need(f)).map((d) => ({ d, at: portalCentre(d) }))
    .filter(({ at, d }) => Math.hypot(at[0] - p.at[0], at[1] - p.at[1]) <= portalWidth(d) / 2 + need(f)).sort((x, y) => (x.d.id < y.d.id ? -1 : 1));
  return [
    ...narrow.map(({ d }) => tooNarrow(d, f)),
    { kind: 'blocker', ids: p.near, at: p.at, clearanceM: p.limitM - f.diameterM / 2, detail: `every way passes a place with at most this much room; proven on ${p.cellM.toFixed(4)} m cells` },
  ];
}
