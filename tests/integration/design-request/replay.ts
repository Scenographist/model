// Runs the frozen request of contracts/testing/design-request.v1.json through every process, and says what it saw.
// scripts/replay-design-request.mjs is the command. A report is evidence about one commit and qualifies nothing.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { digestJson } from '../../../src/core/digest.ts';
import { git } from '../../../src/product/git.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { plannerDigest } from '../../../src/native-operations/planner.ts';
import type { MoveOp } from '../../../src/service/edit-planner.ts';
import { content, Desk, Host, message, type Outcome, type Programs, type Shown } from './desk.ts';
import { fixture, FIXTURE_FILE, gallery, type GalleryScene } from './gallery.ts';
import { judgeEdit, type Outcome as SceneOutcome, outcomeProblems, sameScene } from './outcome.ts';
import { SOLVER_OBSERVER } from './process-memory.ts';
import { hasRail, rail, refusesImageBeforeDispatch, type Rail } from './rail.ts';
import { installed, NOT_INSTALLED } from '../../service/client-modules.ts';

export const REPORT = 'sceno.model.design-replay/v1';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const need: (ok: unknown, what: string) => asserts ok = (ok, what) => { if (!ok) throw new Error(what); };
const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
const codeOf = (o: Outcome): string => ('shown' in o ? 'a preview' : o.code);

export type Kind = 'real process' | 'real code' | 'fixture' | 'unavailable' | 'blocked';
export interface Boundary { readonly part: string; readonly kind: Kind; readonly about: string }
export interface CaseResult { readonly id: string; readonly at: string; readonly code: string; readonly previews: number; readonly asked: number }
export interface Broken { readonly place: string; readonly asked: number; readonly then: string; readonly askedAfter: number; readonly newRequest: string }
export interface Verified {
  readonly candidateId: string; readonly ops: Shown['ops']; readonly plan: string; readonly context: string; readonly link: Shown['link']; readonly to: unknown; readonly gapM: number; readonly slideM: number;
  readonly content: { readonly before: string; readonly cancelled: string; readonly applied: string; readonly undone: string }; readonly revisions: readonly number[];
}
export interface Run {
  readonly run: number; readonly verified: Verified; readonly cases: readonly CaseResult[];
  /** What the scene is worth afterwards, said by a judge that knows only the request. */ readonly outcome: SceneOutcome; /** Null where the product has no client of the service. */ readonly rail: Rail | null;
  readonly again: { readonly asked: number; readonly sameBytes: boolean };
  readonly trip: { readonly native: string; readonly after: string; readonly reason: string | null; readonly sameEdit: boolean }; readonly defaults: readonly string[];
  /** Questions to the planner, and requests that were sent, over all of this run. */ readonly planner: { readonly asked: number; readonly requests: number; readonly most: number };
}
export interface Spread { readonly samples: number; readonly p50Ms: number; readonly p95Ms: number; readonly mostMs: number }
export interface Report {
  readonly schema: typeof REPORT; readonly at: string; readonly offline: true; readonly qualifies: false;
  readonly model: { readonly commit: string; readonly clean: boolean }; readonly product: { readonly run: 'pinned' | 'candidate'; readonly commit: string };
  readonly inputs: Readonly<Record<string, string>>; readonly machine: { readonly cpu: string; readonly cores: number; readonly node: string; readonly python: string };
  readonly boundaries: readonly Boundary[]; readonly runs: readonly Run[]; readonly interruptions: { readonly seed: string; readonly rounds: readonly Broken[] };
  readonly imageRefusedBeforeDispatch: boolean | null;
  readonly measured: { readonly cold: Spread; readonly warm: Spread; readonly bytes: { readonly request: number; readonly reply: number }; readonly plannerQuestions: { readonly asked: number; readonly previews: number }; readonly peakBytes: Readonly<Record<string, number | null>>; readonly memorySamples: Readonly<Record<string, number>> };
}

/** The digests that a report stands for. Any other byte and it says nothing any more. */
export function inputs(programs: Programs): Record<string, string> {
  return { ...Object.fromEntries([FIXTURE_FILE, ...fixture.locks].map((f) => [f, hash(`${root}${f}`)])), 'sceno-native': hash(programs.program), 'planner in Python': plannerDigest(programs.python, root), 'solver RSS observer': hash(SOLVER_OBSERVER) };
}
const gitSays = (...args: string[]): string => { const r = git(root, args); need(r.status === 0, `git ${args[0]}`); return r.stdout.toString('utf8').trim(); };
export const modelCommit = (): Report['model'] => ({ commit: gitSays('rev-parse', 'HEAD'), clean: gitSays('status', '--porcelain') === '' });

