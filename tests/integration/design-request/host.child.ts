// The model's side of the replay, as a process of its own. It listens on a Unix socket, keeps its requests in a file
// and asks a planner in Python, which asks a solver in Rust. The model is a script that names the plan. What the
// native parts say in shadow goes into the observer's file and never into an answer.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileJournal, fileOps, type FileOps } from '../../../src/cloudflare/identity/audit/journal.ts';
import { ManualClock } from '../../../src/core/clock.ts';
import { digestJson } from '../../../src/core/digest.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { type PlanAnswer, plannerDigest, plannerRank, plannerSpec } from '../../../src/native-operations/planner.ts';
import { Trips } from '../../../src/native-operations/promotion/trips.ts';
import { nativeSpec } from '../../../src/native/program.ts';
import { type Entry, NativeRoute, readStages, type RouteOptions, type Setting } from '../../../src/native/route.ts';
import { NativeWorker, type WorkerSpec } from '../../../src/native/worker.ts';
import { registerSyntheticBackend } from '../../../src/runtime/backend.ts';
import { Gateway } from '../../../src/runtime/gateway.ts';
import { readRequest, type ServiceRequest } from '../../../src/service/contract.ts';
import { type MoveOp, planEdit, type Planned, plannerOf, type PlanQuestion } from '../../../src/service/edit-planner.ts';
import { editReview, type Frozen } from '../../../src/service/edit-review.ts';
import { Replay } from '../../../src/service/replay/replay.ts';
import { listen } from '../../../src/service/server.ts';
import { ModelService, PATHS } from '../../../src/service/service.ts';
import { fixtureBackend, fixtureGrant, fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { promote } from '../../../src/testing/stage-decisions.ts';
import { cases, KEY } from '../../service/support.ts';
import { type Answer, type Asked, type Authority, contextFor, fixture, type GalleryScene, type Link, NOW, opsDigest, placeOf, problemOf } from './gallery.ts';

export interface HostOptions {
  readonly socket: string; /** Requests, trips, the authority and the observer's file. */ readonly dir: string;
  readonly python: string; readonly program: string;
  /** Where the process ends itself, as the power would. */ readonly die?: string | null;
  /** Something that changes at one place on the way: the file of the product, written in the middle of a request. */
  readonly change?: { readonly at: 'read' | 'asked'; readonly authority: Partial<Authority> } | null;
  /** How the script lies about the plan. */ readonly lie?: 'id' | 'place' | 'object' | null;
  /** `signed`: decisions for a made-up stage, signed by a test. Without it the stages of the repository hold. */ readonly stages?: 'signed' | null;
}
const root = fileURLToPath(new URL('../../../', import.meta.url)), o = JSON.parse(process.argv[2]!) as HostOptions;
const file = (name: string): string => join(o.dir, name), observe = (line: object): void => appendFileSync(file('observed.jsonl'), `${JSON.stringify(line)}\n`);
const die = (place: string): void => { if (o.die === place) process.kill(process.pid, 'SIGKILL'); };
const authority = (): Authority => JSON.parse(readFileSync(file('authority.json'), 'utf8')) as Authority;
const change = (at: string): void => { if (o.change?.at === at) writeFileSync(file('authority.json'), JSON.stringify({ ...authority(), ...o.change.authority })); };
const peak = (pid: number | undefined): number | null => { try { return Number(/VmHWM:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))![1]) * 1024; } catch { return null; } };

/** The planner starts and stops the solver, so its memory is read while it lives, every two milliseconds: at least this much. */
// Until it has started, the child is still a copy of Python, so the program is looked at too.
let solverPeak: number | null = null;
const solver = realpathSync(o.program);
function watchSolver(planner: number | undefined): () => void {
  const look = (): void => { try { for (const pid of readFileSync(`/proc/${planner}/task/${planner}/children`, 'utf8').split(' ').filter(Boolean)) if (readlinkSync(`/proc/${pid}/exe`) === solver) solverPeak = Math.max(solverPeak ?? 0, peak(Number(pid)) ?? 0) || null; } catch { /* It is gone already. */ } };
  const every = setInterval(look, 2);
  return () => { clearInterval(every); };
}
const programSha256 = createHash('sha256').update(readFileSync(o.program)).digest('hex'), planner = plannerOf(o.python, root, o.program, programSha256);
const workers = new Map<string, NativeWorker>(), log: Entry[] = [], routes: NativeRoute[] = [];
const start = (name: string) => async (spec: WorkerSpec): Promise<NativeWorker> => { const w = await NativeWorker.start(spec); workers.set(name, w); return w; };

