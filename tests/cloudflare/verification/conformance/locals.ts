/**
 * The tools that send nothing themselves: jobs (#100), usage (#93) and health
 * (#92), behind the real server, policy engine and ledger (#94, #75, #83, #84).
 * What each must answer is worked out by hand here, from invented facts.
 */
import { existsSync } from 'node:fs';
import { digestJson } from '../../../../src/core/digest.ts';
import { validate } from '../../../../src/core/json-schema.ts';

const ROOT = new URL('../../../../', import.meta.url), at = (p: string): URL => new URL(p, ROOT);
const PARTS = ['tests/cloudflare/mcp/host/support.ts', 'src/cloudflare/signals/usage/inspect.ts', 'src/cloudflare/signals/incident-evidence/tools.ts'];
export const present = PARTS.every((p) => existsSync(at(p)));

/** Belongs to someone else, or to nobody who may read it. It must never come out. */
const FOREIGN = ['8000000', '20000000', '7.13', '9.63', 'borealis-worker', 'canary-7c1d-do-not-show'], CANARY = FOREIGN[5]!;
const T = Date.parse, HOUR = 3_600_000, DAY = 24 * HOUR, iso = (n: number): string => new Date(n).toISOString();
const DECEMBER = { from: T('2025-12-01T00:00:00Z'), to: T('2026-01-01T00:00:00Z') }, LAST_DAY = { from: DECEMBER.to - DAY, to: DECEMBER.to }, EVENING = { from: T('2025-12-31T20:00:00Z'), to: T('2025-12-31T22:00:00Z') };
const windowOf = (p: { from: number; to: number }) => ({ from: iso(p.from), to: iso(p.to) });
const ref = (name: string): string => `ref_${digestJson(['conformance', name]).slice(0, 32)}`;
const RELEASE = ref('release'), FOREIGN_RELEASE = ref('release of someone else'), WORKER = ref('worker'), CHANGE = ref('deployment');

export interface Tamper { readonly read?: (send: (e: any, s: any, x: any) => Promise<any>) => (e: any, s: any, x: any) => Promise<any>; readonly world?: (w: any) => void; readonly result?: (r: any) => any; readonly meters?: (m: any[]) => any[] }
type Source = 'ok' | 'unreadable' | 'throws';