const spread = (all: readonly number[]): Spread => {
  const s = [...all].sort((a, b) => a - b), at = (q: number): number => Math.round(s[Math.max(0, Math.ceil(q * s.length) - 1)]! * 10) / 10;
  return { samples: s.length, p50Ms: at(0.5), p95Ms: at(0.95), mostMs: at(1) };
};
async function withHost<T>(programs: Programs, use: (host: Host) => Promise<T>): Promise<T> { const host = new Host(programs); try { return await use(host); } finally { await host.remove(); } }

/** The one request that has to work, and everything that is the same about it each time. */
async function verified(host: Host, desk: Desk): Promise<Verified> {
  const { outcome, sent } = await desk.ask(host);
  need('shown' in outcome, `no preview: ${codeOf(outcome)}`);
  const { shown } = outcome, { expected, scene: at } = fixture, seen = host.observed(sent.requestId), plan = seen.find((s) => s.stage === 'plan'), entries = seen.find((s) => s.stage === 'route')?.entries ?? [];
  const [change, ...rest] = shown.changes, to = change?.after as { x: number; y: number; z: number };
  need(change && !rest.length && change.target === expected.object && change.field === 'position', 'something else changes');
  // Two boxes of one metre that stand straight: the gap is the larger of the two distances, or the one over the corner.
  const dx = Math.max(0, Math.abs(to.x - at.pillar.x) - 1), dz = Math.max(0, Math.abs(to.z - at.pillar.z) - 1), gapM = Math.hypot(dx, dz), slideM = Math.hypot(to.x - at.case.x, to.z - at.case.z);
  need(gapM >= expected.gapM - 1e-6 && to.y === at.case.y && slideM < expected.slideM + expected.toleranceM, `not the edit that was worked out by hand: ${JSON.stringify(to)}`);
  need(plan?.link && digestJson(plan.link) === digestJson(shown.link) && plan.candidate === shown.candidateId, 'the stages speak of different things');
  need(plan.orderedBy === 'as given' && plan.ranked?.decision === 'rank' && plan.ranked.order.join() === shown.candidateId && plan.ranked.contextDigest === plan.context, 'the ranker did not read this context or did not keep this edit');
  need(entries.map((e) => `${e.capability} ${e.stage} ${e.answeredBy} ${e.outcome}`).join() === 'planner.rank shadow present same,layout.confirm shadow present same', `the stages are not those of the repository: ${JSON.stringify(entries)}`);
  const { before, cancelled, applied, undone, revisions, unassessed } = await desk.tryOut(shown);
  need(before === cancelled && before === undone && applied !== before && unassessed !== '', 'cancel or undo did not give the scene back');
  need(content(desk.scene) === before, 'the scene of the product was changed');
  return { candidateId: shown.candidateId, ops: shown.ops, plan: (JSON.parse(JSON.stringify(plan)) as { plan: string }).plan, context: plan.context!, link: shown.link, to, gapM, slideM, content: { before, cancelled, applied, undone }, revisions };
}

