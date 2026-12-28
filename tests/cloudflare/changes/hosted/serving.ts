// One process that serves an agent over MCP and carries out its real changes as jobs.
import assert from 'node:assert/strict';
import { carries, changeJobs, type Carry, knowsApproval, type ReleaseDocuments } from '../../../../src/cloudflare/changes/hosted/index.ts';
import type { Kind } from '../../../../src/cloudflare/changes/planner/index.ts';
import type { ManualClock } from '../../../../src/core/clock.ts';
import { type JournalStore, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { authorityTargets } from '../../../../src/cloudflare/mcp/jobs/host.ts';
import { JobJournal } from '../../../../src/cloudflare/mcp/jobs/journal.ts';
import { JobManager } from '../../../../src/cloudflare/mcp/jobs/manager.ts';
import type { BrokerPort, Result } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { Gateway } from '../../../../src/cloudflare/mcp/server/gateway.ts';
import { enginePolicy, HostSessions, ledgerAudit, profileBudget } from '../../../../src/cloudflare/mcp/server/host.ts';
import { compileRegistry, fromCatalog } from '../../../../src/cloudflare/mcp/server/registry.ts';
import { openQueues } from './queues.ts';
import { catalog, type HostedWorld, requestId } from './support.ts';

export const MINUTE = 60_000, flush = (): Promise<void> => new Promise((r) => setImmediate(r));
export type Queues = Awaited<ReturnType<typeof openQueues>>;
let ids = 0;
/** The server of one process: its gateway, its queue and its worker, on the changes of `h`. */
export function serve(q: Queues, h: HostedWorld, store: JournalStore, carried?: Carry) {
  return serveChanges({ clock: q.w.clock, h, store, carry: carried ? new Map([['queue', carried], ['queue.consumer', carried]]) : carries({ hosted: h.hosted, state: (s) => q.over(h, s) }) });
}
/** The same for any executor. `documents` lets an agent name its releases. */
export async function serveChanges({ clock, h, store, carry, documents }: { readonly clock: ManualClock; readonly h: HostedWorld; readonly store: JournalStore; readonly carry: ReadonlyMap<Kind, Carry>; readonly documents?: ReleaseDocuments }) {
  const { authority } = h.p.t, { engine } = h.p, sessions = new HostSessions(authority, clock), newId = (): string => `job${String(++ids).padStart(29, '0')}`;
  const queue = await JobJournal.open({ store, clock, project: h.ledger.project, environment: h.ledger.environment }), reader = h.session();
  const adapter = changeJobs({ hosted: h.hosted, plans: h.plans, authority, engine, clock, ledger: h.ledger, sessions, queue, reader: () => reader, carry }), approved = knowsApproval(engine, sessions);
  const policy = enginePolicy({ engine, authority, catalog, sessions, plan: h.changes.ports.plan, knows: (s, ref) => approved(s, ref) || manager.knows(s, ref) || documents?.knows(s, ref) === true }), audit = ledgerAudit(h.ledger, () => authority.challenge().policyRevision);
  const manager: JobManager = new JobManager({ clock, policy, holds: sessions.holds, audit, ledger: queue, adapter, targets: authorityTargets(authority, sessions), newId });
  const broker: BrokerPort = { call: (e, s) => manager.get(String(e.input['jobRef']), String(e.input['target']), s, String(e.input['requestId']), 'ref_job-get-has-no-own') }, registry = compileRegistry(fromCatalog(catalog, h.ledger.environment));
  const connect = (real: TrustedSession) => {
    const { port } = sessions.open(real), gateway = new Gateway({ registry, session: port, policy, broker, audit, clock, effects: manager, budget: profileBudget({ authority, sessions, clock }), newId });
    return async (tool: string, input: object, n: number): Promise<Result> => (await gateway.invoke(tool.replace('.', '_'), { v: 1, requestId: requestId(n), ...input })).result;
  };
  const drive = async <T>(work: Promise<T>): Promise<T> => { let done = false; void work.finally(() => { done = true; }); for (let i = 0; i < 400; i++) { for (let k = 0; k < 10; k++) await flush(); if (done) return work; clock.advance(1_000); } throw new Error('the work did not end'); };
  const runOne = async () => { const l = await manager.lease(); return l && drive(manager.work(l)); };
  return { queue, manager, connect, runOne, drive, adapter };
}
export const refOf = (r: Result): string => (r.data as { ref: string }).ref;
export async function ready(change: { readonly carry?: Carry; readonly approve?: boolean } = {}) {
  const q = await openQueues(), { h, refs, plan } = q, store = new MemoryJournal(), x = await serve(q, h, store, change.carry), s = h.session(), call = x.connect(s);
  const p = await plan(h, s, 'configure', refs.jobs, q.queue(30)), grantRef = change.approve === false ? 'ref_no-approval-at-all-00' : await h.approve(s, p), target = h.p.t.authority.resolve(s, { kind: 'queue', alias: 'generation' }).ref;
  const ask = (n = 1, more: object = {}, by = call) => by('state.configure', { resource: 'queue', target, planRef: p.ref, grantRef, ...more }, n);
  return { q, h, s, x, store, call, p, grantRef, target, ask, lab: q.w.lab, clock: q.w.clock };
}

/** The steps of a job. Each has to name a record that the ledger holds. */
export function steps(queue: JobJournal, h: HostedWorld, jobRef: string): string[] {
  const trail = queue.trail(jobRef);
  for (const s of trail) assert.ok(s.auditId !== null && h.ledger.records.some((r) => r.auditId === s.auditId), `${s.event} names a record of the ledger`);
  return trail.map((s) => (s.state === null ? s.event : `${s.state}:${s.reason}`));
}
