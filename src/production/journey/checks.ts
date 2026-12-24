/**
 * The checks each industry runs on the design itself. Every check names the
 * part of the take that it reads. If that part is the same in A and B, A's result still holds.
 */
import { digestJson } from '../../core/digest.ts';
import { containment } from '../../spatial/geometry/polygon.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { RouteError, assess } from '../../spatial/routes/index.ts';
import { framing } from '../../spatial/routes/framing.ts';
import { visibility } from '../../spatial/routes/visibility.ts';
import { toMap } from '../cad/ifc.ts';
import type { CheckResult, Industry, JourneyScene, Rehearsal, Status, Take } from './contract.ts';
import { cornersOf, planOf } from './sources.ts';

export interface Context {
  readonly rehearsal: Rehearsal | null;
  /** Surveyed positions: scene point to map point, metres. */
  readonly control: readonly { readonly id: string; readonly at: P3; readonly map: P3 }[];
}
interface Check { readonly id: string; readonly industry: Industry; readonly reads: (s: JourneyScene) => unknown; readonly run: (s: JourneyScene, c: Context) => readonly [Status, string] }
const kinds = (s: JourneyScene, ...k: string[]) => s.things.filter((t) => k.includes(t.kind)), pass = (d: string) => ['pass', d] as const, fail = (d: string) => ['fail', d] as const;
const shape = (s: JourneyScene) => kinds(s, 'box', 'wall', 'opening').map(({ id, position, rotation, size, parent }) => ({ id, position, rotation, size, parent }));
const rig = (s: JourneyScene) => kinds(s, 'fixture').map(({ id, position, rotation, light }) => ({ id, position, rotation, light }));
const inRoom = (s: JourneyScene, p: P3) => p.every((x, k) => x >= 0 && x <= s.room[k]!);