const lock = (s: GalleryScene): void => { s.objects.find((o) => o.id === 'case')!['locked'] = true; };
/** Every way in which it must not work. A name here and not in the fixture, or the other way round, ends the run. */
async function refusals(programs: Programs, host: Host): Promise<CaseResult[]> {
  const out: CaseResult[] = [];
  type Act = (d: Desk, h: Host) => Promise<Outcome>;
  const plainly = (over: Parameters<Desk['write']>[0] = {}): Act => async (d, h) => (await d.ask(h, over)).outcome;
  // The request is written, then the world changes, then it is sent.
  const before = (change: (d: Desk) => void): Act => async (d, h) => { const sent = await d.write(); change(d); await d.publish(h); return d.show(sent, await h.send(sent.message)); };
  const after = (change: (d: Desk) => void): Act => async (d, h) => { const sent = await d.write(); await d.publish(h); const reply = await h.send(sent.message); change(d); return d.show(sent, reply); };
  const own = (more: Parameters<Host['start']>[0]): Act => async (d) => withHost(programs, async (h) => { await h.start(more); const o = await plainly()(d, h); asked = h.asked(); return o; });
  let asked: number | null = null;
  const acts: Record<string, Act> = {
    // The case has to move as well. Neither half may get lost, and neither may be applied alone (#342).
    cue: async (d, h) => {
      const cue = { id: 'storm', start: 705_600_000, want: 2 * 705_600_000 }, o = await plainly({ cue })(d, h), [first, ...more] = d.byHand, c = first?.handoff.cues, held = first?.handoff.heldEdit?.body.actions.map((a) => a.op as MoveOp);
      need(first && !more.length && c?.length === 1 && c[0]!.cueId === cue.id && c[0]!.fromTick === cue.start && c[0]!.wishedTicks.join() === String(cue.want) && c[0]!.plannedTick === cue.want && first.handoff.brief === fixture.request.text, 'the wish for the cue did not reach the person');
      need(held?.length === 1 && held[0]!.id === fixture.expected.object, 'the move that belongs to the cue did not reach the person');
      return o;
    },
    'no-dimension': plainly({ metres: null, wish: 3 }), foreign: plainly({ project: 'project-2' }),
    stale: before((d) => { d.scene = gallery(4); }), 'stale-content': before((d) => { d.edit((s) => { s.title = 'Another'; }); }), 'stale-preview': after((d) => { d.scene = gallery(4); }),
    'locked-before': before((d) => { d.edit(lock); }), 'locked-after': after((d) => { d.edit((s) => { lock(s); s.revision++; }); }), 'locked-silently': after((d) => { d.edit(lock); }),
    'rights-changed': before((d) => { d.epoch++; }), 'rights-gone': after((d) => { d.permission = null; }), 'withdrawn-after': after((d) => { d.withdrawn = true; }),
    'withdrawn-before': own({ change: { at: 'read', authority: { withdrawn: true } } }), 'withdrawn-during': own({ change: { at: 'asked', authority: { withdrawn: true } } }),
    'other-id': own({ lie: 'id' }), 'other-place': own({ lie: 'place' }), 'other-object': own({ lie: 'object' }),
    corrupted: async (d, h) => { const sent = await d.write(); await d.publish(h); const reply = (await h.send(sent.message))!; return d.show(sent, { ...reply, body: reply.body.replace('"completed"', '"Completed"') }); },
    'same-message': async (d, h) => { const sent = await d.write(); await d.publish(h); need((await h.send(sent.message))?.status === 200, 'the first of two was not answered'); return d.show(sent, await h.send(sent.message)); },
    cancelled: async (d, h) => { const sent = await d.write(); await d.publish(h); need((await h.send(d.cancellation(sent)))?.status === 200, 'the cancellation was refused'); return d.show(sent, await h.send(sent.message)); },
  };
  need(Object.keys(acts).sort().join() === fixture.cases.map((c) => c.id).sort().join(), 'the cases are not those of the fixture');
  for (const { id } of fixture.cases) {
    const desk = new Desk(), start = host.asked();
    asked = null;
    const o = await acts[id]!(desk, host);
    out.push({ id, at: 'shown' in o ? 'preview' : o.at, code: codeOf(o), previews: desk.previews.length, asked: asked ?? host.asked() - start });
  }
  return out;
}

async function repeated(host: Host): Promise<Run['again']> {
  const { sent, reply } = await new Desk().ask(host), second = await host.send(message(sent.message.body));
  return { asked: host.asked(sent.requestId), sameBytes: reply?.status === 200 && second?.body === reply.body };
}

/** The native check answers for once, under decisions that a test signed. The process ends without a word, and from then on the present path answers. */
async function trip(programs: Programs, expected: Verified): Promise<{ trip: Run['trip']; defaults: string[] }> {
  return withHost(programs, async (host) => {
    const desk = new Desk(), answered = (id: string) => { const r = host.observed(id).find((s) => s.stage === 'route'), e = r?.entries?.find((x) => x.capability === 'layout.confirm'); return { by: e ? `${e.stage} ${e.answeredBy}` : 'native not asked', reason: r?.tripped ?? null }; };
    const one = await host.start({ stages: 'signed' }), first = await desk.ask(host);
    await one.stop('SIGKILL');
    const two = await host.start({ stages: 'signed' }), second = await desk.ask(host);
    await two.stop();
    // Back to the stages of the repository, on the same files.
    await host.start();
    const third = await desk.ask(host), edits = [first, second, third].map(({ outcome: o }) => ('shown' in o ? o.shown.candidateId : o.code));
    return { trip: { native: answered(first.sent.requestId).by, after: answered(second.sent.requestId).by, reason: answered(second.sent.requestId).reason, sameEdit: edits.every((e) => e === expected.candidateId) }, defaults: [answered(third.sent.requestId).by] };
  });
}

