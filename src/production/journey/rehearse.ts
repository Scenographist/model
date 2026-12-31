/**
 * One technical rehearsal of the second revision, from the take to the four reports. The cues are replayed, both takes
 * are drawn, and a few numbers are checked against formulas. The same input gives the same record.
 *
 * Every report has two answers. `technical` says what this computer could check. `professional` says whether a person
 * accepted it in their own application. The first never becomes the second, and nothing here can set the second.
 */
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import { sha256 } from '../../evaluation/contracts/check.ts';
import { place, placement } from '../../spatial/geometry/frames.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { frameToTick, replay, tickToFrame, TRACE_SCHEMA, type Command, type Input, type Trace } from '../rehearsal/index.ts';
import { compareKinds, comparisonProfile, renderOffline, SCENE_SCHEMA, sceneDigest, type LinearImage, type OfflineRequest, type OfflineScene, type RenderSettings, type Triple } from '../render/index.ts';
import { oscillation, pointIlluminance } from '../simulation/analytic.ts';
import { refine } from '../simulation/convergence.ts';
import { plan, report, type Claim, type Observation, type Report } from '../simulation/report.ts';
import { integrate, SOLVERS } from '../simulation/solve.ts';
import { q } from '../simulation/units.ts';
import { INDUSTRIES, type Industry, type JourneyScene, type Packet, type Rehearsal, type Take } from './contract.ts';
import { assessTake, type Submission } from './packet.ts';
import { planOf } from './sources.ts';

const TICKS = 48_000, FPS = (s: JourneyScene) => ({ num: s.film.fps, den: 1 });

/** The take's cues as a trace: play, and nothing else. A cancelled cue stays dark. */
export function cueTrace(t: Take, cancel: string | null = null): Trace {
  const s = t.scene, lights = s.things.filter((x) => x.kind === 'fixture'), commands: Command[] = [{ kind: 'authority', authority: 'desk', online: true }, { kind: 'select-authority', authority: 'desk' }, { kind: 'branch', branch: 'main' }, ...(cancel ? [{ kind: 'cancel' as const, cue: cancel }] : []), { kind: 'play' }];
  return {
    schema: TRACE_SCHEMA, id: s.id, evidenceClass: 'synthetic', take: { id: `${s.id}-${s.revision}`, digest: sha256(t.digest) }, ticksPerSecond: TICKS, frameRate: FPS(s), durationTicks: frameToTick(s.film.frames, FPS(s)),
    policy: { rounding: 'nearest', tieBreak: 'tick-order-id', lateTicks: 0, driftTicks: 0, effectDelayTicks: 0 }, targets: lights.map((l) => ({ id: l.id, safe: 'off' })), sources: [], authorities: ['desk'], branches: ['main'], rules: [],
    cues: s.cues.map((c, order) => ({ id: c.id, order, trigger: { type: 'time', at: frameToTick(c.frame, FPS(s)) }, branch: null, target: c.fixture, effect: 'on' })),
    inputs: commands.map((command, i): Input => ({ id: `in-${i + 1}`, seq: i + 1, wallTick: 0, kind: 'command', by: 'desk', command })),
  };
}
export interface CueRecord { readonly digest: string; readonly ran: Rehearsal['ran']; readonly repeats: boolean; readonly survivesRestart: boolean; readonly cancelled: readonly string[] }
/** Runs the cues, runs them again, stops exactly on every cue and goes on from the checkpoint, and cancels each one. */
export function rehearseCues(t: Take): CueRecord {
  const trace = cueTrace(t), end = trace.durationTicks + 1, whole = replay(trace, { through: end });
  const effects = (r: ReturnType<typeof replay>) => r.state.log.flatMap((e) => (e.layer === 'effect' ? [e] : []));
  const survives = t.scene.cues.every((c) => { const half = replay(trace, { through: frameToTick(c.frame, FPS(t.scene)) }); return replay(trace, { through: end, from: half.checkpoint }).logDigest === whole.logDigest; });
  const silent = t.scene.cues.filter((c) => { const ran = effects(replay(cueTrace(t, c.id), { through: end })).map((e) => e.cue); return !ran.includes(c.id) && ran.length === t.scene.cues.length - 1; });
  return { digest: whole.logDigest, ran: effects(whole).map((e) => ({ cue: e.cue, frame: tickToFrame(e.projectTick, FPS(t.scene)) })), repeats: replay(trace, { through: end }).logDigest === whole.logDigest, survivesRestart: survives, cancelled: silent.map((c) => c.id) };
}

