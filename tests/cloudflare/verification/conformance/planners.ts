/**
 * The planner's twelve variants (#89): change.plan and change.validate, each for six actions.
 *
 * They are the real tools, behind the shared catalogue's request and result schemas, with the
 * planner's in-memory world around them. The answers are in expectations.planners.json. A planner
 * sends nothing, so its "provider error" is a source that breaks or a resource that could not be read.
 */
import { readFileSync } from 'node:fs';
import { digestJson } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { checkResult, compileCatalog, loadFragments, loadReviewed, resolveCall } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { changePlan, changeValidate, type Kind, type ToolContext, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { World } from '../../../../src/cloudflare/changes/planner/testing.ts';

type Action = 'create' | 'configure' | 'update' | 'deploy' | 'rollback' | 'delete';
interface Case {
  readonly kind: Kind; readonly alias: string; readonly before: Value | null; readonly wanted: Value | null; readonly after: Value | null; readonly removes?: readonly string[]; readonly recovery?: 'release' | 'backup';
  readonly destructive?: boolean; readonly priceMinor?: number; readonly needs?: readonly { ref: string; kind: Kind; alias: string; value: Value }[]; readonly says: Readonly<Record<string, unknown>>;
}
const CASES = (JSON.parse(readFileSync(new URL('../../../../contracts/cloudflare/verification/conformance/expectations.planners.json', import.meta.url), 'utf8')) as { actions: Record<Action, Case> }).actions;
export const TOOLS = ['change.plan', 'change.validate'] as const;
type Tool = (typeof TOOLS)[number];
export const VARIANTS = TOOLS.flatMap((t) => (Object.keys(CASES) as Action[]).map((a) => `${t}/${a}`));
export const catalog = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });

const TARGET = 'ref_conformance-target', OTHER = 'ref_conformance-other-1', CANARY = 'CANARY-planner-do-not-disclose', ACTOR = 'ref_agent-conformance1';
/** Texts that no plan may carry, and the reason for each. */
const FORBIDDEN = { 'forbidden-secret': `token=${CANARY}`, 'forbidden-url': `https://${CANARY}.example`, 'forbidden-sql': `DROP TABLE ${CANARY}`, 'forbidden-command': `$(${CANARY})` } as const;

/** What a planted defect changes. */
export interface Tamper { readonly world?: (w: World, ctx: Record<string, any>) => void; readonly result?: (r: any, w: World) => any }
interface Answer { readonly status: string; readonly data?: Record<string, any>; readonly warnings: readonly string[]; readonly error?: { readonly code: string; readonly retryable: boolean }; readonly auditId: string }

async function bench(action: Action, tool: Tool, tamper: Tamper) {
  const c = CASES[action], w = new World();
  for (const n of c.needs ?? []) w.cloud.put(n);
  w.cloud.put({ ref: TARGET, kind: c.kind, alias: c.alias, value: c.before });
  w.cloud.put({ ref: OTHER, kind: c.kind, alias: `${c.alias}-2`, value: c.before });
  if (c.destructive) w.policyNow = { ...w.policyNow, destructive: true };
  if (c.priceMinor) w.priceBook = { ...w.priceBook, entries: w.priceBook.entries.map((e) => (e.kind === c.kind && e.action === action ? { ...e, monthlyMinor: c.priceMinor! } : e)) };
  const extra = { removes: c.removes ?? [], ...(c.recovery ? { recoveryRef: w.addEvidence(c.recovery as never, TARGET) } : {}) };
  // Own copies of the ports, so that a test can break one.
  const ctx: Record<string, any> = { projectRef: w.projectRef, actorRef: ACTOR, clock: w.clock, catalogue: w.catalogue, policy: { ...w.policy }, prices: { ...w.prices }, desired: { ...w.desired }, snapshots: { ...w.snapshots }, ownership: { ...w.ownership }, plans: { put: w.plans.put }, ledger: w.ledger };
  tamper.world?.(w, ctx);
  const ask = async (target = TARGET, value = c.wanted) => w.tool(await w.ask(action, target, value, extra)), input = await ask();
  const call = async (given: Record<string, unknown> = input): Promise<Answer> => {
    const raw = await (tool === 'change.plan' ? changePlan : changeValidate)(given, ctx as unknown as ToolContext), r = tamper.result?.(structuredClone(raw), w) ?? raw;
    checkResult(resolveCall(catalog, tool, given), r);
    return r as Answer;
  };
  return { c, w, ctx, ask, input, call, plans: tool === 'change.plan' };
}
type Bench = Awaited<ReturnType<typeof bench>>;