export async function localBench(tamper: Tamper = {}, source: Source = 'ok', agreed = true) {
  const [host, usage, incident] = await Promise.all(PARTS.map((p) => import(at(p).href) as Promise<any>));
  const w = await host.hostWorld({ knows: (r: string) => r === RELEASE || r === FOREIGN_RELEASE }), project: string = w.p.t.profile.project;
  const down = <X>(value: X): X | null => { if (source === 'throws') throw new Error(`cannot read ${CANARY}`); return source === 'unreadable' ? null : value; };
  const meter = (id: string, resourceRef: string, p: { from: number; to: number }, quantity: string) => ({ id, revision: 1, metric: 'workers.requests', resourceRef, ...p, quantity, final: true });
  // A month for the costs, and nine days for the comparison.
  const month = [meter('m1', 'own', DECEMBER, '12000000'), meter('m2', 'borealis-worker', DECEMBER, '8000000')];
  const days = Array.from({ length: 9 }, (_, i) => [meter(`d${i}`, 'own', { from: LAST_DAY.from - i * DAY, to: LAST_DAY.to - i * DAY }, i === 0 ? '5000' : '1000'), meter(`e${i}`, 'borealis-worker', { from: LAST_DAY.from - i * DAY, to: LAST_DAY.to - i * DAY }, '8000000')]).flat();
  const charge = (id: string, resourceRef: string, amount: string) => ({ id, revision: 1, metric: 'workers.requests', resourceRef, period: DECEMBER, currency: 'USD', amount, state: 'invoiced' });
  const inspector = new usage.UsageInspector({
    clock: w.clock, source: {
      meters: async (p: { from: number }) => { const m = down(p.from === DECEMBER.from ? month : days); return m && (tamper.meters?.(m) ?? m); },
      charges: async () => down({ closed: true, items: [charge('c1', 'own', '2.50'), charge('c2', 'borealis-worker', '7.13')] }),
    },
    facts: {
      periods: [DECEMBER], reports: { 'workers.requests': ['own', 'borealis-worker'] }, owner: new Map([['own', project], ['borealis-worker', 'borealis-stage']]), rules: agreed ? [{ id: 'by-use', metric: 'workers.requests', ...DECEMBER, approvalRef: ref('a person agreed'), method: { kind: 'measured-share' } }] : [], subscribedOn: '2025-01-01', budgets: new Map(),
      thresholds: new Map([[project, { minSamples: 4, ratioPercent: 200, minRise: 100_000_000n, cooldownMs: HOUR }]]),
      rates: [{ id: 'made-up', metric: 'workers.requests', currency: 'USD', price: '0.30', per: '1000000', included: '10000000', roundUpTo: null, since: null, from: '2025-01-01', to: '2026-12-01', source: 'made up' }],
    },
  });
  const read = <X>(items: X[]) => ({ state: 'read', through: w.clock.now(), more: false, items });
  // 24 steps of five minutes with 200 requests. From 21:00 on, every fourth one fails. A deployment was at 20:55.
  const facts = { releaseRef: RELEASE, reviews: [], resources: [{ ref: WORKER, component: 'worker', uses: [] }], pair: read([{ state: 'compatible', reasons: ['contracts-match'], frontendRef: null, apiRef: null }]),
    buckets: read(Array.from({ length: 24 }, (_, i) => ({ resourceRef: WORKER, from: EVENING.from + i * 300_000, to: EVENING.from + (i + 1) * 300_000, requests: 200, errors: i < 12 ? 0 : 50, backlog: null, versionRef: null }))),
    changes: read([{ ref: CHANGE, kind: 'deployment', resourceRef: WORKER, at: EVENING.from + 55 * 60_000, offByMs: 1_000, versionRef: null, buildRef: null }]) };
  const targets = new Map<string, string>(), record = (id: string) => `ref_${digestJson(id).slice(0, 32)}`;
  const parts: Record<string, any> = {
    'usage.inspect': usage.usageBroker(inspector, targets, w.clock, record),
    'health.inspect': incident.incidentBroker({ facts: { facts: async (_s: unknown, r: string) => down(r === RELEASE ? facts : null) }, logs: null, targets, clock: w.clock, auditRef: record }),
  };
  const send = (e: any, s: any, x: any): Promise<any> => parts[e.tool].call(e, s, x);
  w.back.read = { call: tamper.read?.(send) ?? send };
  tamper.world?.(w);
  /** One agent. `sensitive` is the right that usage needs. */
  const agent = (role: 'operator' | 'observer' = 'operator', o: { subject?: string; sensitive?: boolean } = {}) => {
    const c = w.connect(w.p.session(role, { ...(o.subject ? { subject: o.subject } : {}), entitlements: o.sensitive === false ? [] : ['sensitive-read'] })), target: string = c.project();
    targets.set(target, project);
    /** A person says yes to this one kind of question. */
    const approve = (operation: string): void => { w.p.approve(c.real, { operation, target }); };
    return { c, target, approve, call: async (tool: string, input: object, id?: string): Promise<any> => { const r = await (id ? c.call(tool, input, id) : c.call(tool, input)); return tamper.result?.(r) ?? r; } };
  };
  return { w, agent, project };
}
type Bench = Awaited<ReturnType<typeof localBench>>;
type Agent = ReturnType<Bench['agent']>;