/** What the take does not say and the picture needs. It is part of the record. */
export interface Look { readonly candela: number; readonly floor: Triple; readonly solids: Triple }
/** The film camera's view at one frame: the floor, everything solid, and the lights that the cues have switched on, shining all round. */
export function stillScene(t: Take, frame: number, look: Look): OfflineScene {
  const s = t.scene, cam = s.things.find((x) => x.id === s.film.cuts.find((c) => frame >= c.start && frame < c.end)?.camera);
  if (!cam?.lens) throw new Refusal('NO_CAMERA', `no cut covers frame ${frame}`);
  const [w, , d] = s.room, positions = (outline: readonly (readonly [number, number])[], y0: number, y1: number): Triple[] => [y0, y1].flatMap((y) => outline.map(([x, z]): Triple => [x, y, z]));
  const box: Triple[] = [[0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6], ...[0, 1, 2, 3].flatMap((i): Triple[] => { const j = (i + 1) % 4; return [[i, i + 4, j], [j, i + 4, j + 4]]; })];
  const on = new Set(replay(cueTrace(t), { through: frameToTick(frame, FPS(s)) + 1 }).state.log.flatMap((e) => (e.layer === 'effect' ? [e.target] : [])));
  const tidy = (id: string) => id.replaceAll(':', '-'), forward = place([0, 0, -1], placement(cam.position, cam.rotation));
  const plain = (id: string, color: Triple) => ({ id, kind: 'matte' as const, color, roughness: 1, metallic: 0, texture: null, opacity: 1 });
  return {
    schema: SCENE_SCHEMA, id: tidy(s.id), revision: s.revision,
    camera: { id: cam.id, revision: 1, position: [...cam.position], target: [...forward], verticalFovDeg: (360 / Math.PI) * Math.atan(cam.lens.gateMm[1] / 2 / cam.lens.focalMm), near: 0.05, far: null },
    objects: [
      { id: 'floor', material: 'floor', positions: [[0, 0, 0], [0, 0, d], [w, 0, d], [w, 0, 0]], triangles: [[0, 1, 2], [0, 2, 3]], uvs: null },
      ...planOf(s).solids.map((x) => ({ id: tidy(x.id), material: 'solids', positions: positions(x.outline as [number, number][], x.base!, x.top!), triangles: box, uvs: null })),
    ],
    materials: [plain('floor', look.floor), plain('solids', look.solids)],
    lights: s.things.filter((x) => x.kind === 'fixture' && on.has(x.id)).map((x) => ({ id: x.id, kind: 'point', position: [...x.position], target: null, color: [1, 1, 1], intensity: look.candela, coneDeg: null, softness: null })),
    assets: [], background: [0, 0, 0], ambient: [0, 0, 0],
  };
}

