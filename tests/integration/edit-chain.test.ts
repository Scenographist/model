// One edit from the product's request to its preview, through every part that has a real program (#248, #290, #293):
//
//   product scene, frozen -> right to propose -> verified context -> solver in Rust -> order in Python
//   -> the same limits checked again -> signed answer -> the product's own rules -> preview, or a refusal with a code
//
// The scene is made up and the model is a script that names the plan. This shows that the parts fit together and
// what stops an edit. It says nothing about the quality of an edit, and nothing here is ever applied to a scene.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Refusal } from '../../src/core/refusal.ts';
import { nativeSpec } from '../../src/native/program.ts';
import { type Entry, NativeRoute } from '../../src/native/route.ts';
import { NativeWorker } from '../../src/native/worker.ts';
import { digestOf } from '../../src/product/index.ts';
import { sha256 } from '../../src/research/canonical.ts';
import { PERMISSIONS, recordsFrom, type FilePermission, type Permissions } from '../../src/research/permissions.ts';
import { claimCandidates, project, ProjectionGate } from '../../src/research/projection.ts';
import { reconcile } from '../../src/research/reconcile.ts';
import { sceneContext, type SceneContext } from '../../src/scene/context/index.ts';
import { openProposer } from '../../src/scene/proposals/index.ts';
import { HEADERS, readRequest, readResponse, signatureMatches } from '../../src/service/contract.ts';
import { type MoveOp, type Now, planEdit, type Planned, type Planner, plannerOf, type PlanQuestion } from '../../src/service/edit-planner.ts';
import { editReview, type Frozen } from '../../src/service/edit-review.ts';
import { ModelService, PATHS } from '../../src/service/service.ts';
import type { Problem } from '../../src/spatial/alternatives/contract.ts';
import { COLUMNS, manifest, reader, syntheticRow, tsv } from '../research/fixtures.ts';
import { exhibition, records } from '../scene/graph/support.ts';
import { assistant } from '../scene/query/support.ts';
import { accepted, box, contract, needsProduct } from '../scene/support.ts';
import { cases, fresh, KEY, setup } from '../service/support.ts';

const root = fileURLToPath(new URL('../../', import.meta.url)), program = `${root}native/target/release/sceno-native`, python = process.env['SCENO_ML_PYTHON'];
const needs = !python ? { skip: 'blocked: set SCENO_ML_PYTHON to an interpreter with the packages of ml/uv.lock' } : !existsSync(program) ? { skip: 'blocked: build native/ first (cargo build --release)' } : needsProduct;
const NOW = Date.parse('2026-12-27T12:00:00Z'), ACCOUNT = 'user-1', GRANT = 'grant-1';
const BUDGET = { maxWallMs: 20_000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 20 };

/** A case stands half a metre from a locked pillar and has to keep one metre. By hand: it slides half a metre away, to x = 6. */
const PILLAR = 4, CASE = 5.5, NEEDED = 1, RIGHT = 6;
const gallery = (revision = 3) => exhibition(revision, (s) => { s.objects.push(box('pillar', PILLAR, 4, [1, 1, 3], { kind: 'column', locked: true }), box('case', CASE, 4)); });
type Scene = ReturnType<typeof gallery>;

