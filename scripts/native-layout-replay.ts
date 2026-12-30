/**
 * The gallery of #290 from the solver to an edit of the product and back, with everything that was sent:
 *
 *   node bin/run.mjs scripts/native-layout-replay.ts <sceno-native> <python 3.13> [--product <commit>] [--times] > trace.json
 *
 * It needs SCENO_PRODUCT_PATH and SCENO_PRODUCT_MODULES (docs/product-tests.md). It changes no scene of anybody: the
 * product's functions run here on a copy. `--times` measures 1, 16 and 128 layouts instead.
 */
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../src/core/digest.ts';
import { type PlanAnswer, plannerRank, plannerSpec } from '../src/native-operations/planner.ts';
import { answerOf, callAsk, nativeSpec, type OperationName, text } from '../src/native/program.ts';
import { NativeWorker, type WorkerSpec } from '../src/native/worker.ts';
import { layoutQuestion, type NativeConfirmed, type NativeResult } from '../src/spatial/alternatives/native.ts';
import { apply, askAbout, type Brief, type Confirm, offerOf, openProduct, preview, type Product, type ProductScene, type SceneOp, rankSample, undo, type Wish } from '../src/spatial/alternatives/round-trip.ts';
import { productSource } from '../src/spatial/geometry/product-modules.ts';

export interface Variant { readonly id: string; readonly why: string; readonly brief: Partial<Brief>; readonly expect: { readonly status: NativeResult['status']; readonly open: string | null; readonly manual?: string } }
export interface Cases {
  readonly schema: string; readonly timebase: { readonly ticksPerSecond: number }; readonly byHand: readonly string[]; readonly scene: ProductScene; readonly brief: Brief; readonly wish: Wish['objectives'][number];
  readonly expect: { readonly status: string; readonly gridFeasible: number; readonly witnesses: readonly string[]; readonly order: readonly { readonly by: readonly [number, number]; readonly position: SceneOp['position'] }[] };
  readonly variants: readonly Variant[]; readonly later: { readonly revision: number; readonly object: string; readonly position: SceneOp['position'] };
}
export const root = fileURLToPath(new URL('../', import.meta.url));
export const readCases = (): Cases => JSON.parse(readFileSync(`${root}contracts/native-compute/layout-cases.v1.json`, 'utf8')) as Cases;
export const wishOf = (c: Cases): Wish => ({ brief: 'Visitors have to pass, and the plinth stands about 2.5 m from the desk.', objectives: [c.wish], durationTicks: 20 * c.timebase.ticksPerSecond });
export const laterScene = ({ scene, later }: Cases): ProductScene => ({ ...scene, revision: later.revision, objects: scene.objects.map((o) => (o.id === later.object ? { ...o, position: later.position } : o)) });

export interface Solver { solve(question: string): Promise<NativeResult>; readonly confirm: Confirm; close(): Promise<void> }
export async function openSolver(program: string): Promise<Solver> {
  const worker = await NativeWorker.start(nativeSpec(program, '/'));
  const ask = async (op: OperationName, ...texts: string[]) => {
    const a = answerOf(await worker.ask(callAsk({ op, sections: texts.map((t, i) => text(i + 1, t)) }))), at = (n: number) => a.sections.get(n)!.bytes.toString();
    if (a.what) throw new Error(`${at(1)}: ${at(2)}`);
    return JSON.parse(at(1)) as unknown;
  };
  return { solve: async (q) => await ask('layout.solve', q) as NativeResult, confirm: async (q, order) => await ask('layout.confirm', q, order) as NativeConfirmed, close: () => worker.close() };
}
export interface Ranker { rank(sample: ReturnType<typeof rankSample>): Promise<PlanAnswer>; close(): Promise<void> }
/** The answer is read by the same code that the service uses, which refuses ids that nobody offered. */
export async function openRanker(spec: WorkerSpec): Promise<Ranker> {
  const worker = await NativeWorker.start(spec), none = { schemaId: 'planner.rank.v1', schemaSha256: '0'.repeat(64) };
  return {
    async rank(sample) {
      plannerRank.check?.({ sample });
      const reply = await worker.ask({ caller: { accountId: 'local', projectId: null }, scene: null, capability: plannerRank.capability, profile: { id: 'kernel', revision: '1', sha256: '0'.repeat(64) }, budget: { maxWallMs: 30_000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 26 }, input: { ...none, text: '{}' }, output: none, tensors: plannerRank.tensors({ sample }) });
      if (reply.response.status !== 'completed') throw new Error(`${reply.response.error?.code}: ${reply.response.error?.message}`);
      return plannerRank.read(reply, { sample });
    },
    close: () => worker.close(),
  };
}
export const productAt = (commit?: string): Promise<Product> => { const s = productSource(process.env.SCENO_PRODUCT_PATH ?? '', process.env.SCENO_PRODUCT_MODULES, commit); return openProduct(s.sha, s.load); };