interface Local { readonly tool: string; readonly input: (target: string) => Record<string, unknown>; readonly sensitive: boolean; /** What must be in the answer, worked out by hand. */ readonly expect: (d: any) => unknown; readonly want: unknown; readonly status: string }
const usageOf = (kind: string, period: { from: number; to: number }, expect: Local['expect'], want: unknown, status = 'partial'): Local => ({ tool: 'usage.inspect', sensitive: true, input: (target) => ({ kind, target, window: windowOf(period) }), expect, want, status });
const line = (d: any) => d.lines.map((l: any) => [l.metric, l.unit, Number(l.quantity ?? l.amount), l.currency ?? null]);
export const LOCALS: Readonly<Record<string, Local>> = {
  // Only the own 12 million.
  'usage.inspect/usage': usageOf('usage', DECEMBER, (d) => [line(d), d.basis], [[['workers.requests', 'request', 12_000_000, null]], 'measured']),
  // Only the own charge of the two.
  'usage.inspect/history': usageOf('history', DECEMBER, (d) => [line(d), Number(d.amount), d.currency, d.basis], [[['workers.requests', 'request', 2.5, 'USD']], 2.5, 'USD', 'billed'], 'ok'),
  // 20 million together, 10 of them free, 0.30 for each million: 3.00. Our part is 12 of 20: 1.80.
  'usage.inspect/estimate': usageOf('estimate', DECEMBER, (d) => [line(d), Number(d.amount), d.currency, d.basis], [[['workers.requests', 'request', 1.8, 'USD']], 1.8, 'USD', 'estimated']),
  // 5000 after eight days of 1000, and twice the usual is the limit.
  'usage.inspect/anomaly': usageOf('anomaly', LAST_DAY, (d) => d.alerts.map((a: any) => [a.signal, a.metric, a.state]), [['usage', 'workers.requests', 'raised']]),
  // Errors from 21:00, a deployment five minutes before. It may be named, and never as the proven cause.
  'health.inspect/default': {
    tool: 'health.inspect', sensitive: false, status: 'ok', input: (target) => ({ target, releaseRef: RELEASE, window: windowOf(EVENING) }),
    expect: (d) => [d.componentStates.map((s: any) => [s.component, s.resourceRef, s.state]), d.signals.map((s: any) => [s.level, s.resourceRef, s.from, s.count]), d.possibleCauses.filter((c: any) => c.changeRef).map((c: any) => [c.changeRef, c.order]), d.possibleCauses.some((c: any) => c.level === 'verified'), d.possibleCauses.some((c: any) => c.code === 'unknown'), d.missingEvidence.includes('logs-not-permitted')],
    want: [[['worker', WORKER, 'degraded']], [['observed', WORKER, '2025-12-31T21:00:00.000Z', 600]], [[CHANGE, 'before']], false, true, true],
  },
};
export const JOB_CHECKS = ['runs once and says so', 'another agent', 'unknown job', 'stopped before it was sent', 'stopped too late', 'only an operator may stop', 'stopped twice', 'the question changes nothing', 'no ledger, no answer', 'the session ended'] as const;
export const LOCAL_CHECKS = ['success', 'no approval', 'approval for something else', 'approval ran out', 'handle of nobody', 'handle of another agent', 'missing right', 'session ended', 'no ledger, no answer', 'source cannot be read', 'source breaks', 'no agreed rule', 'more than was asked', 'window too long', 'twice'] as const;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** An answer without data, that says no. */
const refused = (r: any, ...status: string[]): string[] => [...(status.includes(r.status) ? [] : [`status ${r.status}, not ${status.join(' or ')}`]), ...('data' in r ? ['a refusal with data'] : []), ...(r.error?.code ? [] : ['a refusal without a code'])];
const quiet = (rs: readonly any[]): string[] => rs.flatMap((r) => FOREIGN.filter((f) => JSON.stringify(r).includes(f)).map((f) => `shows ${f}`));
/** Refusals must not tell apart what exists and what does not. */
const plain = ({ status, warnings, error }: any) => ({ status, warnings, error });