const stages = readStages(JSON.parse(readFileSync(join(root, 'contracts/native-compute/stages.v1.json'), 'utf8')) as unknown), only = (name: string): Setting => stages.find((s) => s.capability === name)!;
const spec = nativeSpec(o.program, root, ['layout.confirm']), entry = (e: Entry): void => { log.push(e); };
let confirm: RouteOptions = { settings: [only('layout.confirm')], spec, programSha256, log: entry, start: start('confirm') };
if (o.stages === 'signed') {
  const settings: Setting[] = [{ ...only('layout.confirm'), stage: 'active', approval: { by: 'a test', at: '2026-12-27', programSha256, receiptSha256: '0'.repeat(64), percent: 100 } }];
  const made = promote({ settings, spec, programSha256 }, { trips: await Trips.open({ store: new FileJournal(file('trips.log'), { takeOver: true }), create: true }) });
  confirm = { ...confirm, settings: made.settings, eligibility: made.eligibility, trips: made.trips };
}
const confirming = new NativeRoute(confirm);
const ranking = new NativeRoute({ settings: [only('planner.rank')], spec: plannerSpec(o.python, root), programSha256: plannerDigest(o.python, root), digestOf: () => plannerDigest(o.python, root), log: entry, start: start('rank') });
routes.push(confirming, ranking);

const plain = ({ provenance: _p, ...rest }: Record<string, unknown>): Record<string, unknown> => rest;
interface Work { request: ServiceRequest; frozen: Frozen | null; /** Why a command was refused. Its schema has no word for that, so the review says it. */ refused: string | null }
let current: Work | null = null, live: NativeWorker | null = null;

/** The product's own client asks with a sentence and a listing, which leaves out groups, parents and the document's digest. */
const COMMAND = 'scenographist.command.v1', isCommand = (r: ServiceRequest): boolean => r.output.schemaId === COMMAND;
function commandOf(request: ServiceRequest, sentence: string, listed: { objects: Record<string, unknown>[] }): { scene: GalleryScene; asked: Asked } {
  // So the whole scene comes from the product, and has to be the one that the listing shows.
  const scene = JSON.parse(readFileSync(file('live.json'), 'utf8')) as GalleryScene, a = authority();
  const same = scene.id === request.scene!.sceneId && scene.revision === request.scene!.baseRevision && digestJson(listed.objects) === digestJson(scene.objects.map((o) => Object.fromEntries(Object.keys(listed.objects[0]!).map((k) => [k, (o as Record<string, unknown>)[k] ?? null]))));
  if (!same) throw new Refusal('STALE_REVISION', 'the scene is another one now');
  if (a.permission === null) throw new Refusal('NOT_PERMITTED', 'nobody may ask for this');
  // Nothing reads free text yet (#340). This script knows one sentence.
  if (sentence !== fixture.request.text) throw new Refusal('REQUEST_NOT_READ', 'nothing here reads this sentence');
  return { scene, asked: { text: sentence, project: request.caller.projectId!, metres: fixture.request.metres, wish: null, cue: null, documentSha256: a.documentSha256, epoch: a.epoch, permission: a.permission } };
}
const commandAnswer = (calls: unknown[]): string => JSON.stringify({ answer: { calls, ambiguity: null } });

