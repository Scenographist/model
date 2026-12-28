/** Does the body fit, along a drawn route or by any way at all? */
import type { P2 } from '../geometry/exact.ts';
import { pointSegmentDistance } from '../geometry/polygon.ts';
import { CONTACT_M, type ClaimResult, type Footprint, type Portal, type RouteScene, type Unknown, type Witness } from './contract.ts';
import { couldCarry, portalCentre, portalChain, portalWidth, roomsAt, sharedWall, besideDoor, withoutDoors } from './graph.ts';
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

/**
 * A door that nobody measured can be narrower than it is drawn, or wider. So a yes
 * must hold with it shut, and a no with it open along the whole stretch that its two
 * rooms share, without the parts of walls that stand along it.
 */
const isVague = (p: Portal) => p.provenance === 'unknown';
const shut = (scene: RouteScene): RouteScene => ({ ...scene, portals: scene.portals.filter((p) => !isVague(p)) });
const open = (scene: RouteScene): RouteScene => {
  const portals = scene.portals.map((p) => (isVague(p) ? { ...p, jambs: sharedWall(scene, p) } : p)), wide = portals.filter(isVague).map((p) => p.jambs);
  return { ...scene, solids: scene.solids.flatMap((s) => withoutDoors(s, wide)), portals };
};
const widthUnknown = (p: Portal): Unknown => ({ code: 'UNMEASURED_PORTAL', subject: p.id, detail: 'its width was never measured or authored' });

/** Sweep a drawn route exactly as drawn. */
export function routeClearance(scene: RouteScene, path: readonly P2[], f: Footprint): ClaimResult {
  const s = sweep(path, f, obstacles(scene, f)), vague = scene.portals.filter(isVague), least = vague.length ? sweep(path, f, obstacles(shut(scene), f)) : s, most = vague.length ? sweep(path, f, obstacles(open(scene), f)) : s;
  const base = { claim: 'clearance' as const, assumptions: assumptions(f) };
  const tight = (x: Sweep): Witness[] => (x.bottleneck ? [contactWitness('bottleneck', x.bottleneck, `tightest point of ${pathLength(path).toFixed(3)} m, leg ${x.bottleneck.leg + 1}`)] : []);
  if (most.result === 'blocked') return { ...base, answer: 'no', witnesses: most.blockers.filter((b, i, all) => b.certain && all.findIndex((x) => x.certain && x.id === b.id && x.leg === b.leg) === i).map((b) => contactWitness('blocker', b, `leg ${b.leg + 1} of the route`)), unknowns: [] };
  if (least.result === 'clear') return { ...base, answer: 'yes', witnesses: tight(least), unknowns: [] };
  const flush: Unknown[] = most.result === 'contact' ? most.blockers.filter((b) => b.certain).map((b) => ({ code: 'FLUSH_CONTACT', subject: b.id, detail: 'the body touches it exactly, so neither answer is safe' })) : [];
  const near = vague.filter((p) => { const stretch = sharedWall(scene, p); return sweep(path, f, [{ id: p.id, points: stretch, certain: true }, ...scene.solids.filter((x) => besideDoor(x, stretch)).map((x) => ({ id: x.id, points: x.outline, certain: true }))]).result !== 'clear'; }).map(widthUnknown);
  return { ...base, answer: 'unknown', witnesses: tight(s), unknowns: [...flush, ...heightUnknowns(s), ...near] };
}

export interface WayResult extends ClaimResult { /** The path that was swept, for a yes. */ readonly path: readonly P2[] | null }

/** Is there any way from one point to another? */
export function wayClearance(scene: RouteScene, from: P2, to: P2, f: Footprint, maxCells?: number): WayResult {
  const base = { claim: 'clearance' as const, assumptions: assumptions(f), path: null };
  const a = roomsAt(scene, from), b = roomsAt(scene, to), all = obstacles(open(scene), f);
  for (const [name, at] of [['start', from], ['end', to]] as const) {
    const s = sweep([at], f, all);
    if (s.result === 'blocked') return { ...base, answer: 'no', unknowns: [], witnesses: s.blockers.filter((x) => x.certain).map((x) => contactWitness('blocker', x, `the body does not fit at the ${name}`)) };
  }
  if (!portalChain(scene.portals, a, b)) return { ...base, answer: 'no', unknowns: [], witnesses: [{ kind: 'missing-link', ids: [...a, ...b], at: null, clearanceM: null, detail: 'no chain of portals joins the two' }] };
  // Exact, and needs no grid: a disc crossing a portal narrower than itself overlaps what stands beside it. That is the jamb, unless another portal goes on there.
  const beside = (p: Portal) => Math.max(...p.jambs.map((j) => Math.min(Infinity, ...all.flatMap((o) => (o.id.startsWith('boundary:') && o.points.length === 2 ? [pointSegmentDistance(j, o.points[0]!, o.points[1]!)] : [])))));
  const narrow = scene.portals.filter((p) => p.provenance !== 'unknown' && portalWidth(p) + 2 * beside(p) < need(f) - CONTACT_M);
  if (narrow.length && !portalChain(scene.portals.filter((p) => !narrow.includes(p)), a, b))
    return { ...base, answer: 'no', unknowns: [], witnesses: narrow.filter((p) => couldCarry(scene.portals, p, a, b)).map((p) => tooNarrow(p, f)) };
  const measuredOnly = shut(scene);
  const attempt = (s: RouteScene, around: readonly Obstacle[]): Plan => plan(s, from, to, f, around, maxCells);
  const sure = attempt(measuredOnly, obstacles(measuredOnly, f));
  if (sure.result === 'path') {
    const c = sure.sweep.bottleneck;
    return { ...base, answer: 'yes', unknowns: [], path: sure.path, witnesses: c ? [contactWitness('bottleneck', c, `tightest point of the ${pathLength(sure.path).toFixed(3)} m path found; a wider one may exist`)] : [] };
  }
  const unknowns: Unknown[] = [], uncertain = all.filter((o) => !o.certain).map((o) => o.id), vague = scene.portals.filter(isVague);
  // A no must hold with every doubtful solid removed and every unmeasured door open.
  const certain = uncertain.length ? attempt(measuredOnly, obstacles(measuredOnly, f).filter((o) => o.certain)) : sure;
  if (certain.result === 'proven-blocked') {
    const opened = (doors: readonly Portal[]) => { const s = open({ ...scene, portals: scene.portals.filter((p) => !isVague(p) || doors.includes(p)) }); return attempt(s, obstacles(s, f).filter((o) => o.certain)); };
    const still = vague.length ? opened(vague) : certain;
    if (still.result === 'proven-blocked') return { ...base, answer: 'no', unknowns: [], witnesses: blockedAt(measuredOnly, still, f) };
    // The doors that could each make the difference. When it takes several, all are named.
    const alone = vague.length > 1 ? vague.filter((p) => opened([p]).result !== 'proven-blocked') : vague;
    unknowns.push(...(alone.length ? alone : vague).map(widthUnknown));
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