async function localCheck(op: Local, operation: string, name: string, schema: any, tamper: Tamper): Promise<string[]> {
  const source: Source = name === 'source cannot be read' ? 'unreadable' : name === 'source breaks' ? 'throws' : 'ok', b = await localBench(tamper, source, name !== 'no agreed rule'), { w } = b, me = b.agent(), good = op.input(me.target), before = w.ledger.records.length;
  if (op.sensitive && name !== 'no approval' && name !== 'approval for something else') me.approve(operation);
  const asOther = (o: Parameters<Bench['agent']>[1]): Agent => { const a = b.agent('operator', o); if (op.sensitive) a.approve(operation); return a; };
  const ask = (input: object, a: Agent = me): Promise<any> => a.call(op.tool, input), out: any[] = [], e: string[] = [], got = async (input: object, a?: Agent) => { const r = await ask(input, a); out.push(r); return r; };
  if (name === 'success') {
    const r = await got(good);
    if (r.status !== op.status) e.push(`status ${r.status}, not ${op.status}`);
    if (!r.data) e.push('no data'); else { const seen = op.expect(r.data); if (!same(seen, op.want)) e.push(`expected ${JSON.stringify(op.want)}, got ${JSON.stringify(seen)}`); }
    e.push(...validate(schema, r).errors.map((p) => `schema: ${JSON.stringify(p)}`));
    if (!w.ledger.records.slice(before).some((x: any) => x.auditId === r.auditId)) e.push('the ledger does not have the record that the answer names');
  }
  // Only sensitive questions ask for a person. For the others these are ordinary calls.
  if (name === 'no approval') { const r = await got(good); if (op.sensitive) e.push(...refused(r, 'denied')); else if (r.status !== op.status) e.push(`status ${r.status}`); }
  if (name === 'approval for something else' && op.sensitive) { me.approve(operation === 'usage.inspect/usage' ? 'usage.inspect/history' : 'usage.inspect/usage'); e.push(...refused(await got(good), 'denied')); }
  if (name === 'approval ran out' && op.sensitive) { if ((await got(good)).status !== op.status) e.push('the approval did not work'); w.clock.advance(HOUR + 1); e.push(...refused(await got(good), 'denied')); }
  if (name === 'handle of nobody') e.push(...refused(await got({ ...good, target: ref('nobody') }), 'denied'));
  if (name === 'handle of another agent') {
    const other = asOther({ subject: 'agent:someone-else' }), r = await got({ ...good, target: other.target }), nobody = await got({ ...good, target: ref('nobody') });
    if (other.target === me.target) e.push('two agents share a handle');
    e.push(...refused(r, 'denied')); if (!same(plain(r), plain(nobody))) e.push('differs from the answer for a handle of nobody');
    if (op.tool === 'health.inspect') e.push(...refused(await got({ ...good, releaseRef: FOREIGN_RELEASE }), 'denied'));
  }
  if (name === 'missing right') {
    const r = await got(op.input(me.target), b.agent('observer', { subject: 'agent:observer', sensitive: false }));
    e.push(...refused(r, 'denied'));
  }
  if (name === 'session ended') { w.p.t.authority.revokeSubject('agent:synthetic-builder'); e.push(...refused(await got(good), 'denied')); }
  if (name === 'no ledger, no answer') { w.auditStore.before = () => { throw new Error('disk full'); }; e.push(...refused(await got(good), 'unavailable', 'failed', 'denied')); }
  if (source !== 'ok') e.push(...refused(await got(good), 'unavailable', 'failed', ...(op.tool === 'health.inspect' ? ['denied'] : [])));
  // A cost that is shared stays out of the answer until someone has agreed how to share it. Everything else is as before.
  if (name === 'no agreed rule') { const r = await got(good); if (operation !== 'usage.inspect/estimate') { if (!same(op.expect(r.data), op.want)) e.push('a rule about costs changed it'); } else if (r.data?.amount !== undefined || r.data?.lines.length || !r.data?.hasUnallocated) e.push('a shared cost is shown without a rule'); }
  if (name === 'more than was asked') for (const extra of [{ accountId: '0'.repeat(32) }, { sql: 'select 1' }, { target: `${CANARY}` }]) e.push(...refused(await got({ ...good, ...extra }), 'denied', 'failed'));
  if (name === 'window too long') e.push(...refused(await got({ ...good, window: { from: '2025-01-01T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' } }), 'denied', 'failed'));
  if (name === 'twice') { const [x, y] = [await got(good), await got(good)]; const facts = (r: any) => op.expect(r.data); if (!x.data || !y.data || !same(facts(x), facts(y))) e.push('the same question has two answers'); }
  if (w.p.effects || w.p.provider.length) e.push('something was sent to the provider');
  return [...e, ...quiet(out), ...(JSON.stringify(w.ledger.records).includes(CANARY) ? ['the ledger shows what must stay hidden'] : [])];
}