export async function run(programs: Programs, number: number): Promise<Run> {
  need(sameScene(gallery()), 'the judge has another scene before it');
  const throughRail = hasRail() ? await rail(programs) : null;
  return withHost(programs, async (host) => {
    const one = await host.start(), v = await verified(host, new Desk()), cases = await refusals(programs, host), again = await repeated(host);
    // The same again at the end, after everything that went wrong in between.
    need(digestJson(await verified(host, new Desk())) === digestJson(v), 'the second answer of one process differs from the first');
    need(await one.stop() === 0, 'the service did not end by itself');
    const ids = readFileSync(`${host.dir}/asked`, 'utf8').split('\n').filter(Boolean), counts = ids.map((id) => host.asked(id));
    return { run: number, verified: v, cases, outcome: judgeEdit(programs.python, v.ops), rail: throughRail, again, ...(await trip(programs, v)), planner: { asked: ids.length, requests: new Set(ids).size, most: Math.max(...counts) } };
  });
}

/** Every place at least once, and then as the seed has it. */
export function placesFor(seed: string, rounds: number): string[] {
  const all = fixture.interruptions.map((i) => i.place), pick = (i: number): number => createHash('sha256').update(`${seed}\0${i}`).digest().readUInt32BE(0);
  return [...all, ...Array.from({ length: Math.max(0, rounds - all.length) }, (_, i) => all[pick(i) % all.length]!)].map((p, i) => [pick(1000 + i), p] as const).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
}
export async function interrupt(programs: Programs, place: string): Promise<Broken> {
  return withHost(programs, async (host) => {
    const desk = new Desk(), first = await host.start({ die: place }), sent = await desk.write();
    await desk.publish(host);
    need(await host.send(sent.message) === null && await first.ended === 'SIGKILL', `it was not interrupted at ${place}`);
    const asked = host.asked(sent.requestId);
    await host.start();
    const again = message(sent.message.body), then = await desk.show(sent, await host.send(again), again), askedAfter = host.asked(sent.requestId), next = (await desk.ask(host)).outcome;
    return { place, asked, then: 'shown' in then ? 'answered' : then.code, askedAfter, newRequest: 'shown' in next ? next.shown.candidateId : next.code };
  });
}

async function measure(programs: Programs): Promise<Report['measured']> {
  const cold: number[] = [], warm: number[] = [], peakBytes: Record<string, number | null> = {};
  const memorySamples: Record<string, number> = {};
  let bytes = { request: 0, reply: 0 }, asked = 0, previews = 0;
  for (let i = 0; i < fixture.measured.cold; i++) await withHost(programs, async (host) => {
    const desk = new Desk(), rounds = i === 0 ? fixture.measured.warm : 0, began = performance.now();
    await host.start();
    for (let k = 0; k <= rounds; k++) {
      const from = k === 0 ? began : performance.now(), { sent, reply, outcome } = await desk.ask(host);
      need('shown' in outcome, `measured without a preview: ${codeOf(outcome)}`);
      (k === 0 ? cold : warm).push(performance.now() - from);
      for (const [name, n] of Object.entries(host.observed(sent.requestId).find((s) => s.stage === 'memory')?.peakBytes ?? {})) {
        if (n === null) continue;
        peakBytes[name] = Math.max(peakBytes[name] ?? 0, n);
        memorySamples[name] = (memorySamples[name] ?? 0) + 1;
      }
      bytes = { request: Buffer.byteLength(sent.message.body), reply: Buffer.byteLength(reply!.body) };
    }
    asked += host.asked(); previews += desk.previews.length;
  });
  return { cold: spread(cold), warm: spread(warm), bytes, plannerQuestions: { asked, previews }, peakBytes, memorySamples };
}

