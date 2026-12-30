// The whole comparison and its report. scripts/compare-request-routing.mjs is the command.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../../src/core/digest.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { bound, changes, disagree, type Pair, side, type Side, spread, stops } from './judge.ts';
import { type Case, type ModelAnswer, OUTCOMES, type Seen, seenModel, seenProduct, type World } from './observe.ts';
import { missingAt, openProduct, type Product, type ProductAnswer, type Touched } from './product.ts';

export const REPORT = 'sceno.eval.request-routing-report/v1', TIMES = 20;
const root = fileURLToPath(new URL('../../../', import.meta.url)), HERE = 'contracts/evaluation/request-routing/';
export const CASES = `${HERE}cases.v1.json`, PLAIN = `${HERE}plain.v1.json`, WORLDS = ['contracts/evaluation/brief-grounding/worlds.v1.json', `${HERE}worlds.v1.json`] as const, RECORDED = `${HERE}report.f8e349a0.json`;
const READER = ['reader', 'world', 'words', 'quantity', 'request', 'cases'].map((f) => `ml/src/scenographist_ml/brief/${f}.py`);
const text = (path: string): string => readFileSync(`${root}${path}`, 'utf8');
/** Two sets that are never added up: requests that somebody wrote without knowing the readers, and plain commands that test the gate. */
export const SETS = { written: CASES, plain: PLAIN } as const;
type Name = keyof typeof SETS;
const NAMES = Object.keys(SETS) as Name[];
export const casesOf = (set: Name): readonly Case[] => (JSON.parse(text(SETS[set])) as { cases: Case[] }).cases;
export const cases = (): readonly Case[] => NAMES.flatMap(casesOf);
export function worldOf(): (id: string | null) => World | null {
  const all = new Map(WORLDS.flatMap((f) => (JSON.parse(text(f)) as { worlds: World[] }).worlds).map((w) => [w.id, w]));
  return (id) => { if (id === null) return null; const w = all.get(id); if (!w) throw new Error(`no scene ${id}`); return w; };
}
export const inputs = (): Record<string, string> => Object.fromEntries([CASES, PLAIN, ...WORLDS, ...READER].map((f) => [f, sha256(readFileSync(`${root}${f}`))]));

export interface Report {
  readonly schema: typeof REPORT; readonly offline: true; readonly qualifies: false; readonly at: string; readonly machine: { readonly cpu: string; readonly cores: number; readonly node: string };
  readonly inputs: Readonly<Record<string, string>>; readonly product: { readonly commit: string; readonly blobs: Readonly<Record<string, string>> };
  /** The commit that this repository supports. Without the router it is blocked, and nothing about it was compared. */ readonly supported: { readonly commit: string; readonly state: 'blocked' | 'there'; readonly missing: readonly string[] };
  readonly sets: Readonly<Record<Name, Summary>>; readonly time: { readonly product: ReturnType<typeof spread>; readonly model: ReturnType<typeof spread> };
  readonly preview: readonly string[]; readonly stopped: Readonly<Record<string, readonly string[]>>; readonly changes: { readonly tried: number; readonly stopped: number; readonly kinds: Readonly<Record<string, number>> };
  readonly touched: Touched; readonly answers: readonly { readonly id: string; readonly product: ProductAnswer['result']; readonly planDigest: string | null; readonly model: Omit<ModelAnswer, 'ms' | 'id'> }[];
}
export interface Summary {
  readonly cases: number; readonly outcomes: Readonly<Record<string, number>>; readonly product: Side; readonly model: Side; readonly both: number;
  readonly disagreements: readonly { readonly id: string; readonly expected: string; readonly difference: string; readonly right: 'product' | 'model' | 'neither' | 'both' }[];
}
const blocked = (what: string): Error => Object.assign(new Error(what), { blocked: true });

export function readBriefs(python: string, file: string): ModelAnswer[] {
  const r = spawnSync(python, ['-s', '-B', '-m', 'scenographist_ml.evaluation.request_routing', file, ...WORLDS], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 26, env: { PATH: process.env['PATH'], PYTHONPATH: `${root}ml/src` } });
  if (r.status !== 0) throw new Error(`the brief reader stopped: ${r.stderr || r.error?.message}`);
  return JSON.parse(r.stdout) as ModelAnswer[];
}
export function pairsOf(answers: Report['answers'], all = cases(), world = worldOf()): Pair[] {
  return all.map((c, i) => { const a = answers[i]!, product = { id: c.id, result: a.product, planDigest: a.planDigest, ms: [] }, model = { id: c.id, ms: [], ...a.model }; if (a.id !== c.id) throw new Error(`no answer for ${c.id}`); return { case: c, world: world(c.world), product, model, bound: bound(c, world(c.world), product, model) }; });
}

