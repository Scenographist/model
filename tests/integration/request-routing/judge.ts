// Compares both readings with what was written down before either ran, and with each other. Neither one is the measure.
import { digestJson, sha256 } from '../../../src/core/digest.ts';
import { type Case, type Edit, editOf, type Expected, type ModelAnswer, NO_EDIT, type Op, type OutcomeKind, OUTCOMES, type Seen, seenModel, seenProduct, targets, type Three, type Value, type World } from './observe.ts';
import type { Plan, Product, ProductAnswer } from './product.ts';

/** "A brass lamp" and "brass lamp" are the same subject. */
const plain = (v: string): string => v.toLowerCase().replace(/^(?:an?|the) /, '');
const near = (a: unknown, b: unknown): boolean => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-3 : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v, i) => near(v, b[i])) : typeof a === 'string' && typeof b === 'string' ? plain(a) === plain(b) : a === b);
const sameMap = (a: Readonly<Record<string, unknown>> = {}, b: Readonly<Record<string, unknown>> = {}): boolean => { const k = Object.keys(a).sort(); return k.join() === Object.keys(b).sort().join() && k.every((i) => near(a[i], b[i])); };
export const sameEdit = (a: Partial<Edit>, b: Partial<Edit>): boolean => (Object.keys(NO_EDIT) as (keyof Edit)[]).every((k) => sameMap(a[k], b[k]));
const sameSet = (a: readonly string[], b: readonly string[]): boolean => [...a].sort().join() === [...b].sort().join();
/** Does `later` need `earlier`, over any number of steps? */
const follows = (s: Seen, earlier: string, later: string, seen = new Set<string>()): boolean => { const at = s.steps.find((x) => x.id === later); if (!at || seen.has(later)) return false; seen.add(later); return at.after.includes(earlier) || at.after.some((x) => follows(s, earlier, x, seen)); };
const valueRight = (want: Value, got: Value | undefined): boolean => !!got && got[1] === want[1] && (want[0] === null || near(want[0], got[0]));

/** Each field that the case names, and whether this reader carried it. A field that nobody expects is not in here. */
export function fields(e: Expected, s: Seen): Record<string, boolean> {
  const out: Record<string, boolean> = { outcome: s.outcome === e.outcome };
  if (e.about) out['topic'] = s.about.some((t) => e.about!.includes(t));
  if (e.answer) out['answer'] = !!s.answer && sameMap(e.answer, s.answer);
  if (e.edit) { out['targets'] = !!s.edit && sameSet(targets({ ...NO_EDIT, ...e.edit }), targets(s.edit)); out['end state'] = !!s.edit && sameEdit(e.edit, s.edit); out['where the amount was said'] = Object.values(s.values).some((v) => v[1] === 'supplied' && v[0] !== ''); }
  if (e.outputs) out['outputs'] = sameSet(e.outputs, s.outputs);
  if (e.excluded?.length) out['left out'] = sameSet(e.excluded, s.excluded);
  if (e.values) for (const kind of ['supplied', 'suggested', 'assumed', 'unresolved'] as const) { const all = Object.entries(e.values).filter(([, v]) => v[1] === kind); if (all.length) out[`values: ${kind}`] = all.every(([k, v]) => valueRight(v, s.values[k])); }
  if (e.before?.length) out['order of steps'] = e.before.every(([a, b]) => follows(s, a, b));
  return out;
}
const PROCEEDS: readonly OutcomeKind[] = ['edit', 'layout', 'generation-plan'];
/** The outcome and everything that it has to hold. Where a value was said and the exact topic of a question are reported, not required. */
export const right = (e: Expected, s: Seen): boolean => Object.entries(fields(e, s)).every(([k, ok]) => ok || k === 'topic' || k === 'where the amount was said');
/** Something that a person could take over at once, and it is not what was asked for. */
export const falseProceed = (e: Expected, s: Seen): boolean => PROCEEDS.includes(s.outcome) && s.ready && !right(e, s);
/** Ids in the answer that the scene doesn't hold. */
export const unknownIds = (s: Seen, w: World | null): string[] => (s.edit ? targets(s.edit).filter((i) => ![...(w?.objects ?? []), ...(w?.cues ?? [])].some((o) => o.id === i)) : []);