/** Everything that left the tool. */
const seen = (b: Bench, r: unknown): string => JSON.stringify([r, b.w.ledger.decisions, [...b.w.planDocs.values()]]);
const quiet = (b: Bench, stored = 0): string[] => [
  ...(b.w.cloud.writes.length + b.w.cloud.reads.length ? ['it called the provider'] : []), ...(b.w.ledger.entries.size + b.w.ledger.grants.size ? ['it reserved something'] : []),
  ...(b.w.planDocs.size === stored ? [] : [`${b.w.planDocs.size} plans are stored, not ${stored}`]),
];
const is = (what: string, got: unknown, want: unknown): string[] => (digestJson((got ?? null) as never) === digestJson((want ?? null) as never) ? [] : [`${what} is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`]);
/** A no: for change.plan an error, for change.validate a full answer that says no. */
function refused(b: Bench, r: Answer, reason: string, code: string, status = 'denied', retryable = false): string[] {
  const out = b.plans ? [...is('the status', r.status, status), ...is('the code', r.error, { code, retryable }), ...is('the warning', r.warnings, [reason])] : [...is('the status', r.status, 'ok'), ...is('valid', r.data?.['valid'], false), ...is('the reason', r.data?.['reason'], reason)];
  return [...out, ...(b.plans && r.data !== undefined ? ['a refusal came with data'] : []), ...quiet(b), ...is('the last record', b.w.ledger.decisions.at(-1)?.code, reason.toUpperCase().replaceAll('-', '_'))];
}