export async function trace(product: Product, solver: Solver, ranker: Ranker) {
  const cases = readCases(), { scene, brief } = cases, now = { scene, brief }, question = layoutQuestion(askAbout(scene, brief, product));
  const offer = await offerOf(scene, brief, await solver.solve(question), product), order = await ranker.rank(rankSample(scene, brief, offer, wishOf(cases), product)), chosen = order.order[0]!;
  const shown = await preview(offer, chosen, now, product, solver.confirm), waiting = await apply(offer, chosen, now, null, product, solver.confirm);
  const done = await apply(offer, chosen, now, { status: 'completed', by: 'a fixture, not a person', reviewed: shown.status === 'preview' ? shown.flags : [] }, product, solver.confirm);
  if (done.status !== 'applied') throw new Error(done.reasons.join());
  const back = undo(done, done.scene, product), later = laterScene(cases);
  if (back.status !== 'applied') throw new Error(back.reasons.join());
  const variants = [];
  for (const v of cases.variants) {
    const b = { ...brief, ...v.brief }, r = await solver.solve(layoutQuestion(askAbout(scene, b, product))), o = await offerOf(scene, b, r, product);
    variants.push({ id: v.id, status: o.status, open: o.open, problem: o.problem, offers: o.offers.length, manual: o.manual });
  }
  const digest = (s: ProductScene) => ({ revision: s.revision, sha256: sha256(product.canonical(s)), content: sha256(product.canonical({ ...s, revision: 0 })) });
  return {
    schema: 'scenographist-model.layout-replay/v1', note: 'Made by scripts/native-layout-replay.ts. The scene is made up, and the review is a fixture. Nothing here says that a place is safe.', product: product.commit,
    question: sha256(question), offer, ranked: order, preview: shown, withoutReview: waiting, before: digest(scene), applied: digest(done.scene), undo: done.undo, undone: digest(back.scene),
    laterRevision: await preview(offer, chosen, { scene: later, brief }, product, solver.confirm), variants,
  };
}

/** One scale of `count` layouts, none better than another: less movement against a place at the far end of the zone. */
async function times(product: Product, program: string, python: string) {
  const cases = readCases(), { scene } = cases, rows = [], at = (ms: number[], q: number) => Math.round(1000 * [...ms].sort((a, b) => a - b)[Math.min(ms.length - 1, Math.floor(q * ms.length))]!) / 1000;
  for (const count of [1, 16, 128]) {
    const brief: Brief = { ...cases.brief, budget: 4000, keep: count, goals: [...cases.brief.goals, { id: 'far', kind: 'placement', object: 'plinth', at: [0, 2], weight: 0.4, scale: 1 }] };
    const steps: Record<string, number[]> = {}, first: Record<string, number> = {}, bytes: Record<string, number> = {}, rounds = count === 128 ? 20 : 40;
    const time = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => { const t = performance.now(), out = await run(), ms = performance.now() - t; if (name in first) (steps[name] ??= []).push(ms); else first[name] = ms; return out; };
    const solver = await time('solver process', () => openSolver(program)), ranker = await time('ranker process', () => openRanker(plannerSpec(python, root)));
    let offered = 0, refused = '';
    for (let i = 0; i <= rounds; i++) {
      const q = await time('question', () => layoutQuestion(askAbout(scene, brief, product))), r = await time('layout.solve', () => solver.solve(q)), o = await time('operations and ids', () => offerOf(scene, brief, r, product));
      const sample = await time('masked list', () => rankSample(scene, brief, o, wishOf(cases), product));
      offered = o.offers.length;
      Object.assign(bytes, { question: q.length, answer: JSON.stringify(r).length, offer: JSON.stringify(o).length, sample: JSON.stringify(sample).length });
      let id = o.offers.at(-1)!.id;
      if (count <= 64) id = (await time('planner.rank', () => ranker.rank(sample))).order[0]!;
      else if (!refused) refused = await ranker.rank(sample).then(() => 'taken', (e: Error) => e.message);
      const p = await time('preview, all checks', () => preview(o, id, { scene, brief }, product, solver.confirm));
      if (p.status !== 'preview') throw new Error(p.reasons.join());
    }
    await Promise.all([solver.close(), ranker.close()]);
    rows.push({ asked: count, offered, rounds, bytes, ...(refused ? { rankerRefused: refused } : {}), ms: Object.fromEntries(Object.entries(first).map(([k, ms]) => [k, { first: Math.round(1000 * ms) / 1000, ...(steps[k] ? { p50: at(steps[k], 0.5), p95: at(steps[k], 0.95) } : {}) }])) });
  }
  return { schema: 'scenographist-model.layout-roundtrip-times/v1', machine: cpus()[0]!.model, node: process.version, product: product.commit, programSha256: sha256(readFileSync(program)), rows };
}

if (import.meta.main) {
  const [program, python] = process.argv.slice(2) as [string, string], at = process.argv.indexOf('--product'), product = await productAt(at < 0 ? undefined : process.argv[at + 1]);
  if (process.argv.includes('--times')) console.log(JSON.stringify(await times(product, program, python), null, 1));
  else {
    const solver = await openSolver(program), ranker = await openRanker(plannerSpec(python, root));
    try { console.log(JSON.stringify(await trace(product, solver, ranker), null, 1)); } finally { await Promise.all([solver.close(), ranker.close()]); }
  }
}