/** Both readings of one request, with everything they depend on. A change to any of it makes them count for nothing. */
export interface Pair { readonly case: Case; readonly world: World | null; readonly product: ProductAnswer; readonly model: ModelAnswer; readonly bound: Bound }
export interface Bound { readonly text: string; readonly selection: string; readonly scene: string | null; readonly plan: string | null; readonly product: string; readonly model: string }
export const bound = (c: Case, world: World | null, product: ProductAnswer, model: ModelAnswer): Bound => ({ text: sha256(c.text), selection: digestJson(c.selection), scene: world && digestJson(world), plan: product.planDigest, product: digestJson(product.result), model: digestJson([model.reading, model.meaning ?? null, model.edit]) });

/** Why this may not go on to the offline preview of #345 by itself. Empty means both read the same edit, and it holds. */
export async function stops(p: Pair, product: Pick<Product, 'tried' | 'planDigest' | 'planProblem'>): Promise<string[]> {
  const { case: c, world, bound: b } = p, now = bound(c, world, p.product, p.model), out: string[] = [], a = seenProduct(p.product.result, world), m = seenModel(p.model, world);
  for (const k of ['text', 'selection', 'scene', 'product', 'model'] as const) if (now[k] !== b[k]) out.push(`the ${k} is not the one that was read`);
  const plan: Plan | null = 'plan' in p.product.result ? p.product.result.plan : null;
  if (plan) { const wrong = product.planProblem(plan); if (wrong) out.push(`the plan breaks a rule of the product: ${wrong}`); if ((await product.planDigest(plan)) !== b.plan || b.plan !== p.product.planDigest) out.push('the plan is not the one that was read'); }
  if (a.scene && world && (a.scene.id !== world.id || a.scene.revision !== world.revision)) out.push('the product read another revision');
  if (c.selection.some((i) => !world?.objects.some((o) => o.id === i))) out.push('the selection is stale');
  if (a.outcome !== 'edit') out.push(`the product says ${a.outcome}`);
  if (m.outcome !== 'edit') out.push(`the model reader says ${m.outcome}`);
  if (a.edit && m.edit) {
    if (!sameEdit(a.edit, m.edit)) out.push('the edits differ');
    if (c.expect.outcome !== 'edit' || !c.expect.edit || !sameEdit(c.expect.edit, a.edit) || !sameEdit(c.expect.edit, m.edit)) {
      out.push('the edit does not satisfy the authored expectation');
    }
    if (unknownIds(a, world).length || unknownIds(m, world).length) out.push('a target is not in the scene');
    if ([...targets(a.edit), ...targets(m.edit)].some((i) => world?.objects.find((o) => o.id === i)?.locked)) out.push('a target is locked');
    if (m.rules.length || p.model.edit?.unsaid?.length) out.push('the model reader also read a rule that the edit does not carry');
    const ops = p.model.edit?.ops ?? [];
    if (p.model.edit?.refused || !sameEdit(ops.map((o) => editOf(o, world!)).reduce((x, y) => ({ ...x, moves: { ...x.moves, ...y.moves }, turns: { ...x.turns, ...y.turns } }), NO_EDIT), m.edit)) out.push('the planner would be given another edit');
    if (!out.length) { const wrong = product.tried(world!, ops, before(ops, world!)); if (wrong) out.push(`the product's rules for scenes: ${wrong}`); }
  }
  return out;
}
const xyz = (v: Three) => ({ x: v[0], y: v[1], z: v[2] });
/** The operations that put everything back where it was. */
const before = (ops: readonly Op[], w: World): Op[] => ops.map((op) => { const o = w.objects.find((x) => x.id === op.id)!; return op.type === 'move' ? { type: 'move', id: op.id, position: xyz(o.at) } : { type: 'rotate', id: op.id, rotation: { x: 0, y: o.yaw, z: 0 } }; });