export function boundaries(): Boundary[] {
  const { adapter } = fixture.product, has = hasRail();
  return [
    { part: 'signed request and reply over a Unix socket', kind: 'real process', about: 'the service of this repository, with its requests in a file' },
    { part: 'the model', kind: 'fixture', about: 'a script that names the plan. No weights are admitted' },
    { part: 'context of the scene', kind: 'real code', about: 'in the service, from one made-up source' },
    { part: 'planner', kind: 'real process', about: 'Python, without learned weights' },
    { part: 'solver', kind: 'real process', about: 'Rust, started by the planner. Its memory is sampled every 2 ms, so it needed at least that' },
    { part: 'ranker', kind: 'real process', about: 'Python, reads the context. In shadow, so its order counts for nobody' },
    { part: 'check of the limits', kind: 'real process', about: 'Rust in shadow, beside the one in TypeScript that counts' },
    { part: 'proposal, cancel, apply and undo', kind: 'real code', about: `the product's own functions at ${PRODUCT_SHA.slice(0, 8)}, on a copy that is thrown away. The person's assessment is made up` },
    { part: "the product's client of the service", kind: has ? 'real code' : 'blocked', about: has ? `${adapter.file} and the plan of its command rail, over the same socket. Its route did not run` : `not in this commit of the product. It is on product main since pull request ${adapter.pullRequest}` },
    { part: 'the judge of the scene afterwards', kind: 'real process', about: 'Python, issue 344. It gets the operations and conditions that were written from the request' },
    { part: "the product's database, accounts, admission and billing", kind: 'unavailable', about: 'nothing of this ran, and nothing here says that it works' },
    { part: 'a learned order (issue 339)', kind: 'blocked', about: 'no trained weights, no rights and no approval' },
    { part: 'a request in free text (issue 340)', kind: 'blocked', about: 'nothing in this commit reads one. The request here is typed' },
    { part: 'GPU', kind: 'unavailable', about: 'no part of this request uses one' },
  ];
}

export async function replay(programs: Programs, o: { readonly seed: string; readonly mode: 'pinned' | 'candidate'; readonly rounds?: number; readonly say?: (what: string) => void }): Promise<Report> {
  const say = o.say ?? (() => undefined), began = inputs(programs), model = modelCommit(), runs: Run[] = [], rounds: Broken[] = [];
  for (const n of [1, 2]) { say(`run ${n} of 2`); runs.push(await run(programs, n)); }
  for (const place of placesFor(o.seed, o.rounds ?? 6)) { say(`interrupted: ${place}`); rounds.push(await interrupt(programs, place)); }
  say('measuring');
  const measured = await measure(programs);
  const imageRefusedBeforeDispatch = hasRail() ? await refusesImageBeforeDispatch() : null;
  need(digestJson(inputs(programs)) === digestJson(began) && digestJson(modelCommit()) === digestJson(model), 'the files changed during the run');
  const python = spawnSync(programs.python, ['-V'], { encoding: 'utf8' }).stdout.trim();
  return {
    schema: REPORT, at: new Date().toISOString(), offline: true, qualifies: false, model, product: { run: o.mode, commit: PRODUCT_SHA }, inputs: began,
    machine: { cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, node: process.version, python }, boundaries: boundaries(), runs, interruptions: { seed: o.seed, rounds }, imageRefusedBeforeDispatch, measured,
  };
}