/** Points on the floor to measure, in metres. Each has to be in view, away from edges and in no shadow. */
export interface Rendering extends Pick<OfflineRequest, 'python' | 'isolation' | 'timeoutMs'> { readonly settings: RenderSettings; readonly frame: number; readonly points: readonly (readonly [number, number])[] }
export interface Pictures {
  readonly frame: number; readonly renderer: string; readonly isolation: string; readonly settings: RenderSettings;
  readonly a: { readonly scene: string; readonly linear: string }; readonly b: { readonly scene: string; readonly linear: string };
  /** Drawn a second time: every value the same. */
  readonly repeats: boolean;
  /** Objects that show another shape or place in B than in A. */
  readonly moved: readonly string[];
  readonly luxAt: readonly number[];
}
async function draw(a: Take, b: Take, r: Rendering, look: Look): Promise<Pictures> {
  const one = async (t: Take, id: string) => { const scene = stillScene(t, r.frame, look); return renderOffline({ id, scene, expected: { revision: scene.revision, digest: sceneDigest(scene) }, settings: r.settings, assets: new Map(), python: r.python, timeoutMs: r.timeoutMs, isolation: r.isolation }); };
  const [first, second, again] = [await one(a, 'take-a'), await one(b, 'take-b'), await one(b, 'take-b')], image = second.render.image, kinds = compareKinds(first.render.image, image, comparisonProfile('offline-still-cpu'));
  return {
    frame: r.frame, renderer: `${second.receipt.renderer.name} ${second.receipt.renderer.version}`, isolation: r.isolation, settings: r.settings,
    a: { scene: first.receipt.scene, linear: first.receipt.linear }, b: { scene: second.receipt.scene, linear: second.receipt.linear }, repeats: again.receipt.linear === second.receipt.linear && again.receipt.picture === second.receipt.picture,
    moved: [...new Set(kinds.geometry.findings.map((f) => f.at))].sort(), luxAt: r.points.map((p) => luxOf(image, stillScene(b, r.frame, look), p, look)),
  };
}
/** The light on a floor point as the picture shows it, from the four pixels around it. A matte surface sends out E·colour/π. */
function luxOf(image: LinearImage, s: OfflineScene, [x, z]: readonly [number, number], look: Look): number {
  const c = s.camera, sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a: P3): P3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; }, cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const f = unit(sub(c.target, c.position)), right = unit(cross(f, [0, 1, 0])), up = cross(right, f), d = sub([x, 0, z], c.position), depth = dot(d, f), k = image.height / 2 / Math.tan((c.verticalFovDeg * Math.PI) / 360);
  const px = image.width / 2 + (k * dot(d, right)) / depth - 0.5, py = image.height / 2 - (k * dot(d, up)) / depth - 0.5, i = Math.floor(px), j = Math.floor(py);
  if (!(depth > 0) || i < 1 || j < 1 || i + 2 >= image.width || j + 2 >= image.height) throw new Refusal('POINT_NOT_SEEN', `${x}, ${z} is outside the picture`);
  const at = (u: number, v: number) => { const n = v * image.width + u; if (image.objects[image.ids[n]!] !== 'floor') throw new Refusal('POINT_NOT_SEEN', `something stands before ${x}, ${z}`); return image.linear[n * 3]!; };
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  return (mix(mix(at(i, j), at(i + 1, j), px - i), mix(at(i, j + 1), at(i + 1, j + 1), px - i), py - j) * Math.PI) / look.floor[0];
}

/** Claims and tolerances, fixed before anything is drawn. */
function claims(b: Take, r: Pick<Rendering, 'frame' | 'points'>, look: Look, renderer: string): Claim[] {
  const lights = stillScene(b, r.frame, look).lights, common = { convention: 'SI, y up' };
  return [
    ...r.points.map(([x, z]): Claim => ({ ...common, id: `floor-${x}-${z}`, statement: `light on the floor at ${x}, ${z}`, unit: 'lx', boundary: 'no light from walls or floor', assumptions: ['each light is a point that shines evenly', `${look.candela} cd, which the take does not state`, 'nothing in the way'], solver: { name: renderer, version: 'see the picture', step: null, horizon: null, seed: null }, reference: 'E = I·cosθ / r²',
      expected: lights.reduce((sum, l) => sum + pointIlluminance(q(l.intensity, 'cd'), l.position, [x, 0, z], [0, 1, 0]), 0), tolerance: 0.01 * lights.reduce((sum, l) => sum + pointIlluminance(q(l.intensity, 'cd'), l.position, [x, 0, z], [0, 1, 0]), 0) })),
    { ...common, id: 'spring', statement: 'where a spring of 2 rad/s is after 2 s', unit: 'm', boundary: 'nothing dampens it', assumptions: ['x″ = −ω²x'], solver: { name: 'velocity-verlet', version: '1', step: 1 / 400, horizon: 2, seed: null }, expected: oscillation({ x: 1, v: 0 }, 2, 2).x, reference: 'cos ωt', tolerance: 1e-5 },
  ];
}
function numbers(b: Take, r: Pick<Rendering, 'frame' | 'points'>, look: Look, pictures: Pictures | null): Report {
  const p = plan(claims(b, r, look, 'Blender Cycles')), steps = [1 / 100, 1 / 200, 1 / 400], end = oscillation({ x: 1, v: 0 }, 2, 2), runs = steps.map((h) => { const s = integrate(SOLVERS['velocity-verlet']!.step, (x) => -4 * x, { x: 1, v: 0 }, 2, h); return [s.x, s.v]; });
  const observed: Record<string, Observation> = {
    spring: { value: runs[2]![0]!, convergence: refine({ solver: 'velocity-verlet', expectedOrder: 2, steps, results: runs, reference: { value: [end.x, end.v], source: 'closed-form', by: 'cos ωt' }, tolerance: 1e-4 }) },
  };
  r.points.forEach(([x, z], i) => { if (pictures) observed[`floor-${x}-${z}`] = { value: pictures.luxAt[i]! }; });
  return report(p, p.digest, observed);
}

