// The server and the job manager on the real catalogue, sessions, policy and ledger. Only the provider is invented.
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import type { ManualClock } from '../../../../src/core/clock.ts';
import { type Fragment, FRAGMENT_SCHEMA, object, operation, pair, REF, request } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { AuditedPolicy, type EffectResult, type JournalStore, Ledger, MemoryJournal, ProviderRefused } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { Catalog } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import type { DispatchContext } from '../../../../src/cloudflare/identity/policy/index.ts';
import { reviewedCatalog, syntheticFragment, SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';
import { type TrustedSession as RealSession, TrustStore } from '../../../../src/cloudflare/identity/profile/index.ts';
import { seededIds, syntheticKey } from '../../../../src/cloudflare/identity/profile/synthetic.ts';
import jobs from '../../../../src/cloudflare/mcp/jobs/fragment.ts';
import { auditedEffects, authorityTargets } from '../../../../src/cloudflare/mcp/jobs/host.ts';
import { JobJournal } from '../../../../src/cloudflare/mcp/jobs/journal.ts';
import { JobManager } from '../../../../src/cloudflare/mcp/jobs/manager.ts';
import type { BrokerPort, Result } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { Gateway } from '../../../../src/cloudflare/mcp/server/gateway.ts';
import { auditedReads, enginePolicy, HostSessions, ledgerAudit, profileBudget } from '../../../../src/cloudflare/mcp/server/host.ts';
import { compileRegistry, fromCatalog } from '../../../../src/cloudflare/mcp/server/registry.ts';
import incident from '../../../../src/cloudflare/signals/incident-evidence/fragment.ts';
import usage from '../../../../src/cloudflare/signals/usage/fragment.ts';

export const OWN: readonly Fragment[] = [jobs, usage, incident];
const evidence = { kind: 'synthetic' as const, source: 'Scenographist/model issue 100', readOn: '2026-12-24', sha256: sha256('synthetic evidence') };
/** An invented deployment that takes a plan, in the form of #96. */
const change: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'host-synthetic', issue: 100, seed: false, extends: [],
  operations: [operation({
    tool: 'preview.release', variant: 'traffic', discriminator: 'action', description: 'Synthetic change for tests.', input: { properties: { planRef: REF } }, data: object({ ref: REF }), projection: { collection: null, fields: [{ from: '/id', to: 'ref', transform: 'ref' }], supplied: [] },
    provider: { kind: 'rest', method: 'POST', path: '/accounts/{account_id}/workers/scripts/{id}/deployments', params: { account_id: 'account.id', id: 'target.id' }, query: {}, body: { templateId: 'synthetic', templateSha256: sha256('synthetic template'), values: {} } },
    permissions: { auth: 'account-token', candidates: [{ group: 'Workers Scripts Write', scope: 'account' }], evidence }, scope: { boundary: 'account', targets: ['worker', 'pages-project'] }, effect: 'write', paging: null,
    budget: { rateClass: 'synthetic', deadlineMs: 5_000, calls: 1, responseBytes: 1_024 }, feature: { state: 'offline', reason: null }, source: evidence, examples: pair(request('target', { action: 'traffic', planRef: 'ref_example-plan00000000' }), { ref: 'ref_example-target00000' }),
  })],
};
export const requestId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
export type Answer = 'ok' | 'refused' | 'lost-after' | 'lost-before' | 'crash-after' | 'crash-before';

