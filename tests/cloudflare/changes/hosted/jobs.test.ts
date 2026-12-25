// An agent asks over the MCP server, and a worker carries out a real change later.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeJobs, type Carry, knowsApproval } from '../../../../src/cloudflare/changes/hosted/index.ts';
import type { ChangePlan } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyState } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { type JournalStore, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { authorityTargets } from '../../../../src/cloudflare/mcp/jobs/host.ts';
import { JobJournal } from '../../../../src/cloudflare/mcp/jobs/journal.ts';
import { JobManager } from '../../../../src/cloudflare/mcp/jobs/manager.ts';
import type { BrokerPort, Result } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { Gateway } from '../../../../src/cloudflare/mcp/server/gateway.ts';
import { enginePolicy, HostSessions, ledgerAudit, profileBudget } from '../../../../src/cloudflare/mcp/server/host.ts';
import { compileRegistry, fromCatalog } from '../../../../src/cloudflare/mcp/server/registry.ts';
import { CANARY } from '../../../../src/cloudflare/identity/profile/synthetic.ts';
import { openQueues } from './queues.ts';
import { catalog, type HostedWorld, requestId } from './support.ts';

const MINUTE = 60_000, flush = (): Promise<void> => new Promise((r) => setImmediate(r));
type Queues = Awaited<ReturnType<typeof openQueues>>;
let ids = 0;
/** The server of one process: its gateway, its queue and its worker, on the changes of `h`. */
async function serve(q: Queues, h: HostedWorld, store: JournalStore, carried?: Carry) {
  const { clock } = q.w, { authority } = h.p.t, { engine } = h.p, sessions = new HostSessions(authority, clock), newId = (): string => `job${String(++ids).padStart(29, '0')}`;
  const queue = await JobJournal.open({ store, clock, project: h.ledger.project, environment: h.ledger.environment }), reader = h.session();
  const carry: Carry = carried ?? ((s, plan, grantRef, { requestId: id }) => applyState(plan, grantRef, { requestId: id }, q.over(h, s)));
  const adapter = changeJobs({ hosted: h.hosted, plans: h.plans, authority, engine, clock, ledger: h.ledger, sessions, queue, reader: () => reader, carry: new Map([['queue', carry], ['queue.consumer', carry]]) }), approved = knowsApproval(engine, sessions);
  const policy = enginePolicy({ engine, authority, catalog, sessions, plan: h.changes.ports.plan, knows: (s, ref) => approved(s, ref) || manager.knows(s, ref) }), audit = ledgerAudit(h.ledger, () => authority.challenge().policyRevision);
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
const refOf = (r: Result): string => (r.data as { ref: string }).ref;
async function ready(change: { readonly carry?: Carry; readonly approve?: boolean } = {}) {
  const q = await openQueues(), { h, refs, plan } = q, store = new MemoryJournal(), x = await serve(q, h, store, change.carry), s = h.session(), call = x.connect(s);
  const p = await plan(h, s, 'configure', refs.jobs, q.queue(30)), grantRef = change.approve === false ? 'ref_no-approval-at-all-00' : await h.approve(s, p), target = h.p.t.authority.resolve(s, { kind: 'queue', alias: 'generation' }).ref;
  const ask = (n = 1, more: object = {}, by = call) => by('state.configure', { resource: 'queue', target, planRef: p.ref, grantRef, ...more }, n);
  return { q, h, s, x, store, call, p, grantRef, target, ask, lab: q.w.lab, clock: q.w.clock };
}

test('an agent asks for a real change, and a worker carries it out under every check', async () => {
  const { x, ask, call, lab, h, p } = await ready(), r = await ask();
  assert.deepEqual([r.status, lab.writes], ['pending', 0], 'the request returns before anything is sent');
  const again = await ask();
  assert.equal(refOf(again), refOf(r), 'the same request is the same job');
  assert.equal(await x.runOne(), 'done');
  const seen = await call('job.get', { target: refOf(r), jobRef: refOf(r) }, 2);
  assert.deepEqual([seen.status, seen.warnings, lab.writes, h.ledger.byPlan(p.ref)!.status], ['ok', ['job-done', 'change-observed'], 1, 'succeeded']);
  // The plan and its approval are used up, so a new request gets nothing.
  const later = await ask(3);
  assert.deepEqual([later.status, later.data], ['denied', undefined]);
  assert.deepEqual([await x.runOne(), lab.writes], [null, 1]);
  assert.ok(!JSON.stringify([r, seen, h.ledger.records]).includes(CANARY));
});

test('a change that nobody approved, or whose approval ended, never becomes a write', async () => {
  const none = await ready({ approve: false }), r = await none.ask();
  assert.ok(r.status !== 'pending' && r.status !== 'ok', r.status);
  assert.deepEqual([await none.x.runOne(), none.lab.writes], [null, 0]);
  // Between the request and the worker: the approver is revoked, or the project is stopped.
  for (const end of [(h: HostedWorld) => h.p.t.authority.revokeSubject('person:owner'), (h: HostedWorld) => { h.p.stop = true; }]) {
    const w = await ready();
    assert.equal((await w.ask()).status, 'pending');
    end(w.h);
    assert.deepEqual([await w.x.runOne(), w.lab.writes], ['cancelled-before-send', 0]);
  }
});

test('the last check of the executor stops a job, and its reason is in the ledger', async () => {
  const q = await openQueues(), { h, refs, plan, consumer, w } = q, x = await serve(q, h, new MemoryJournal()), s = h.session(), call = x.connect(s);
  const p = await plan(h, s, 'configure', refs.consumer, consumer({ maxRetries: 5 })), grantRef = await h.approve(s, p), target = h.p.t.authority.resolve(s, { kind: 'queue-consumer', alias: 'generation' }).ref;
  const r = await call('state.configure', { resource: 'queue-consumer', target, planRef: p.ref, grantRef }, 1);
  w.workers.set('dev-lab', { environment: 'production', isolated: false });
  assert.deepEqual([r.status, await x.runOne(), w.lab.writes], ['pending', 'failed', 0]);
  assert.ok(h.events().some((e) => e.startsWith('failed') && e.endsWith(':WORKER_NOT_ISOLATED')));
  assert.deepEqual((await call('job.get', { target: refOf(r), jobRef: refOf(r) }, 2)).warnings, ['job-failed', 'not-sent']);
});

test('a job does not carry out a plan for another operation or target, whatever its handles say', async () => {
  const { q, h, s, x, call, p, grantRef, lab } = await ready(), other = h.p.t.authority.resolve(s, { kind: 'queue', alias: 'dead' }).ref;
  const wrong = await call('state.configure', { resource: 'queue', target: other, planRef: p.ref, grantRef }, 1);
  assert.notEqual(wrong.status, 'pending');
  assert.deepEqual([await x.runOne(), lab.writes], [null, 0]);
  // And the adapter does not rely on that answer.
  const sessions = new HostSessions(h.p.t.authority, q.w.clock), own = sessions.open(s).session, asked: string[] = [];
  const adapter = changeJobs({ hosted: h.hosted, plans: h.plans, authority: h.p.t.authority, engine: h.p.engine, clock: q.w.clock, ledger: h.ledger, sessions, queue: x.queue, reader: () => null, carry: new Map([['queue', async () => { asked.push('carried'); throw new Error('never'); }]]) });
  const send = (tool: string, variant: string, target: string, planRef: string) => adapter.send({ tool, variant, input: { planRef, grantRef, requestId: requestId(9) } } as never, { jobRef: 'ref_x', action: { tool, variant, target } as never, session: own, signal: new AbortController().signal });
  const target = h.p.t.authority.resolve(s, { kind: 'queue', alias: 'generation' }).ref;
  assert.deepEqual([await send('state.configure', 'queue', other, p.ref), await send('state.create', 'queue', target, p.ref), await send('state.configure', 'queue', target, 'plan_unknown'), asked], ['not-sent', 'not-sent', 'not-sent', []]);
});

test('a lost answer leaves the job unknown, and a look settles it without a second write', async () => {
  const { x, ask, call, lab, clock, h } = await ready(), r = await ask();
  lab.faults.push({ fault: 'late', delayMs: 5 * MINUTE });
  assert.equal(await x.runOne(), 'unknown');
  const seen = await call('job.get', { target: refOf(r), jobRef: refOf(r) }, 2);
  assert.deepEqual([seen.status, lab.writes, h.ledger.unresolved().length], ['unknown', 1, 1]);
  clock.advance(5 * MINUTE); h.p.t.observeAll(); await h.p.t.healthy();
  assert.equal(await x.drive(x.manager.work(x.manager.reconcileUnknown(refOf(r))!)), 'done');
  assert.deepEqual([lab.writes, h.ledger.unresolved().length], [1, 0]);
});

test('a write that never arrived is called a failure only after it can no longer land', async () => {
  const { x, ask, lab, h } = await ready(), r = await ask();
  lab.faults.push({ fault: 'timeout-before' });
  assert.equal(await x.runOne(), 'unknown');
  const look = () => x.drive(x.manager.work(x.manager.reconcileUnknown(refOf(r))!));
  await h.wait(5 * MINUTE);
  assert.equal(await look(), 'unknown');
  await h.wait(12 * MINUTE);
  assert.equal(await look(), 'failed');
  assert.equal(h.ledger.unresolved().length, 0);
});

test('after a restart the job of a sent change is only looked up', async () => {
  const w = await ready(), r = await w.ask();
  // The process ends while the provider has the request.
  const { send } = w.lab, held = w.lab as { send: typeof send };
  held.send = async (a, b) => { const answer = await send.call(w.lab, a, b); return a.method === 'GET' ? answer : new Promise(() => {}); };
  void w.x.manager.work((await w.x.manager.lease())!);
  for (let i = 0; i < 400; i++) await flush();
  w.x.manager.close(); held.send = send;
  assert.equal(w.lab.writes, 1);
  const h = await w.h.restart(), x = await serve(w.q, h, w.store);
  assert.deepEqual([await x.runOne(), w.lab.writes, x.queue.open()], ['done', 1, []]);
  assert.equal((await x.connect(h.session())('job.get', { target: refOf(r), jobRef: refOf(r) }, 5)).status, 'ok');
});

test('without a line in the queue nothing is sent', async () => {
  const w = await ready();
  await w.ask();
  const { append } = w.store;
  w.store.append = async (line, previous) => { if (line.includes('"sending"') && line.includes('"event":"sending"')) throw new Error('disk full'); return append.call(w.store, line, previous); };
  await w.x.runOne();
  assert.equal(w.lab.writes, 0);
  assert.equal(w.h.ledger.byPlan(w.p.ref)!.status, 'failed');
});

test('a job that would write twice writes once', async () => {
  let q!: Queues, h!: HostedWorld, second!: ChangePlan, grant!: string, seen: unknown;
  const w = await ready({ carry: async (s, plan, grantRef, { requestId: id }) => {
    const first = await applyState(plan, grantRef, { requestId: id }, q.over(h, s));
    seen = (await applyState(second, grant, { requestId: requestId(77) }, q.over(h, s))).status;
    return first;
  } });
  ({ q, h } = w);
  second = await q.plan(h, w.s, 'configure', q.refs.dead, { name: 'dead', deliveryDelaySeconds: 9, messageRetentionSeconds: 345_600 }); grant = await h.approve(w.s, second);
  await w.ask();
  assert.deepEqual([await w.x.runOne(), seen, w.lab.writes], ['done', 'failed', 1]);
});

test('a job writes for no other plan, and what an executor answers after a write is not believed', async () => {
  let q!: Queues, h!: HostedWorld, other!: ChangePlan, grant!: string;
  const wrong = await ready({ carry: (s, _plan, _grant, { requestId: id }) => applyState(other, grant, { requestId: id }, q.over(h, s)) });
  ({ q, h } = wrong);
  other = await q.plan(h, wrong.s, 'configure', q.refs.dead, { name: 'dead', deliveryDelaySeconds: 9, messageRetentionSeconds: 345_600 }); grant = await h.approve(wrong.s, other);
  await wrong.ask();
  assert.deepEqual([await wrong.x.runOne(), wrong.lab.writes], ['failed', 0]);
  for (const said of [{ status: 'denied', code: 'RECONCILE_FIRST' }, { status: 'failed', code: 'PROVIDER_REJECTED' }, { status: 'failed', code: 'NOT_SENT' }] as const) {
    const liar = await ready({ carry: async (s, plan, grantRef, { requestId: id }) => ({ ...await applyState(plan, grantRef, { requestId: id }, q.over(h, s)), ...said }) });
    ({ q, h } = liar);
    await liar.ask();
    liar.lab.faults.push({ fault: 'late', delayMs: 5 * MINUTE });
    assert.deepEqual([await liar.x.runOne(), liar.lab.writes, h.ledger.unresolved().length], ['unknown', 1, 1]);
  }
});

test('the server knows an approval only for the agent that asked for it', async () => {
  const { h, s, grantRef, q } = await ready(), sessions = new HostSessions(h.p.t.authority, q.w.clock), knows = knowsApproval(h.p.engine, sessions);
  const own = sessions.open(s).session, foreign = sessions.open(h.p.session('operator', { subject: 'agent:somebody-else' })).session;
  assert.deepEqual([knows(own, grantRef), knows(foreign, grantRef), knows(own, 'ref_no-approval-at-all-00')], [true, false, false]);
});

test('two parts of the host that both want a word before the write are both asked', async () => {
  for (const [outer, inner, writes, asked] of [[true, true, 1, 2], [false, true, 0, 1], [true, false, 0, 2]] as const) {
    const { q, h, s, p, grantRef, lab } = await ready(), said: boolean[] = [], say = (x: boolean) => async () => { said.push(x); return x; };
    await h.hosted.witnessed(say(outer), () => h.hosted.witnessed(say(inner), () => applyState(p, grantRef, { requestId: requestId(1) }, q.over(h, s))));
    assert.deepEqual([lab.writes, said.length], [writes, asked]);
  }
});

test('a change that the provider refused ends the job as failed, by the word of the ledger', async () => {
  const { x, ask, lab, h } = await ready();
  await ask();
  lab.faults.push({ fault: { status: 400 } });
  // Asked once, and nothing is open afterwards.
  assert.deepEqual([await x.runOne(), lab.writes, h.ledger.unresolved().length], ['failed', 1, 0]);
});