/** Everything between the claim and the answer. A refusal becomes a signed answer with its code. */
async function work(w: Work, signal: AbortSignal): Promise<string> {
  const { request } = w, read = (kind: string): string => request.context.find((c) => c.kind === kind)!.text;
  const no = (code: string): string => { if (!isCommand(request)) return JSON.stringify({ refused: code }); w.refused = code; return commandAnswer([]); };
  const began = performance.now(), times: Record<string, number> = {}, lap = (name: string): void => { times[name] = performance.now() - began; };
  try {
    const { scene, asked } = isCommand(request) ? commandOf(request, read('instruction'), JSON.parse(read('scene')) as { objects: Record<string, unknown>[] }) : { scene: JSON.parse(read('scene')) as GalleryScene, asked: JSON.parse(read('instruction')) as Asked };
    const { context, cleared } = await contextFor(scene, authority), { cue } = asked;
    lap('context');
    let looked = 0;
    // Asked twice by `planEdit`: before the question leaves and before its answer may count.
    const now = () => { if (looked++ === 1) change('asked'); const a = authority(); return { ...a, cleared: cleared(), ms: NOW }; };
    change('read');
    const seen = { id: scene.id, revision: scene.revision, discipline: scene.discipline, bounds: scene.bounds, objects: scene.objects.map(plain) };
    const constraints = [{ kind: 'min-clearance', between: ['pillar', 'case'], metres: asked.metres }], timing = { durationTicks: 10 * 705_600_000, cues: cue ? { [cue.id]: cue.start } : {}, muted: [] };
    const objectives = [...(asked.wish === null ? [] : [{ kind: 'distance', refs: ['pillar', 'case'], value: asked.wish }]), ...(cue ? [{ kind: 'cue', refs: [cue.id], value: cue.want }] : [])];
    const question: PlanQuestion = {
      schema: 'sceno.model.layout-question/v1', projectId: asked.project, documentSha256: asked.documentSha256, epoch: asked.epoch, permission: asked.permission, scene: seen, brief: asked.text, constraints, objectives, timing, candidates: [],
      mayChange: { case: ['position'] }, slides: { case: { metres: 3, area: null, lift: null } }, shifts: cue ? { [cue.id]: [Math.min(cue.start, cue.want), Math.max(cue.start, cue.want)] } : {}, search: { seed: 1, budget: 400, grid: 15, keep: 8 },
    };
    live ??= await start('plan')(planner.spec);
    // Counted when the question leaves. One that is refused before that asks nobody.
    const worker = live, counted = { ask: (q) => { appendFileSync(file('asked'), `${request.requestId}\n`); return worker.ask(q); } } as Pick<NativeWorker, 'ask'> as NativeWorker;
    const unwatch = watchSolver(live.pid);
    const plan: Planned = await planEdit(counted, planner, question, context, { accountId: request.caller.accountId, now, budget: { maxWallMs: 20_000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 20 }, signal }).finally(unwatch);
    lap('plan');
    // The product has no operation for a cue, so the whole request goes to a person, with the move that belongs to it (#342).
    if (plan.handoff) { observe({ request: request.requestId, stage: 'plan', status: plan.status, reason: 'CUE_NEEDS_A_PERSON', handoff: plan.handoff }); if (isCommand(request)) return no('CUE_NEEDS_A_PERSON'); return JSON.stringify({ refused: 'CUE_NEEDS_A_PERSON', handoff: JSON.stringify(plan.handoff) }); }
    // The planner declines such a request by itself since #342, with a reason of its own. The question counts here, so that the product gets one code whichever planner answers.
    if (cue || plan.cues.length) { observe({ request: request.requestId, stage: 'plan', status: 'refused', reason: 'CUE_NEEDS_A_PERSON', planner: plan.reason, cues: plan.cues }); return no('CUE_NEEDS_A_PERSON'); }
    if (plan.status !== 'proposed') { observe({ request: request.requestId, stage: 'plan', status: plan.status, reason: plan.reason }); return no(plan.reason ?? plan.status); }
    const ops = plan.edit!.body.actions.map((a) => a.op as MoveOp), witnesses = digestJson([asked.documentSha256, context.digest, ...context.items.map((i) => i.id).sort()]);
    const link: Link = { project: context.scene.projectId, scene: context.scene.sceneId, revision: context.scene.revision, documentSha256: context.scene.sha256, opsSha256: opsDigest(ops), witnesses };
    // The ranker in Python reads the context itself and checks the edit once more. Its stage is shadow, so its order counts for nobody.
    const sample = {
      schema: 'scenographist-model.scene-cue-sample/v2', id: 'design-request', family: scene.id, lineage: { generator: 'design-request', seed: plan.sha256 }, rights: { basis: 'authored-synthetic', synthetic: true, training: 'not-granted', privateMaterial: false },
      vocabulary: 'scene-ops/2026-12-11', allowedOps: ['move', 'resize', 'rotate', 'set material', 'set notes', 'reparent'], sceneRevision: { sceneId: scene.id, revision: scene.revision, sha256: digestJson(seen) }, scene: seen,
      brief: asked.text, constraints, objectives, timing, candidates: [{ id: plan.candidateId!, ops, cues: {} }],
    };
    // Only the observer hears what the process said.
    let ranked: PlanAnswer | null = null;
    const order = await ranking.ask({ ...plannerRank, read: (reply, q) => (ranked = plannerRank.read(reply, q)) }, { sample, context: { bundle: context, epoch: asked.epoch, nowMs: NOW } }, request.caller, signal);
    await ranking.idle();
    lap('rank');
    w.frozen = { problem: problemOf(scene, asked.metres!), at: { case: placeOf(scene, 'case') }, planned: plan };
    observe({ request: request.requestId, stage: 'plan', status: plan.status, link, candidate: plan.candidateId, plan: plan.sha256, context: context.digest, order: order.order, orderedBy: order.decision, ranked });
    die('scored');
    // In the words of the product's rail there is no name for a plan. The review compares every operation with it.
    if (isCommand(request)) return commandAnswer(ops.map(({ id, position }) => ({ tool: 'move', input: { id: o.lie === 'object' ? 'plinth-a' : id, position: o.lie === 'place' ? { ...position, x: position.x + 0.1 } : position } })));
    const answer: Answer = { candidateId: plan.candidateId!, ops, link, plan: plan.sha256 };
    if (o.lie === 'id') return JSON.stringify({ ...answer, candidateId: 'cand-0000000000000000' });
    if (o.lie === 'place') return JSON.stringify({ ...answer, ops: ops.map((op) => ({ ...op, position: { ...op.position, x: op.position.x + 0.1 } })) });
    if (o.lie === 'object') return JSON.stringify({ ...answer, ops: ops.map((op) => ({ ...op, id: 'plinth-a' })) });
    return JSON.stringify(answer);
  } catch (error) {
    if (!(error instanceof Refusal) || signal.aborted) throw error;
    observe({ request: request.requestId, stage: 'plan', status: 'refused', reason: String(error.code) });
    return no(String(error.code));
  } finally { observe({ request: request.requestId, stage: 'times', times }); }
}