/** What a restart finds. */
interface Past { readonly p: SyntheticPolicy; readonly clock: ManualClock; readonly auditStore: JournalStore; readonly queueStore: JournalStore }
export interface Options { readonly after?: Past; readonly audit?: JournalStore; readonly queue?: JournalStore; readonly extra?: readonly Fragment[]; readonly knows?: (ref: string) => boolean }
export type World = Awaited<ReturnType<typeof hostWorld>>;
let worlds = 0, usual: Catalog | null = null;
export async function hostWorld({ after, audit = after?.auditStore ?? new MemoryJournal(), queue = after?.queueStore ?? new MemoryJournal(), extra = [], knows = () => false }: Options = {}) {
  const name = `host ${++worlds}`, catalog = extra.length ? reviewedCatalog([syntheticFragment, change, ...OWN, ...extra]) : (usual ??= reviewedCatalog([syntheticFragment, change, ...OWN]));
  let ledger!: Ledger, reader: RealSession | null = null, answer: Answer = 'ok', ids = 0;
  const p = new SyntheticPolicy('alpha', { environment: 'production', seed: name, catalog, ...(after ? { clock: after.clock } : {}), policy: { reservations: { consume: (r) => ledger.consume(r) } } }), { authority, profile } = p.t, clock = p.t.clock as ManualClock;
  // The provider outlives the broker, and so do stored plans.
  if (after) { for (const [k, v] of after.p.state) p.state.set(k, v); for (const [k, v] of after.p.plans) p.plans.set(k, v); p.provider.push(...after.p.provider); }
  ledger = await Ledger.open({ store: audit, project: profile.project, environment: profile.environment, clock, elapsed: () => clock.now(), ids: seededIds(name) });
  const plan = (_: RealSession, ref: string) => p.plans.get(ref) ?? null, newId = (): string => digestJson([name, ids++]).slice(0, 32);
  const audited = new AuditedPolicy({ engine: p.engine, ledger, authority, clock, plan, operators: new TrustStore([{ keyId: 'operator-key', role: 'operator', issuer: 'person:owner', publicKey: syntheticKey('audit operator').publicKey }]) }), sessions = new HostSessions(authority, clock);
  const policy = enginePolicy({ engine: p.engine, authority, catalog, sessions, plan, knows: (s, ref) => knows(ref) || manager.knows(s, ref) }), budget = profileBudget({ authority, sessions, clock }), record = ledgerAudit(ledger, () => authority.challenge().policyRevision);
  const effect = async (c: DispatchContext): Promise<EffectResult<unknown>> => {
    if (answer === 'refused') throw new ProviderRefused();
    if (answer === 'lost-before') throw new Error('connection reset');
    if (answer === 'crash-before') return new Promise(() => {});
    p.provider.push('effect'); p.state.set(c.target.alias, c.plan!.afterDigest);
    if (answer === 'crash-after') return new Promise(() => {});
    if (answer === 'lost-after') throw new Error('timeout');
    return { value: { done: true } };
  };
  const jobs = await JobJournal.open({ store: queue, clock, project: profile.project, environment: profile.environment });
  const adapter = auditedEffects({ audited, ledger, engine: p.engine, authority, sessions, reader: () => reader, queue: jobs, effect });
  const manager: JobManager = new JobManager({ clock, policy, holds: sessions.holds, audit: record, ledger: jobs, adapter, targets: authorityTargets(authority, sessions), newId });
  const reads: string[] = [];
  /** Replace it to put another adapter behind the server. */
  const back: { read: BrokerPort } = { read: { async call(e): Promise<Result> { reads.push(e.tool); return { v: 1, requestId: String(e.input['requestId']), status: 'ok', data: { ref: 'ref_example-target00000' }, evidenceRefs: [], observedAt: new Date(clock.now()).toISOString(), warnings: [], auditId: 'ref_adapter-record-0000' }; } } };
  const rest = auditedReads({ audited, sessions, catalog, clock, read: { call: (e, s, x) => back.read.call(e, s, x) } });
  const broker: BrokerPort = { call: (e, s, x) => (e.tool === 'job.get' ? manager.get(String(e.input['jobRef']), String(e.input['target']), s, String(e.input['requestId']), 'ref_job-get-has-no-own') : rest.call(e, s, x)) };
  const registry = compileRegistry(fromCatalog(catalog, 'production'));
  /** One connection of one agent, as the launcher would make it. */
  const connect = (real: RealSession) => {
    const { session, port } = sessions.open(real), gateway = new Gateway({ registry, session: port, policy, broker, audit: record, clock, effects: manager, budget, newId });
    let n = 0;
    return { real, session, gateway, target: (alias: string) => p.target(real, alias), project: () => authority.resolve(real, { kind: 'project', alias: profile.project }).ref, call: async (tool: string, input: object, id = `${name} ${gatewayCount} ${n++}`): Promise<Result> => (await gateway.invoke(tool.replace('.', '_'), { v: 1, requestId: uuid(id), ...input })).result };
  };
  /** Moves the clock on until the work ends. */
  const drive = async <T>(work: Promise<T>): Promise<T> => { let done = false; work.then(() => { done = true; }, () => { done = true; }); for (let i = 0; i < 500; i++) { for (let k = 0; k < 5; k++) await flush(); if (done) return work; clock.advance(1_000); } throw new Error('the work did not end'); };
  const world = {
    p, clock, catalog, registry, ledger, audited, sessions, record, rest, adapter, jobs, manager, policy, connect, reads, back, drive, auditStore: audit, queueStore: queue, setReader: (s: RealSession | null) => { reader = s; }, setAnswer: (a: Answer) => { answer = a; },
    /** One job from the queue, to its end. */
    runOne: async () => { const lease = await manager.lease(); return lease && drive(manager.work(lease)); },
    /** A connection with an approved deployment of `alias`. */
    approved(c: ReturnType<typeof connect>, alias = 'api') { const a = p.planned(c.real, 'preview.release/traffic', alias); p.approve(c.real, a); return { action: 'traffic', target: a.target, planRef: a.planRef }; },
    events: () => ledger.records.map((r) => `${r.event}${r.reason ? `:${r.reason}` : ''}`), get effects() { return p.effects; },
  };
  return world;
}
let gatewayCount = 0;
const uuid = (seed: string): string => { gatewayCount++; const h = digestJson([seed, gatewayCount]); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
export const job = (r: Result): string => (r.data as { ref: string }).ref;
export const state = (r: Result): string => (r.data as { state: string }).state;