/** What the product knows and nobody else changes. */
class Product {
  scene: Scene = gallery(); epoch = 4; permission: string | null = GRANT; withdrawn = false; readonly shown: string[] = [];
  digest = async (): Promise<string> => { const c = await contract(); return c.digest(accepted(c.readScene(this.scene))); };
}
async function contextFor(p: Product, over: { project?: string } = {}): Promise<{ context: SceneContext; cleared: () => boolean }> {
  const files = { 'one.tsv': tsv(COLUMNS, [syntheticRow('SYN-RES-001', { Claim: 'A plinth needs a walkway around it.' })]) }, source = sha256(files['one.tsv']);
  const policy = { decide: () => ({ allow: true, reason: 'ok' }) }, admission = { epoch: () => p.epoch, check: () => ({ granted: true, epoch: p.epoch, reason: 'ok' }) };
  const report = reconcile({ ...manifest(Object.entries(files).map(([path, bytes]) => ({ id: 's0', bytes, over: { path } }))), project: 'project-1' }, { policy, principal: 'p', now: NOW, read: reader(files) });
  const candidates = claimCandidates(report, { domain: 'research', classification: ['public'] }), answers = Object.fromEntries(PERMISSIONS.map((k) => [k, 'granted'])) as FilePermission['answers'];
  const permissions = (): Permissions => ({ schema: 'sceno.model.research-permissions/v1', project: 'project-1', files: [{ sha256: source, answers, basis: 'CC0-1.0', decidedBy: 'person:someone', decidedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-03-01T00:00:00Z', withdrawnAt: p.withdrawn ? '2026-12-27T11:00:00Z' : null }] });
  const { projection } = project(candidates, { project: 'project-1', principal: 'p', use: 'cite', fixture: true, policy, admission, records: recordsFrom(permissions, candidates, () => NOW), clock: () => NOW });
  const gate = new ProjectionGate({ admission, clock: () => NOW, drop: () => undefined });
  gate.send(projection, () => null);
  const built = await sceneContext({ scene: (await assistant(records({ live: p.scene }))).engine, epoch: () => p.epoch, now: () => NOW, research: { projection, partly: new Set(), live: (d) => gate.live(d) } },
    { principal: 'reader-1', projectId: over.project ?? 'project-1', sceneId: 'scene-1', revision: { of: 'live', number: null }, purpose: 'plan', text: 'Does a plinth need a walkway?', locale: 'en' });
  if (built.status !== 'ready') throw new Refusal('CONTEXT_REFUSED', built.reason);
  assert.deepEqual([built.context.items.length, built.context.answerable], [1, true]);
  return { context: built.context, cleared: () => gate.live(projection.digest) };
}

const plain = ({ provenance: _p, ...o }: Record<string, unknown>) => o;
const rect = (x: number, z: number, half = 0.5): [number, number][] => [[x - half, z - half], [x + half, z - half], [x + half, z + half], [x - half, z + half]];
/** The same limit for the second check, written here and not taken from the planner. */
const problemOf = (s: Scene, metres: number): Problem => {
  const solid = (id: string, top: number, locked: boolean) => { const { x, z } = s.objects.find((o) => o.id === id)!['position'] as MoveOp['position']; return { id, role: 'object', outline: rect(x, z), base: 0, top, opaque: true, locked }; };
  return { scene: { schema: 'sceno.model.route-scene/v1', id: s.id, revision: s.revision, units: 'm', scaleSource: 'authored', rooms: [{ id: 'room', outline: rect(0, 0, 10) }], portals: [], routes: [], solids: [solid('pillar', 3, true), solid('case', 1, false)] },
    revision: s.revision, freedoms: [{ object: 'case', zone: rect(0, 0, 10), maxMoveM: 3 }], limits: [{ id: 'gap', kind: 'separation', objects: ['pillar', 'case'], minM: metres }], goals: [{ id: 'still', kind: 'movement', weight: 1, scale: 1 }], outputs: {}, seed: 1, budget: 200 } as unknown as Problem;
};

let shared: Planner | undefined;
const planner = (): Planner => (shared ??= plannerOf(python!, root, program, createHash('sha256').update(readFileSync(program)).digest('hex')));
const workers = new Set<NativeWorker>(), routes: NativeRoute[] = [];
const start = async (): Promise<NativeWorker> => { const w = await NativeWorker.start(planner().spec); workers.add(w); return w; };
after(async () => { await Promise.all([...[...workers].map((w) => w.close()), ...routes.map((r) => r.close())]); });

const vector = { type: 'object', additionalProperties: false, required: ['x', 'y', 'z'], properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } } };
const SCHEMA = JSON.stringify({ type: 'object', additionalProperties: false, required: ['candidateId', 'ops'], properties: { candidateId: { type: 'string', maxLength: 100 }, ops: { type: 'array', minItems: 1, maxItems: 9, items: { type: 'object', additionalProperties: false, required: ['type', 'id', 'position'], properties: { type: { const: 'move' }, id: { type: 'string', maxLength: 100 }, position: vector } } } } });

interface Said { candidateId: string; ops: MoveOp[] }
interface Way {
  readonly metres?: number | null; readonly wish?: number; readonly worker?: NativeWorker; readonly project?: string; readonly signal?: AbortSignal;
  /** Between the context and the question to the planner, and between the signed answer and the preview. */
  readonly beforePlan?: () => void | Promise<void>; readonly beforePreview?: () => void;
  readonly model?: (said: Said) => unknown; readonly tamper?: (body: string) => string; readonly accepts?: 'fixture' | 'model';
}
type Outcome = { readonly preview: { readonly changes: unknown; readonly undo: string; readonly revision: number }; readonly plan: Planned; readonly checks: readonly Entry[] } | { readonly refused: string; readonly at: string };

async function run(p: Product, way: Way = {}): Promise<Outcome> {
  let at = 'context';
  try {
    const { context, cleared } = await contextFor(p), frozen = structuredClone(p.scene), documentSha256 = await p.digest(), metres = way.metres === undefined ? NEEDED : way.metres;
    let live = documentSha256;
    const now = (): Now => ({ revision: p.scene.revision, documentSha256: live, epoch: p.epoch, permission: p.permission, cleared: cleared(), ms: NOW });
    const constraints = [{ kind: 'min-clearance', between: ['pillar', 'case'], metres }];
    const question: PlanQuestion = { schema: 'sceno.model.layout-question/v1', projectId: way.project ?? 'project-1', documentSha256, epoch: p.epoch, permission: GRANT,
      scene: { id: frozen.id, revision: frozen.revision, discipline: frozen.discipline, bounds: frozen.bounds, objects: frozen.objects.map(plain) } as PlanQuestion['scene'],
      brief: 'Keep one metre between the pillar and the case.', constraints, objectives: way.wish === undefined ? [] : [{ kind: 'distance', refs: ['pillar', 'case'], value: way.wish }], timing: { durationTicks: 705_600_000, cues: {}, muted: [] }, candidates: [], mayChange: { case: ['position'] },
      slides: { case: { metres: 3, area: null, lift: null } }, shifts: {}, search: { seed: 1, budget: 400, grid: 15, keep: 8 } };
    await way.beforePlan?.();
    live = await p.digest();
    at = 'plan';
    const plan = await planEdit(way.worker ?? await start(), planner(), question, context, { accountId: ACCOUNT, now, budget: BUDGET, ...(way.signal ? { signal: way.signal } : {}) });
    if (plan.status !== 'proposed') return { refused: plan.reason ?? plan.status, at };

    at = 'service';
    const ops = plan.edit!.body.actions.map((a) => a.op as MoveOp), said: Said = { candidateId: plan.candidateId!, ops: structuredClone(ops) }, checks: Entry[] = [];
    const spec = nativeSpec(program, root, ['layout.confirm']), route = new NativeRoute({ settings: [{ capability: 'layout.confirm', version: 1, stage: 'shadow', approval: null, blockedBy: null }], spec, programSha256: planner().spec.args.at(-1)!, log: (e) => checks.push(e) });
    routes.push(route);
    const s = await setup(() => JSON.stringify(way.model?.(said) ?? said)), whole: Frozen = { problem: problemOf(frozen, metres!), at: { case: frozen.objects.find((o) => o.id === 'case')!['position'] as MoveOp['position'] }, planned: plan };
    const service = new ModelService({ gateway: s.gateway, clock: s.clock, keys: new Map([['k1', KEY]]), review: editReview(route, () => whole) });
    const text = JSON.stringify(frozen), context0 = (JSON.parse(cases.request.text) as { context: unknown[] }).context[0];
    const body = fresh([{ path: '/tools', value: [] }, { path: '/budget/maxToolCalls', value: 0 }, { path: '/output/schemaText', value: SCHEMA }, { path: '/output/schemaSha256', value: sha256(SCHEMA) },
      { path: '/scene', value: { sceneId: frozen.id, baseRevision: frozen.revision, snapshotSha256: sha256(text) } }, { path: '/context', value: [context0, { ref: 'scene', kind: 'scene', mediaType: 'application/json', sha256: sha256(text), text }] }]);
    const headers = s.headers(body), out = await service.handle({ method: 'POST', path: PATHS.request, headers, body });
    await route.idle();

    // From here on everything is the product's side.
    at = 'answer';
    const received = way.tamper?.(out.body) ?? out.body, envelope = { keyId: 'k1', timestampMs: headers[HEADERS.timestampMs]!, nonce: headers[HEADERS.nonce]!, signature: out.headers[HEADERS.signature] ?? '' };
    if (!signatureMatches(KEY, 'response', PATHS.request, envelope, received)) return { refused: 'SIGNATURE_REFUSED', at };
    const answer = readResponse(received, readRequest(body), body);
    if (answer.status !== 'completed') return { refused: answer.error!.code, at };
    if (answer.evidence.kind !== (way.accepts ?? 'fixture')) return { refused: 'EVIDENCE_KIND', at };
    way.beforePreview?.();

    at = 'preview';
    const c = await contract(), proposer = await openProposer(c, { mayPropose: () => ({ allowed: p.permission !== null, reference: p.permission }) });
    const signed = JSON.parse(answer.output!.text) as Said, draft = proposer.propose({ ...plan.edit, body: { ...plan.edit!.body, actions: signed.ops.map((op) => ({ kind: 'operation', op, units: { length: 'm', angle: 'deg' } })) } }, p.scene);
    if (draft.status !== 'draft') return { refused: draft.status === 'refused' ? draft.refusal.code : draft.status, at };
    // The product's own gate for ranked edits, with the rule as the product writes it.
    const rules = await c.modules.load<{ previewPlan(scene: unknown, ranked: unknown[], base: number, constraints: unknown[]): { previewable: { candidate: { id: string } }[]; refused: { reasons: string[] }[]; manual: unknown[] } }>('shared/ranker/proposal.ts');
    const plan2 = rules.previewPlan(accepted(c.readScene(p.scene)), [{ id: signed.candidateId, ops: signed.ops }], frozen.revision, constraints);
    if (plan2.previewable.length !== 1) return { refused: 'PRODUCT_RULES', at };
    p.shown.push(signed.candidateId);
    return { preview: { changes: draft.changes, undo: draft.compensation.status, revision: draft.predicted.revision }, plan, checks };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { refused: String(error.code), at };
  }
}
const preview = (o: Outcome) => { assert.ok('preview' in o, JSON.stringify(o)); return o; };

test('a request becomes a preview: the expected move, checked four times, reversible, and applied by nobody', needs, async () => {
  const p = new Product(), before = digestOf(p.scene), { preview: shown, plan, checks } = preview(await run(p));
  const [change, ...rest] = shown.changes as { target: string; field: string; before: MoveOp['position']; after: MoveOp['position'] }[];
  assert.deepEqual([rest.length, change!.target, change!.field, change!.before], [0, 'case', 'position', { x: CASE, y: 0.5, z: 4 }]);
  // Along x half a metre is the least that is enough. No permitted slide is shorter.
  const by = Math.hypot(change!.after.x - CASE, change!.after.z - 4);
  assert.ok(change!.after.x - PILLAR - 1 >= NEEDED - 1e-6 && by < RIGHT - CASE + 0.02 && change!.after.y === 0.5, JSON.stringify(change));
  assert.deepEqual([shown.undo, shown.revision, p.shown.length], ['verified', 4, 1]);
  assert.deepEqual(checks.map((e) => [e.stage, e.answeredBy, e.outcome]), [['shadow', 'present', 'same']], 'the native check runs beside the present one, and only the present one counts');
  assert.equal(digestOf(p.scene), before);
  if (process.env['SCENO_TRACE']) console.log(JSON.stringify({ scene: { revision: 3, sha256: await p.digest() }, candidate: plan.candidateId, plan: plan.sha256, solver: planner().spec.args.at(-1), profile: planner().profileSha256, checks: checks.map(({ stage, answeredBy, outcome }) => ({ stage, answeredBy, outcome })), move: { from: change!.before, to: change!.after } }));
});

test('what changes on the way ends in a refusal with a code, and nothing is shown', needs, async () => {
  const worker = await start(), edit = (p: Product, f: (s: Scene) => void) => { p.scene = structuredClone(p.scene); f(p.scene); };
  const moved = (by: number) => (s: Said): Said => ({ ...s, ops: s.ops.map((o) => ({ ...o, position: { ...o.position, x: o.position.x + by } })) });
  const found: Record<string, [string, string]> = {}, wanted: Record<string, [string, string]> = {};
  const ask = async (name: string, at: string, refused: string, way: (p: Product) => Way): Promise<void> => {
    const p = new Product(), o = await run(p, { worker, ...way(p) });
    wanted[name] = [at, refused]; found[name] = 'refused' in o ? [o.at, o.refused] : ['', 'a preview'];
    assert.equal(p.shown.length, 0, name);
  };
  await ask('a newer revision before the plan', 'plan', 'STALE_REVISION', (p) => ({ beforePlan: () => { p.scene = gallery(4); } }));
  await ask('other content under the same number', 'plan', 'STALE_REVISION', (p) => ({ beforePlan: () => edit(p, (s) => { s.title = 'Another'; }) }));
  await ask('a newer revision before the preview', 'preview', 'stale-revision', (p) => ({ beforePreview: () => { p.scene = gallery(4); } }));
  await ask('another project', 'plan', 'CONTEXT_SCOPE', () => ({ project: 'project-2' }));
  await ask('a withdrawn source', 'plan', 'CONTEXT_WITHDRAWN', (p) => ({ beforePlan: () => { p.withdrawn = true; } }));
  await ask('rights that changed', 'plan', 'PERMISSION_CHANGED', (p) => ({ beforePlan: () => { p.epoch++; } }));
  await ask('a permission that is gone', 'plan', 'NOT_PERMITTED', (p) => ({ beforePlan: () => { p.permission = null; } }));
  await ask('a permission that goes before the preview', 'preview', 'not-permitted', (p) => ({ beforePreview: () => { p.permission = null; } }));
  await ask('a distance that nobody has set', 'plan', 'unknown-requirement', () => ({ metres: null, wish: 3 }));
  // It may slide 3 m, so 9 m are out of reach. The solver proves that only for two fixed things, and says no more than it knows.
  await ask('a distance that no layout can have', 'plan', 'proved-infeasible', () => ({ metres: 9 }));
  await ask('operations that the model changed', 'answer', 'EDIT_CHANGED', () => ({ model: moved(-0.3) }));
  await ask('a harmless change is one too', 'answer', 'EDIT_CHANGED', () => ({ model: moved(0.1) }));
  await ask('another object', 'answer', 'EDIT_CHANGED', () => ({ model: (s) => ({ ...s, ops: s.ops.map((o) => ({ ...o, id: 'plinth-a' })) }) }));
  await ask('a plan that nobody made', 'answer', 'EDIT_NOT_OFFERED', () => ({ model: (s) => ({ ...s, candidateId: 'candidate-0' }) }));
  await ask('one byte of the answer', 'answer', 'SIGNATURE_REFUSED', () => ({ tamper: (b) => b.replace('"completed"', '"Completed"') }));
  await ask('a caller that takes real models only', 'answer', 'EVIDENCE_KIND', () => ({ accepts: 'model' }));
  assert.deepEqual(found, wanted);
});

test('an answer whose edit stands beside a cue is no plan, because applying it would lose the cue', needs, async () => {
  const real = await start(), says = (change: (plan: Record<string, unknown>) => void): NativeWorker => ({
    ask: async (q: Parameters<NativeWorker['ask']>[0]) => {
      const out = await real.ask(q), { sha256: _, ...plan } = JSON.parse(out.response.output!.text) as Record<string, unknown>;
      change(plan);
      return { ...out, response: { ...out.response, output: { ...out.response.output!, text: JSON.stringify({ ...plan, sha256: digestOf(plan) }) } } };
    },
  }) as unknown as NativeWorker;
  const at = async (change: (plan: Record<string, unknown>) => void) => { const p = new Product(), o = await run(p, { worker: says(change) }); return 'refused' in o ? `${o.at} ${o.refused} ${p.shown.length}` : 'a preview'; };
  assert.equal(await at(() => undefined), 'a preview');
  assert.equal(await at((plan) => { plan['cues'] = [{ cueId: 'dusk', fromTick: 0, toTick: 9 }]; }), 'plan PLAN_INVALID 0');
  assert.equal(await at((plan) => { plan['handoff'] = { action: 'set-cue-times-by-hand' }; }), 'plan PLAN_INVALID 0');
  assert.equal(await at((plan) => { delete plan['handoff']; }), 'plan PLAN_INVALID 0');
});

test('a planner that is stopped gives no plan, and a new one gives the same plan as before', needs, async () => {
  const p = new Product(), first = preview(await run(p)).plan;
  const dies = await start(), lost = run(p, { worker: dies, beforePlan: () => { setImmediate(() => process.kill(dies.pid!, 'SIGKILL')); } });
  assert.deepEqual(await lost, { refused: 'WORKER_ENDED', at: 'plan' });
  assert.deepEqual(await run(p, { worker: dies }), { refused: 'WORKER_ENDED', at: 'plan' }, 'a dead process is not used again');
  assert.equal(p.shown.length, 1);
  assert.deepEqual(preview(await run(p)).plan, first);
  assert.deepEqual(p.shown, [first.candidateId, first.candidateId]);
  const live = await start(), stopped = await run(p, { worker: live, signal: AbortSignal.abort() }).catch((e: unknown) => e as Error);
  assert.ok('refused' in stopped || (stopped as Error).name === 'AbortError', JSON.stringify(stopped));
  assert.equal(p.shown.length, 2);
});