/** Everything that keeps a report from counting. Read against the files as they are now, so an old report fails. */
export function reportProblems(value: unknown, now: Pick<Report, 'inputs' | 'model' | 'boundaries'>): string[] {
  const out: string[] = [], bad = (ok: boolean, what: string): void => { if (!ok) out.push(what); };
  try {
    const r = value as Report;
    if (r.schema !== REPORT) return ['no report of this kind'];
    bad(r.model.clean && now.model.clean, 'files were changed without a commit');
    bad(r.model.commit === now.model.commit, `it is about ${r.model.commit}, and here is ${now.model.commit}`);
    for (const f of new Set([...Object.keys(r.inputs), ...Object.keys(now.inputs)])) bad(r.inputs[f] === now.inputs[f], `${f} is another file now`);
    bad(r.product.commit === PRODUCT_SHA && (r.product.run === 'pinned') === (PRODUCT_SHA === fixture.product.pinned), 'another commit of the product');
    bad(r.qualifies === false && r.offline === true, 'it claims more than it may');
    bad(r.imageRefusedBeforeDispatch === (hasRail() ? true : null), 'unsupported image refusal was not established');
    bad(r.runs.length === 2 && r.runs.every((x, i) => x.run === i + 1), 'there have to be two runs');
    bad(new Set(r.runs.map((x) => digestJson(x.verified))).size === 1, 'the two runs differ');
    for (const x of r.runs) {
      const { before, cancelled, applied, undone } = x.verified.content;
      bad(before === cancelled && before === undone && applied !== before, `run ${x.run}: cancel or undo`);
      bad(x.cases.map((c) => c.id).join() === fixture.cases.map((c) => c.id).join(), `run ${x.run}: a case is missing`);
      for (const c of fixture.cases) { const got = x.cases.find((y) => y.id === c.id); bad(got?.at === c.at && got.code === c.code && got.previews === 0, `run ${x.run}: ${c.id} ended with ${got?.at} ${got?.code}, ${got?.previews} previews`); }
      for (const p of outcomeProblems(x.outcome)) bad(false, `run ${x.run}: ${p}`);
      bad((x.rail !== null) === hasRail(), `run ${x.run}: the product's own client ${x.rail ? 'cannot have run' : 'did not run'}`);
      if (x.rail) {
        const { rail: y } = x;
        bad(digestJson([y.candidateId, y.ops, y.content]) === digestJson([x.verified.candidateId, x.verified.ops, { before, applied, undone }]) && y.row.tool === 'move' && y.row.credits === 0, `run ${x.run}: the rail shows another edit`);
        bad(y.looked === 1, `run ${x.run}: the rail did not check what the model looked at`);
        for (const c of fixture.rail.cases) { const got = y.cases.find((z) => z.id === c.id); bad(got?.status === c.status && got.code === c.code && got.previews === 0 && got.cancelled === (c.id === 'gone'), `run ${x.run}: rail ${c.id} ended with ${got?.status} ${got?.code}, ${got?.previews} previews`); }
      }
      bad(x.again.asked === fixture.again.asked && x.again.sameBytes === fixture.again.sameBytes, `run ${x.run}: a repeated request`);
      bad(x.trip.native === 'active native' && x.trip.after === 'native not asked' && x.trip.reason === 'unclean-end' && x.trip.sameEdit, `run ${x.run}: the route was not switched off as it should be: ${JSON.stringify(x.trip)}`);
      bad(x.defaults.join() === 'shadow present', `run ${x.run}: the stages are not back to shadow`);
      bad(x.planner.most === 1 && x.planner.asked === x.planner.requests, `run ${x.run}: the planner was asked twice for one request`);
    }
    const id = r.runs[0]?.verified.candidateId;
    for (const i of fixture.interruptions) bad(r.interruptions.rounds.some((x) => x.place === i.place), `never interrupted at ${i.place}`);
    for (const x of r.interruptions.rounds) {
      const i = fixture.interruptions.find((y) => y.place === x.place);
      bad(x.asked === i?.asked && x.then === i.then && x.askedAfter <= 1 && x.newRequest === id, `interrupted at ${x.place}: ${JSON.stringify(x)}`);
    }
    const { cold, warm, plannerQuestions: q, peakBytes, memorySamples, bytes } = r.measured;
    bad(cold.samples === fixture.measured.cold && warm.samples === fixture.measured.warm, 'not every sample is there');
    bad([cold, warm].every((s) => s.p50Ms > 0 && s.p50Ms <= s.p95Ms && s.p95Ms <= s.mostMs) && bytes.request > 0 && bytes.reply > 0, 'no measurement');
    bad(q.asked === q.previews && q.previews === cold.samples + warm.samples, 'questions and previews do not match');
    bad(['service', 'plan', 'solver', 'rank', 'confirm'].every((p) => (peakBytes[p] ?? 0) > 0), 'a process left no measure of its memory');
    bad(['service', 'plan', 'solver', 'rank', 'confirm'].every((p) => {
      const count = memorySamples[p] ?? 0;
      return Number.isInteger(count) && count > 0 && count <= cold.samples + warm.samples;
    }), 'a process has an invalid memory observation count');
    bad(digestJson(r.boundaries) === digestJson(now.boundaries), 'the boundaries are not those of this commit');
  } catch { out.push('a part of the report is missing'); }
  return out;
}
export const missing = (programs: Partial<Programs>): string[] => [
  ...(programs.python && existsSync(programs.python) ? [] : ['SCENO_ML_PYTHON: Python with the packages of ml/uv.lock']),
  ...(hasRail() && !installed ? [`for a product with a client of the service: ${NOT_INSTALLED}`] : []),
  ...(programs.program && existsSync(programs.program) ? [] : ['native/target/release/sceno-native, or SCENO_NATIVE: cargo build --locked --release in native/']),
];