export type Technical = 'passed' | 'failed' | 'incomplete';
export interface Profile {
  readonly technical: { readonly state: Technical; readonly missing: readonly string[]; readonly failed: readonly string[] };
  /** Only a named person can change this, in the packet of an observed run. A rehearsal is always blocked. */
  readonly professional: { readonly state: 'blocked'; readonly needs: readonly string[] };
  readonly report: string;
}
export interface HandoffRecord {
  readonly schema: 'sceno.model.handoff-rehearsal/v1';
  readonly evidence: 'synthetic';
  readonly from: string; readonly to: string; readonly change: readonly string[]; readonly look: Look;
  readonly cues: CueRecord; readonly pictures: Pictures | null; readonly numbers: Report; readonly packet: { readonly decision: Packet['decision']; readonly effort: Packet['effort'] };
  readonly profiles: Readonly<Record<Industry, Profile>>;
  readonly notice: string;
  readonly digest: string;
}
export type HandoffInput = Omit<Submission, 'kind' | 'evidenceB'> & { readonly control: Submission['evidenceB']['control']; readonly look: Look; readonly view: Pick<Rendering, 'frame' | 'points'>; readonly renderer: Pick<Rendering, 'python' | 'isolation' | 'timeoutMs' | 'settings'> | null };

export async function rehearseHandoff(q: HandoffInput): Promise<HandoffRecord> {
  const { control, look, view, renderer, ...rest } = q, cues = rehearseCues(q.b);
  // The cues that the packet judges are those that were replayed here, and not a list that somebody typed.
  // Also for take A, whose result is kept where nothing that the cues read has changed.
  const packet = assessTake({ ...rest, evidenceA: { ...rest.evidenceA, rehearsal: { take: q.a.digest, evidence: 'simulated', ran: rehearseCues(q.a).ran } }, kind: 'rehearsal', evidenceB: { rehearsal: { take: q.b.digest, evidence: 'simulated', ran: cues.ran }, control } });
  const pictures = renderer ? await draw(q.a, q.b, { ...view, ...renderer }, look) : null, sums = numbers(q.b, view, look, pictures);
  // Only what was approved may look different, and it has to: else the picture is of another take.
  const all = [...q.a.scene.things, ...q.b.scene.things], changed = [...new Set(packet.change.filter((x) => x.startsWith('things.')).map((x) => x.split('.')[1]!))].map((id) => all.find((t) => t.id === id)).filter((t) => t !== undefined);
  // An opening is seen in its wall, and a wall is drawn in pieces.
  const named = changed.flatMap((t) => (t.kind === 'opening' ? [t.parent!] : [t.id])), sees = (id: string, at: string) => at === id || at.startsWith(`${id}-`);
  const hidden = !pictures ? [] : changed.filter((t) => (t.kind === 'fixture' || t.kind === 'camera' ? pictures.a.linear === pictures.b.linear : !pictures.moved.some((x) => sees(t.kind === 'opening' ? t.parent! : t.id, x)))).map((t) => t.id);
  // Another camera, or another cut, moves everything in the picture.
  const everything = changed.some((t) => t.kind === 'camera') || packet.change.some((x) => x.startsWith('film'));
  const wrong = !pictures ? [] : [...(pictures.repeats ? [] : ['the picture does not repeat']), ...pictures.moved.filter((x) => !everything && x !== 'floor' && !named.some((n) => sees(n, x))).map((x) => `${x} looks different, and nobody approved that`)];
  const written = (rest.b.scene.cues.length === cues.ran.length) && rest.b.scene.cues.every((c) => cues.ran.some((r) => r.cue === c.id && r.frame === c.frame));
  // It may be out of view. Either way this picture proves nothing about it.
  const unseen = pictures ? hidden.map((x) => `the picture does not show that ${x} changed`) : ['no picture was drawn'];
  const cueFaults = [...(written ? [] : ['the cues did not run as written']), ...(cues.repeats ? [] : ['the cues do not repeat']), ...(cues.survivesRestart ? [] : ['a restart changes the cues']), ...(cues.cancelled.length === q.b.scene.cues.length ? [] : ['a cancelled cue ran'])], lux = sums.rows.filter((r) => r.id.startsWith('floor-'));
  /** What each profile needs besides its own report. */
  const extra: Record<Industry, { failed: string[]; missing: string[] }> = {
    games: { failed: [...wrong, ...sums.rows.filter((r) => r.id === 'spring' && r.status === 'fail').map((r) => `${r.id}: ${r.why}`)], missing: unseen }, film: { failed: [...wrong, ...cueFaults], missing: unseen },
    stage: { failed: [...cueFaults, ...lux.filter((r) => r.status === 'fail').map((r) => `${r.id}: ${r.why}`)], missing: [...(pictures ? [] : ['no picture was drawn']), ...(lux.length ? [] : ['no point on the floor was measured']), ...lux.filter((r) => r.status === 'not-run').map((r) => `${r.id}: ${r.why}`)] },
    architecture: { failed: [], missing: [] },
  };
  const profile = (i: Industry): Profile => {
    const r = packet.reports[i], person = (x: string) => /^(review|rights): /.test(x), checks = r.checks.filter((c) => c.status === 'fail').map((c) => `${c.id}: ${c.detail}`);
    // By the state that the report gives each stage. Only a run that nobody made waits for a person. One that failed has failed.
    const stage = (state: string, of: readonly string[]) => { const heads = r.receivers.flatMap((x) => Object.entries(x.stages).flatMap(([k, v]) => (v === state && of.includes(k) ? [`${x.format} ${k}: `] : []))); return (x: string) => heads.some((h) => x.startsWith(h)); };
    const application = stage('NOT_RUN', ['imported', 'semantics', 'roundTrip']), broken = stage('FAIL', ['produced', 'parsed', 'imported', 'semantics', 'roundTrip']);
    const artifactFailures = r.receivers.flatMap(({ format, artifact }) => [
      ...(artifact?.state === 'FAIL' ? [`${format} artifact: ${artifact.reason}`] : []),
      ...r.reasons.filter((r) => r.startsWith(`${format} `) && r.endsWith('readback has a different or missing input manifest')),
    ]);
    const failed = [...new Set([...checks, ...r.reasons.filter(broken), ...artifactFailures, ...r.losses.mandatory, ...extra[i].failed])], missing = [...new Set([...r.reasons.filter((x) => !person(x) && !application(x) && !failed.includes(x)), ...extra[i].missing])];
    const needs = [...packet.nextEvidence.filter((x) => x.startsWith(`${i}: `)).map((x) => x.slice(i.length + 2)), ...r.reasons.filter((x) => person(x) || application(x)), 'the evidence of a run on a real project, with a decision by a named person'];
    return { technical: { state: failed.length ? 'failed' : missing.length ? 'incomplete' : 'passed', missing, failed }, professional: { state: 'blocked', needs: [...new Set(needs)] }, report: r.digest };
  };
  const body = {
    schema: 'sceno.model.handoff-rehearsal/v1' as const, evidence: 'synthetic' as const, from: packet.from, to: packet.to, change: packet.change, look, cues, pictures, numbers: sums, packet: { decision: packet.decision, effort: packet.effort },
    profiles: Object.fromEntries(INDUSTRIES.map((i) => [i, profile(i)])) as Record<Industry, Profile>, notice: `${packet.notice} A technical pass is a rehearsal. It is no professional acceptance.`,
  };
  return { ...body, digest: digestJson(body) };
}