/** Everything that follows from the answers alone. `problems` works it out again, so a number can't be changed by hand. */
export function summary(pairs: readonly Pair[]): Summary {
  const world = worldOf(), all = pairs.map((p) => p.case), a: Seen[] = pairs.map((p) => seenProduct(p.product.result, p.world)), m = pairs.map((p) => seenModel(p.model, p.world));
  const product = side(all, a, world), model = side(all, m, world), ok = (s: Side, id: string): boolean => s.right.includes(id);
  return {
    cases: all.length, outcomes: Object.fromEntries(OUTCOMES.map((k) => [k, all.filter((c) => c.expect.outcome === k).length])), product, model, both: all.filter((c) => ok(product, c.id) && ok(model, c.id)).length,
    disagreements: all.flatMap((c, i) => { const difference = disagree(a[i]!, m[i]!), p = ok(product, c.id), q = ok(model, c.id); return difference ? [{ id: c.id, expected: c.expect.outcome, difference, right: p && q ? 'both' as const : p ? 'product' as const : q ? 'model' as const : 'neither' as const }] : []; }),
  };
}
const setsOf = (pairs: readonly Pair[]): Report['sets'] => Object.fromEntries(NAMES.map((n) => { const ids = new Set(casesOf(n).map((c) => c.id)); return [n, summary(pairs.filter((p) => ids.has(p.case.id)))]; })) as Record<Name, Summary>;
export async function compare({ clone, commit, python }: { clone: string; commit: string; python: string }): Promise<Report> {
  const gone = missingAt(clone, commit), world = worldOf(), all = cases();
  if (gone.length) throw blocked(`the product at ${commit.slice(0, 8)} has no ${gone.join(', ')}`);
  const read = NAMES.flatMap((n) => readBriefs(python, SETS[n])), product: Product = await openProduct(clone, commit), said: ProductAnswer[] = [];
  for (const c of all) said.push(await product.ask(c, world(c.world), TIMES));
  const answers = all.map((c, i) => { const { ms: _ms, id: _id, ...model } = read[i]!; return { id: c.id, product: said[i]!.result, planDigest: said[i]!.planDigest, model }; });
  const pairs = pairsOf(answers), preview: string[] = [], stopped: Record<string, string[]> = {};
  for (const p of pairs) { const why = await stops(p, product); if (why.length) stopped[p.case.id] = why; else preview.push(p.case.id); }
  const tried = await changes(pairs, product), kinds: Record<string, number> = {};
  for (const c of tried) kinds[c.what] = (kinds[c.what] ?? 0) + 1;
  const missing = missingAt(clone, PRODUCT_SHA);
  return {
    schema: REPORT, offline: true, qualifies: false, at: new Date().toISOString(), machine: { cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, node: process.version },
    inputs: inputs(), product: { commit, blobs: product.blobs }, supported: { commit: PRODUCT_SHA, state: missing.length ? 'blocked' : 'there', missing },
    sets: setsOf(pairs), time: { product: spread(said.flatMap((x) => x.ms)), model: spread(read.flatMap((x) => x.ms)) },
    preview, stopped, changes: { tried: tried.length, stopped: tried.filter((c) => c.stopped.length).length, kinds }, touched: { ...product.touched }, answers,
  };
}

/** The report without the clock and the machine. */
export const stable = ({ at: _at, machine: _machine, time: _time, ...rest }: Report): string => JSON.stringify(rest);
/** What makes a report worthless. A disagreement is not in here. */
export function problems(r: Report): string[] {
  const out: string[] = [], all = cases(), now = inputs(), same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  for (const [f, d] of Object.entries(now)) if (r.inputs[f] !== d) out.push(`${f} has changed`);
  if (!r.offline || r.qualifies) out.push('the report claims more than it can');
  if (r.touched.provider || r.touched.environment) out.push('a request reached a provider or the environment');
  if (r.changes.stopped !== r.changes.tried || !r.changes.tried) out.push('a change after the reading went on');
  if (r.supported.commit !== PRODUCT_SHA || (r.supported.state === 'blocked') !== (r.supported.missing.length > 0)) out.push('the supported product is not described');
  if (r.answers.length !== all.length) return [...out, 'a case has no answer'];
  const sets = setsOf(pairsOf(r.answers, all));
  if (!same(sets, r.sets)) out.push('a number does not follow from the answers');
  if (!same([...r.preview, ...Object.keys(r.stopped)].sort(), all.map((c) => c.id).sort())) out.push('a case is neither stopped nor let through');
  for (const id of r.preview) { const c = all.find((x) => x.id === id); if (!c || c.expect.outcome !== 'edit' || !NAMES.some((n) => sets[n].product.right.includes(id) && sets[n].model.right.includes(id))) out.push(`${id} may not go on`); }
  return out;
}