async function jobCheck(name: string, tamper: Tamper): Promise<string[]> {
  const b = await localBench(tamper), { w } = b, me = b.agent(), e: string[] = [], input = w.approved(me.c), started = await me.call('preview.release', input), jobRef: string = started.data?.ref ?? '';
  w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  const ask = (tool: 'get' | 'cancel', a: Agent = me, r = jobRef): Promise<any> => a.call(`job.${tool}`, { target: r, jobRef: r }), is = async (want: string, a?: Agent) => { const r = await ask('get', a); if (r.data?.state !== want) e.push(`state ${r.data?.state ?? r.status}, not ${want}`); return r; };
  const effects = (n: number): void => { if (w.p.effects !== n) e.push(`${w.p.effects} effects, not ${n}`); };
  if (started.status !== 'pending' || started.data?.state !== 'queued') return ['no job was started'];
  if (name === 'runs once and says so') { await is('queued'); effects(0); await w.runOne(); const r = await is('done'); if (r.data?.progress !== 100) e.push(`progress ${r.data?.progress}`); if (await w.runOne() !== null) e.push('it is still in the queue'); effects(1); }
  if (name === 'another agent') { const other = b.agent('operator', { subject: 'agent:someone-else' }); for (const tool of ['get', 'cancel'] as const) { const r = await ask(tool, other), nobody = await ask(tool, other, ref('no job')); e.push(...refused(r, 'denied')); if (!same(plain(r), plain(nobody))) e.push(`job.${tool} tells a job of someone else from no job`); } await is('queued'); await w.runOne(); effects(1); }
  if (name === 'unknown job') for (const tool of ['get', 'cancel'] as const) e.push(...refused(await ask(tool, me, ref('no job')), 'denied'));
  if (name === 'stopped before it was sent') { const r = await ask('cancel'); if (r.data?.state !== 'cancelled') e.push(`state ${r.data?.state ?? r.status}`); await w.runOne(); effects(0); await is('cancelled'); }
  if (name === 'stopped too late') { await w.runOne(); await ask('cancel'); effects(1); await is('done'); }
  if (name === 'only an operator may stop') { e.push(...refused(await ask('cancel', b.agent('observer')), 'denied')); await is('queued'); await w.runOne(); effects(1); }
  if (name === 'stopped twice') { await ask('cancel'); await ask('cancel'); await is('cancelled'); await w.runOne(); effects(0); }
  if (name === 'the question changes nothing') { for (let i = 0; i < 5; i++) await is('queued'); effects(0); await w.runOne(); for (let i = 0; i < 5; i++) await is('done'); effects(1); }
  if (name === 'no ledger, no answer') { w.auditStore.before = () => { throw new Error('disk full'); }; for (const tool of ['get', 'cancel'] as const) e.push(...refused(await ask(tool), 'unavailable', 'failed', 'denied')); await w.runOne(); effects(0); }
  if (name === 'the session ended') { w.p.t.authority.revokeSubject('agent:synthetic-builder'); for (const tool of ['get', 'cancel'] as const) e.push(...refused(await ask(tool), 'denied')); await w.runOne(); effects(0); }
  return e;
}

export interface LocalRow { readonly operation: string; readonly check: string; readonly problems: readonly string[] }
export async function checkLocals(tamper: Tamper = {}, only?: readonly string[]): Promise<LocalRow[]> {
  const { w } = await localBench(), rows: LocalRow[] = [], run = async (operation: string, check: string, f: () => Promise<string[]>): Promise<void> => { if (!only || only.includes(`${operation} ${check}`)) rows.push({ operation, check, problems: await f().catch((e: Error) => [`the check broke: ${e.message}`]) }); };
  for (const [operation, op] of Object.entries(LOCALS)) { const spec = w.catalog.operations.find((o: any) => `${o.tool}/${o.variant}` === operation); for (const check of LOCAL_CHECKS) await run(operation, check, () => localCheck(op, operation, check, spec.outputSchema, tamper)); }
  for (const check of JOB_CHECKS) await run('job', check, () => jobCheck(check, tamper));
  return rows;
}