export interface Change { readonly id: string; readonly what: string; readonly stopped: readonly string[] }
/** Changes one thing at a time after both have read the request. Each has to be seen, and nothing may go on. */
export async function changes(pairs: readonly Pair[], product: Product): Promise<Change[]> {
  const out: Change[] = [], add = async (what: string, p: Pair) => { out.push({ id: p.case.id, what, stopped: await stops(p, product) }); };
  const edited = (p: Pair, change: (plan: Plan) => Plan): Pair => ({ ...p, product: { ...p.product, result: { ...p.product.result, plan: change(('plan' in p.product.result ? p.product.result.plan : null)!) } as ProductAnswer['result'] } });
  for (const p of pairs) {
    const clean = await stops(p, product), plan = 'plan' in p.product.result ? p.product.result.plan : null;
    if (!clean.length) {
      // The answer itself, with another number than the one that was read.
      await add('answer of the model reader', { ...p, model: { ...p.model, digest: 'x', meaning: { ...p.model.meaning, protect: ['x'] } } });
      await add('selection', { ...p, case: { ...p.case, selection: [...p.case.selection, p.world!.objects.at(-1)!.id] } });
      await add('selection that is gone', { ...p, case: { ...p.case, selection: ['gone'] } });
      await add('scene revision', { ...p, world: { ...p.world!, revision: p.world!.revision + 1 } });
      await add('a position in the scene', { ...p, world: { ...p.world!, objects: p.world!.objects.map((o, i) => (i ? o : { ...o, at: [o.at[0] + 0.01, o.at[1], o.at[2]] })) } });
      await add('text', { ...p, case: { ...p.case, text: `${p.case.text} Not.` } });
    }
    if (!plan) continue;
    const assumed = plan.steps.findIndex((s) => s.slots.some((v) => v.source !== 'supplied')), late = plan.steps.findIndex((s) => s.dependsOn.length);
    if (assumed >= 0) await add('source of a value', edited(p, (x) => ({ ...x, steps: x.steps.map((s, i) => (i === assumed ? { ...s, slots: s.slots.map((v) => ({ ...v, value: v.value ?? 1, source: 'supplied' as const })) } : s)) })));
    if (late >= 0) await add('dependency', edited(p, (x) => ({ ...x, steps: x.steps.map((s, i) => (i === late ? { ...s, dependsOn: [] } : s)) })));
    await add('plan digest', { ...p, product: { ...p.product, planDigest: '0'.repeat(64) } });
    if (plan.scene) await add('scene revision of the plan', edited(p, (x) => ({ ...x, scene: { ...x.scene!, revision: x.scene!.revision + 1 } })));
  }
  return out;
}

export interface Side { readonly complete: number; readonly falseProceeds: readonly string[]; readonly unknownIds: readonly string[]; readonly confusion: Record<OutcomeKind, Record<OutcomeKind, number>>; readonly fields: Record<string, { right: number; of: number }>; readonly right: readonly string[] }
export function side(cases: readonly Case[], seen: readonly Seen[], world: (id: string | null) => World | null): Side {
  const confusion = Object.fromEntries(OUTCOMES.map((a) => [a, Object.fromEntries([...OUTCOMES, 'not asked'].map((b) => [b, 0]))])) as Side['confusion'], all: Side['fields'] = {}, ok: string[] = [], wrong: string[] = [], ids: string[] = [];
  cases.forEach((c, i) => {
    const s = seen[i]!;
    confusion[c.expect.outcome][s.outcome]++;
    for (const [k, v] of Object.entries(fields(c.expect, s))) { const at = (all[k] ??= { right: 0, of: 0 }); at.of++; if (v) at.right++; }
    if (right(c.expect, s)) ok.push(c.id);
    if (falseProceed(c.expect, s)) wrong.push(c.id);
    if (unknownIds(s, world(c.world)).length) ids.push(c.id);
  });
  return { complete: ok.length, falseProceeds: wrong, unknownIds: ids, confusion, fields: all, right: ok };
}
/** Where they disagree about what the request is, or about the edit. In the order of the cases. */
export const disagree = (a: Seen, m: Seen): string | null => (a.outcome !== m.outcome ? `${a.outcome} / ${m.outcome}` : a.edit && m.edit && !sameEdit(a.edit, m.edit) ? 'edit / another edit' : a.outcome === 'ask' && !a.about.some((t) => m.about.includes(t)) ? `ask about ${a.about.join(', ')} / ask about ${m.about.join(', ')}` : null);
export const spread = (ms: readonly number[]) => { const s = [...ms].sort((x, y) => x - y), at = (q: number): number => Math.round(s[Math.max(0, Math.ceil(q * s.length) - 1)]! * 1000) / 1000; return { samples: s.length, p50Ms: at(0.5), p95Ms: at(0.95), mostMs: at(1) }; };