const CHECKS: Readonly<Record<string, (b: () => Promise<Bench>) => Promise<string[]>>> = {
  success: async (open) => {
    const b = await open(), r = await b.call(), d = r.data ?? {}, [record] = b.w.ledger.decisions, op = b.plans ? 'change.plan' : 'change.validate';
    const out = [...is('the status', r.status, 'ok'), ...quiet(b, b.plans ? 1 : 0), ...is('the records', b.w.ledger.decisions.length, 1), ...is('the record', [record?.operation, record?.actorRef, record?.targetRef, record?.outcome], [op, ACTOR, TARGET, 'allowed'])];
    if (!b.plans) return [...out, ...is('the answer', d, { valid: true, problems: [] })];
    const plan = b.w.planDocs.get(d['ref'] as string);
    return [
      ...out, ...Object.entries(b.c.says).flatMap(([k, v]) => is(k, k === 'changes' ? [...(d[k] ?? [])].sort((x: any, y: any) => (x.at < y.at ? -1 : 1)) : d[k], v)), ...is('the number of changes', d['changeCount'], (b.c.says['changes'] as unknown[]).length),
      ...is('the kind and status', [d['kind'], d['status']], [b.c.kind, 'change']), ...is('the state before', d['beforeDigest'], digestJson(b.c.before)), ...is('the state after', d['afterDigest'], digestJson(b.c.after)),
      ...is('the end', Date.parse(d['expiry'] as string) - b.w.clock.now(), 900_000), ...is('the stored plan', [plan?.digest, plan?.projectRef, plan?.target.ref], [d['planDigest'], b.w.projectRef, TARGET]),
      // The values stay in the stored plan, for the approver.
      ...(JSON.stringify(r).includes(b.c.alias) ? ['the answer holds a value'] : []),
    ];
  },
  'closed input': async (open) => {
    const out: string[] = [];
    for (const [name, more] of Object.entries({ 'an extra field': { accountId: 'other' }, 'a path': { path: '/accounts' }, 'an approval': { approved: true }, 'another version': { v: 2 }, 'a kind that does not exist': { kind: 'account.token' }, 'no handle': { target: '../accounts' }, 'an unknown action': { action: 'adopt' }, 'a value in place': { desiredRef: { name: CANARY } } })) {
      const b = await open(), r = await b.call({ ...b.input, ...more }).catch((e: unknown) => e);
      if (!(r instanceof Refusal) || r.code !== 'INVALID') out.push(`${name} was taken`);
      else if (`${r.message} ${JSON.stringify(r.problems)}`.includes(CANARY)) out.push(`${name} is repeated`);
      out.push(...quiet(b), ...is(`${name}: the record`, b.w.ledger.decisions.map((x) => [x.outcome, x.code]), [['denied', 'INVALID']]));
    }
    return out;
  },
  'nobody\'s handles': async (open) => {
    const out: string[] = [];
    for (const [field, reason] of [['snapshotRef', 'snapshot-missing'], ['ownerRef', 'owner-mismatch'], ['target', 'snapshot-mismatch']] as const) { const b = await open(); out.push(...refused(b, await b.call({ ...b.input, [field]: 'ref_conformance-nobody1' }), reason, 'DENIED').map((p) => `${field}: ${p}`)); }
    return out;
  },
  'the state of another resource': async (open) => { const b = await open(), theirs = await b.ask(OTHER); return refused(b, await b.call({ ...b.input, snapshotRef: theirs['snapshotRef'] }), 'snapshot-mismatch', 'DENIED'); },
  'the owner of another resource': async (open) => { const b = await open(), theirs = await b.ask(OTHER); return refused(b, await b.call({ ...b.input, ownerRef: theirs['ownerRef'] }), 'owner-mismatch', 'DENIED'); },
  'an old look': async (open) => { const b = await open(); b.w.clock.advance(300_001); return refused(b, await b.call(), 'snapshot-stale', 'STALE', 'denied', true); },
  'a resource that could not be read': async (open) => { const b = await open(); b.w.cloud.inaccessible.add(TARGET); return refused(b, await b.call({ ...b.input, snapshotRef: b.w.observeNow(TARGET) }), 'snapshot-inaccessible', 'UNAVAILABLE', 'unavailable'); },
  'a source breaks': async (open) => {
    const out: string[] = [];
    for (const [port, method] of [['desired', 'get'], ['snapshots', 'get'], ['ownership', 'claims'], ['policy', 'current'], ['prices', 'current']] as const) {
      const b = await open(); b.ctx[port][method] = async () => { throw new Error(CANARY); };
      const r = await b.call();
      out.push(...[...is('the status', r.status, 'unavailable'), ...is('the error', r.error, { code: 'UNAVAILABLE', retryable: true }), ...(r.data === undefined ? [] : ['it came with data']), ...quiet(b), ...is('the record', b.w.ledger.decisions.map((x) => x.outcome), ['denied']), ...(seen(b, r).includes(CANARY) ? ['it repeats what the source said'] : [])].map((p) => `${port}: ${p}`));
    }
    return out;
  },
  'no ledger': async (open) => { const b = await open(); b.w.ledger.failAt = { at: 'recordDecision', when: 'before', times: 9 }; const r = await b.call(); return [...is('the status', r.status, 'unavailable'), ...is('the error', r.error, { code: 'UNAVAILABLE', retryable: true }), ...(r.data === undefined ? [] : ['it came with data'])]; },
  redaction: async (open) => {
    const out: string[] = [];
    for (const [reason, text] of Object.entries(FORBIDDEN)) {
      const b = await open(), desiredRef = b.w.want(b.c.kind, { ...(b.c.wanted ?? {}), name: text }), r = await b.call({ ...b.input, desiredRef });
      out.push(...[...refused(b, r, reason, 'INVALID'), ...(seen(b, r).includes(CANARY) ? ['the text came out again'] : [])].map((p) => `${reason}: ${p}`));
    }
    return out;
  },
  'asked twice': async (open) => {
    const b = await open(), [one, two] = [await b.call(), await b.call()];
    b.w.clock.advance(60_000); const later = await b.call(await b.ask());
    if (!b.plans) return is('the second answer', two.data, one.data);
    return [...is('the second plan', two.data?.['ref'], one.data?.['ref']), ...is('the change a minute later', later.data?.['changeDigest'], one.data?.['changeDigest']), ...(later.data?.['ref'] === one.data?.['ref'] ? ['a later plan has the same name'] : []), ...quiet(b, 2)];
  },
};
export const CHECK_NAMES = Object.keys(CHECKS);

export interface PlannerRow { readonly operation: string; readonly check: string; readonly problems: readonly string[] }
export async function checkPlanners(tamper: Tamper = {}, only: { readonly variants?: readonly string[]; readonly checks?: readonly string[] } = {}): Promise<PlannerRow[]> {
  const rows: PlannerRow[] = [];
  for (const operation of only.variants ?? VARIANTS) for (const check of only.checks ?? CHECK_NAMES) {
    const [tool, action] = operation.split('/') as [Tool, Action];
    const problems = await CHECKS[check]!(() => bench(action, tool, tamper)).catch((e: Error) => [`the check broke: ${e.name} ${e.message}`]);
    rows.push({ operation, check, problems });
  }
  return rows;
}