export const CHECKS: readonly Check[] = [
  { id: 'games.collision', industry: 'games', reads: shape, run: (s) => {
    const plan = planOf(s), hits: string[] = [];
    plan.solids.forEach((a, i) => plan.solids.slice(i + 1).forEach((b) => { if (a.role === 'wall' && b.role === 'wall') return; const r = containment(a.outline, b.outline); if (r !== 'disjoint' && r !== 'touching-outside' && a.base! < b.top! && b.base! < a.top!) hits.push(`${a.id} and ${b.id}`); }));
    const out = kinds(s, 'box').filter((t) => !cornersOf(t).every((c) => inRoom(s, c.map((x) => Math.round(x * 1e9) / 1e9) as unknown as P3)));
    return hits.length || out.length ? fail([...hits.map((h) => `${h} overlap`), ...out.map((t) => `${t.id} is outside the room`)].join('; ')) : pass('no solids overlap');
  } },
  { id: 'games.walk', industry: 'games', reads: (s) => [shape(s), s.walk, s.room], run: (s) => {
    const r = assess(planOf(s), { revision: s.revision, travel: { from: s.walk.from, to: s.walk.to, footprint: s.walk.body } }).claims.find((c) => c.claim === 'clearance')!;
    return r.answer === 'yes' ? pass(r.witnesses[0]?.detail ?? 'a way was found') : r.answer === 'no' ? fail(r.witnesses[0]?.detail ?? 'no way through') : ['not-run', r.unknowns.map((u) => u.detail).join('; ')];
  } },
  { id: 'film.framing', industry: 'film', reads: (s) => [shape(s), kinds(s, 'camera').map(({ id, position, rotation, lens }) => ({ id, position, rotation, lens }))], run: (s) => {
    const bad = kinds(s, 'camera').flatMap((c) => {
      const t = s.things.find((x) => x.id === c.lens!.target);
      if (!t) return [`${c.id}: its subject ${c.lens!.target} is gone`];
      // The four corners of the subject's face towards the camera, and its middle.
      const near = [...cornersOf(t)].sort((a, b) => Math.hypot(...a.map((x, k) => x - c.position[k]!)) - Math.hypot(...b.map((x, k) => x - c.position[k]!))).slice(0, 4), f = framing({ id: c.id, position: c.position, rotation: c.rotation, gateMm: c.lens!.gateMm, focalMm: c.lens!.focalMm }, { id: t.id, points: near });
      const v = visibility(planOf(s), { eye: c.position, target: { id: t.id, points: near } });
      return [...(f.answer === 'yes' ? [] : [`${c.id}: ${t.id} is not wholly in frame (${f.answer})`]), ...(v.answer === 'yes' ? [] : [`${c.id}: ${t.id} is not wholly in sight (${v.witnesses.map((w) => w.ids.join()).join() || v.answer})`])];
    });
    return bad.length ? fail(bad.join('; ')) : pass('every subject is in frame and in sight');
  } },
  { id: 'film.cuts', industry: 'film', reads: (s) => [s.film, kinds(s, 'camera').map((c) => c.id)], run: (s) => {
    const { cuts, frames, fps } = s.film, bad: string[] = [];
    if (!Number.isInteger(frames) || frames < 1 || !(fps > 0)) bad.push('the length or rate is not usable');
    cuts.forEach((c, i) => { const from = i ? cuts[i - 1]!.end : 0; if (!Number.isInteger(c.start) || !Number.isInteger(c.end) || c.end <= c.start) bad.push(`${c.id} has no whole frames`); if (c.start !== from) bad.push(`${c.id} starts at ${c.start}, not ${from}`); if (!s.things.some((t) => t.kind === 'camera' && t.id === c.camera)) bad.push(`${c.id} uses ${c.camera}, which is not there`); });
    if (cuts.at(-1)?.end !== frames) bad.push(`the cuts end at ${cuts.at(-1)?.end ?? 0}, not ${frames}`);
    return bad.length ? fail(bad.join('; ')) : pass(`${cuts.length} cuts cover ${frames} frames`);
  } },
  { id: 'stage.bounds', industry: 'stage', reads: (s) => [rig(s), s.room], run: (s) => {
    const bad = kinds(s, 'fixture').flatMap((t) => [...(inRoom(s, t.position) ? [] : [`${t.id} hangs outside the room`]), ...(inRoom(s, t.light!.focus) ? [] : [`${t.id} is focused outside the room`])]);
    return bad.length ? fail(bad.join('; ')) : pass('every light and focus is inside the room');
  } },
  { id: 'stage.patch', industry: 'stage', reads: (s) => kinds(s, 'fixture').map((t) => [t.id, t.light!.patch]), run: (s) => {
    const slots = new Map<string, string>(), bad: string[] = [];
    for (const t of kinds(s, 'fixture')) { const p = t.light!.patch, n = p.footprint; if (n === null) return ['not-run', `${t.id} has no known channel count`]; if (p.address < 1 || p.address + n - 1 > 512) bad.push(`${t.id} runs past its universe`); for (let k = p.address; k < p.address + n; k++) { const key = `${p.universe}.${k}`; if (slots.has(key)) { bad.push(`${t.id} and ${slots.get(key)} share ${key}`); break; } slots.set(key, t.id); } }
    return bad.length ? fail(bad.join('; ')) : pass('no shared channels');
  } },
  { id: 'stage.rehearsal', industry: 'stage', reads: (s) => [rig(s), s.cues, s.film.frames, s.film.fps], run: (s, { rehearsal }) => {
    const bad = s.cues.flatMap((c, i) => [...(s.things.some((t) => t.kind === 'fixture' && t.id === c.fixture) ? [] : [`${c.id} uses ${c.fixture}, which is not there`]), ...(Number.isInteger(c.frame) && c.frame >= (s.cues[i - 1]?.frame ?? 0) && c.frame < s.film.frames ? [] : [`${c.id} is out of order or outside the piece`])]);
    if (bad.length) return fail(bad.join('; '));
    if (!rehearsal) return ['not-run', 'no rehearsal'];
    const wrong = s.cues.filter((c, i) => rehearsal.ran[i]?.cue !== c.id || rehearsal.ran[i]?.frame !== c.frame).map((c) => c.id);
    return wrong.length || rehearsal.ran.length !== s.cues.length ? fail(`${wrong.join(', ') || 'extra cues'} did not run as written`) : pass(`${s.cues.length} cues ran on their frames, ${rehearsal.evidence}`);
  } },
  { id: 'architecture.opening', industry: 'architecture', reads: (s) => kinds(s, 'wall', 'opening').map(({ id, parent, position, rotation, size }) => ({ id, parent, position, rotation, size })), run: (s) => {
    const bad = kinds(s, 'opening').flatMap((o) => { const w = s.things.find((t) => t.id === o.parent && t.kind === 'wall'); if (!w) return [`${o.id} is not in a wall`]; const inside = [0, 1].every((k) => Math.abs(o.position[k]! - w.position[k]!) + o.size[k]! / 2 <= w.size[k]! / 2 + 1e-9), through = Math.abs(o.position[2] - w.position[2]) + w.size[2] / 2 <= o.size[2] / 2 + 1e-9; return [...(inside ? [] : [`${o.id} runs past ${w.id}`]), ...(through ? [] : [`${o.id} does not go through ${w.id}`])]; });
    return bad.length ? fail(bad.join('; ')) : pass('every opening goes through its wall');
  } },
  { id: 'architecture.site', industry: 'architecture', reads: (s) => s.site, run: (s, { control }) => {
    if (!control.length) return ['not-run', 'no surveyed point'];
    // The scene's (x, y, z) is (x, −z, y) in the building's own axes.
    const off = control.map((c) => { const m = toMap(s.site, [c.at[0], -c.at[2], c.at[1]]); return [c.id, Math.hypot(...m.map((x, k) => x - c.map[k]!))] as const; }), bad = off.filter(([, d]) => !(d <= 0.001));
    return bad.length ? fail(bad.map(([id, d]) => `${id} is ${d.toFixed(4)} m off`).join('; ')) : pass(`${control.length} surveyed points agree within 1 mm`);
  } },
];
/** A design that cannot be read as a plan, such as a door past the end of its wall, leaves the checks that need one not run. */
export function runOne(c: Check, s: JourneyScene, e: Context): readonly [Status, string] {
  try { return c.run(s, e); } catch (x) { if (x instanceof RouteError) return ['not-run', x.message]; throw x; }
}
/** The evidence for take B: run again where something it reads has changed, kept from A where nothing has. */
export function runChecks(a: Take, b: Take, was: Context, now: Context): (CheckResult & { industry: Industry })[] {
  return CHECKS.map((c) => {
    const same = digestJson(c.reads(a.scene)) === digestJson(c.reads(b.scene)), [status, detail] = same ? runOne(c, a.scene, was) : runOne(c, b.scene, now);
    // A rehearsal of A says nothing about a rig that has changed, and one of neither take says nothing at all.
    const r = same ? was.rehearsal : now.rehearsal, stale = c.id === 'stage.rehearsal' && r !== null && r.take !== (same ? a : b).digest;
    return { id: c.id, industry: c.industry, from: same ? 'retained-from-A' : 'run-on-B', ...(stale ? { status: 'not-run' as const, detail: 'the rehearsal was of another take' } : { status, detail }) };
  });
}