const base = JSON.parse(cases.request.text) as ServiceRequest, clock = new ManualClock(NOW);
const profile = fixtureProfile({ identity: { ...fixtureProfile().identity, modelId: base.model.id, modelDigest: base.model.revision, contextTokens: 8192 }, limits: { maxOutputTokens: 512, maxWallMs: 30_000, maxResponseBytes: 65_536, loadMs: 500, unloadMs: 200 } });
let said = '';
const script = fixtureBackend(profile, { clock, respond: () => said });
const backend = registerSyntheticBackend({ ...script, async *generate(r: Parameters<typeof script.generate>[0], signal: AbortSignal) { 
    // The rail lets a model look at the scene first. The product works out every such answer again.
    const looked = !isCommand(current!.request) || (JSON.parse(r.prompt) as { toolResults: unknown[] }).toolResults.length > 0;
    said = looked ? await work(current!, signal) : '{"tool":"scene.distance","input":{"a":"pillar","b":"case"}}';
    yield* script.generate(r, signal); } });
const gateway = new Gateway({ profile, clock, epoch: () => 1, deviceBytes: 8192, grant: fixtureGrant(digestJson(profile), NOW), backend });
await gateway.load();

let line = '';
const ops: FileOps = { ...fileOps, write(fd, data) { line = /"event":"(\w+)"/.exec(data.toString())?.[1] ?? 'header'; die(`${line}-before`); fileOps.write(fd, data); } };
const review = editReview(confirming, () => current!.frozen);
const service = new ModelService({
  gateway, clock, keys: new Map([['k1', KEY]]), replay: await Replay.open({ store: new FileJournal(file('requests.log'), { ops, takeOver: true }), clock, create: true }),
  // A refusal is nothing that anybody could apply. Everything else is checked against the plan and the geometry.
  review: async (proposal, request, signal) => {
    if (!isCommand(request)) return 'refused' in (proposal as object) ? null : review(proposal, request, signal);
    if (current!.refused !== null) return { code: current!.refused, message: 'the planner gave a reason' };
    const ops = (proposal as { calls: { tool: string; input: object }[] }).calls.map((c) => ({ type: c.tool, ...c.input }));
    return review({ candidateId: current!.frozen?.planned.candidateId, ops }, request, signal);
  },
});
const handle = async (...[input, signal]: Parameters<ModelService['handle']>): ReturnType<ModelService['handle']> => {
  // One request at a time: the gateway of the fixture has one place.
  if (input.path === PATHS.request) try { current = { request: readRequest(input.body), frozen: null, refused: null }; } catch { current = null; }
  log.length = 0;
  const out = await service.handle(input, signal);
  if (input.path === PATHS.request) {
    await Promise.all(routes.map((r) => r.idle()));
    observe({ request: current?.request.requestId ?? null, stage: 'route', entries: log.map(({ capability, stage, answeredBy, outcome, code }) => ({ capability, stage, answeredBy, outcome, code })), tripped: confirming.tripped('layout.confirm') });
    const { error, usage } = JSON.parse(out.body) as { error?: { code: string } | null; usage?: { toolCalls: number } };
    observe({ request: current?.request.requestId ?? null, stage: 'said', reason: error?.code ?? null, tools: usage?.toolCalls ?? 0 });
    observe({ request: current?.request.requestId ?? null, stage: 'memory', peakBytes: { service: peak(process.pid), solver: solverPeak, ...Object.fromEntries([...workers].map(([name, w]) => [name, peak(w.pid)])) } });
    die('response');
  }
  return out;
};
await listen({ handle } as ModelService, `unix:${o.socket}`);
process.stdout.write('ready\n');
process.once('SIGTERM', () => { void (async () => { await Promise.all([...routes.map((r) => r.close()), live?.close()]); await (confirm.trips as Trips | undefined)?.close(); process.exit(0); })(); });
