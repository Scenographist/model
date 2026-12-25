// Each adapter on its own, in the cases that a whole call seldom reaches.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import type { OpenRecord } from '../../../../src/cloudflare/mcp/jobs/contract.ts';
import { profileBudget } from '../../../../src/cloudflare/mcp/server/host.ts';
import { auditedEffects } from '../../../../src/cloudflare/mcp/jobs/host.ts';
import type { Action, DecisionRecord, Result } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { UNRECORDED } from '../../../../src/cloudflare/mcp/server/gateway.ts';
import { flush, hostWorld, requestId } from './support.ts';

const NEVER = new AbortController().signal;
type World = Awaited<ReturnType<typeof hostWorld>>;
type Connection = ReturnType<World['connect']>;
let made = 0;
/** An approved change, in the forms that the ports take. */
function change(w: World, c: Connection, approve = true) {
  const input = approve ? w.approved(c) : { action: 'traffic', target: c.target('api'), planRef: w.p.planned(c.real, 'preview.release/traffic', 'api').planRef };
  const action: Action = { tool: 'preview.release', variant: 'traffic', risk: 'H', target: input.target, refs: [input.planRef], inputDigest: digestJson(input) };
  const n = ++made;
  let queued = false, record: OpenRecord = { dispatchAuditId: null, jobRef: `ref_job-${String(n).padStart(12, '0')}`, owner: digestJson('owner'), project: 'alpha-stage', environment: 'production', key: digestJson(['key', n]), requestDigest: digestJson(requestId(1)), action, resource: 'worker/api', planRef: input.planRef, submitAuditId: 'ref_audit-0000000000', createdAt: 0 };
  return { get record() { return record; }, /** As the manager does: the decision is in the ledger first. */ decided: async () => { record = { ...record, dispatchAuditId: await w.ledger.recordDecision({ decision: 'approved', facts: { actor: 'agent:synthetic-builder', operation: 'preview.release/traffic', policyRevision: 'policy-1' } }) }; }, send: async () => {
    // The job is on disk as started before the adapter is asked.
    if (!queued) { queued = true; const { dispatchAuditId, ...rest } = record; await w.jobs.reserve(rest); await w.jobs.start(record.jobRef, dispatchAuditId ?? 'ref_dispatch-0000000'); }
    return w.adapter.send({ tool: 'preview.release', input: { v: 1, requestId: requestId(1), ...input } }, { jobRef: record.jobRef, action, session: c.session, signal: NEVER });
  }, look: () => w.adapter.readback(record, NEVER) };
}

test('a session that was handed out ends with the real one, and a new epoch is a new generation', async () => {
  const w = await hostWorld(), a = w.connect(w.p.session()), again = w.connect(w.p.session('observer'));
  assert.deepEqual([a.session.credentialGeneration, again.session.credentialGeneration], [1, 1]);
  assert.ok(w.sessions.holds(a.session) && !w.sessions.holds({ ...a.session }), 'a copy is no session');
  assert.ok(!('role' in a.session) && !('ref' in a.session) && !('entitlements' in a.session), 'the gateway never sees these');
  w.p.t.authority.revokeSubject('agent:someone-else');
  assert.deepEqual([w.sessions.holds(a.session), w.sessions.real(a.session), a.gateway.discover()], [false, null, []]);
  assert.throws(() => w.policy.epoch(a.session), { code: 'SESSION_NOT_LIVE' });
  assert.equal((await w.policy.authorize(a.session, change(w, w.connect(w.p.session())).record.action)).effect, 'deny');
  assert.equal(w.connect(w.p.session()).session.credentialGeneration, 2);
  // By time alone, without any revocation.
  const b = w.sessions.open(w.p.session());
  assert.equal(b.port.current(), b.session);
  w.clock.advance(86_400_000);
  assert.equal(b.port.current(), null);
});

test('reading and stopping jobs follows the role as well', async () => {
  const mine = 'ref_job-000000000000', w = await hostWorld({ knows: (ref) => ref === mine }), ask = async (role: 'observer' | 'operator', tool: string, target = mine, refs: string[] = []) => { const c = w.connect(w.p.session(role)); return (await w.policy.authorize(c.session, { tool, variant: 'default', risk: 'H', target, refs, inputDigest: digestJson(1) })).reason; };
  assert.deepEqual([await ask('observer', 'job.get'), await ask('observer', 'job.cancel'), await ask('operator', 'job.cancel')], ['job', 'OPERATION_DISABLED', 'job']);
  const foreign = 'ref_nobody-has-this-0000';
  assert.deepEqual([await ask('operator', 'job.cancel', foreign), await ask('operator', 'job.cancel', mine, [foreign])], ['TARGET_NOT_AVAILABLE', 'TARGET_NOT_AVAILABLE']);
});

test('the ledger gets every decision, and no outcome that nobody knows', async () => {
  const w = await hostWorld(), decision = (o: Partial<DecisionRecord>): DecisionRecord => ({ requestId: requestId(1), subject: 'agent:synthetic-builder', project: 'alpha-stage', environment: 'production', tool: 'preview.release', variant: 'traffic', risk: 'H', targetDigest: null, inputDigest: digestJson(1), policyEpoch: 'e', effect: 'allow', reason: 'approved', at: '', ...o });
  const end = { status: 'unknown', code: 'UNKNOWN', resultDigest: digestJson(2), brokerAuditId: null, durationMs: 1, redactions: 0 } as const, last = () => { const r = w.ledger.records.at(-1)!; return [r.event, r.decision, r.reason, r.actor, r.operation]; };
  const write = await w.record.decide(decision({}));
  assert.deepEqual(last(), ['decided', 'approved', null, 'agent:synthetic-builder', 'preview.release/traffic']);
  await w.record.finish(write, end);
  assert.equal(w.ledger.entry(write)!.status, 'decided', 'neither a success nor a failure');
  await w.record.decide(decision({ effect: 'needs-approval', reason: 'APPROVAL_REQUIRED' }));
  assert.deepEqual(last().slice(0, 3), ['decided', 'needsGrant', 'APPROVAL_REQUIRED']);
  const no = await w.record.decide(decision({ effect: 'deny', reason: 'free text of someone', subject: 'none', tool: 'unregistered', variant: 'none', risk: null }));
  assert.deepEqual(last(), ['decided', 'deny', 'OTHER', 'broker:unknown-caller', 'unregistered']);
  await assert.rejects(async () => w.record.finish(no, { ...end, status: 'ok', code: null }), { code: 'ILLEGAL_TRANSITION' });
  await assert.rejects(async () => w.record.finish(write, end), { code: 'ILLEGAL_TRANSITION' }, 'only once');
});

test('the broker side of a read says why it failed, and does not need the server to be right', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), base = { v: 1, requestId: requestId(1), view: 'settings' }, call = (input: object, s = c.session): Promise<Result> => w.rest.call({ tool: 'test.read', input: { ...base, ...input } }, s, NEVER);
  w.back.read = { call: async () => ({ v: 1, requestId: requestId(1), status: 'unavailable', evidenceRefs: [], observedAt: '2026-01-01T00:00:00.000Z', warnings: ['provider-busy'], auditId: 'ref_adapter-record-0000', error: { code: 'THROTTLED', retryable: true, retryAfterMs: 5_000 } }) };
  const busy = await call({ target: c.target('api') });
  assert.deepEqual([busy.status, busy.error, busy.warnings, busy.evidenceRefs], ['unavailable', { code: 'THROTTLED', retryable: true, retryAfterMs: 5_000 }, ['provider-busy'], ['ref_adapter-record-0000']]);
  assert.deepEqual([busy.auditId, w.events()], [w.ledger.records[0]!.auditId, ['decided', 'failed:READ_FAILED']]);
  w.back.read = { call: async () => { throw new Error('with a secret inside'); } };
  const broken = await call({ target: c.target('api') });
  assert.deepEqual([broken.status, broken.warnings], ['failed', []]);
  // Asked directly, as a server with a mistake would.
  assert.equal((await call({ target: 'ref_nobody-has-this-0000' })).status, 'denied');
  const ended = await call({ target: c.target('api') }, { ...c.session });
  assert.deepEqual([ended.status, ended.auditId], ['denied', UNRECORDED]);
});

test('a change that policy stops was not sent, and the ledger can say so later', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), a = change(w, c, false);
  w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  assert.deepEqual([await a.send(), await a.look()], ['not-sent', 'unclear'], 'the ledger does not know the decision of this job');
  await a.decided();
  assert.deepEqual([await a.look(), w.effects], ['never', 0]);
  w.p.t.authority.revokeSubject('agent:synthetic-builder');
  assert.equal(await a.send(), 'not-sent', 'the session ended');
});

test('a readback claims no more than the ledger and the target show', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), a = change(w, c), reader = w.p.session('observer', { subject: 'agent:readback' });
  assert.equal(await a.send(), 'accepted');
  assert.equal(await a.look(), 'unclear', 'nobody may look');
  w.setReader(reader);
  assert.equal(await a.look(), 'applied');
  w.p.state.set('api', digestJson('something else came after it'));
  assert.equal(await a.look(), 'absent');

  const x = await hostWorld(), d = x.connect(x.p.session()), b = change(x, d);
  x.setReader(x.p.session('observer', { subject: 'agent:readback' })); x.setAnswer('crash-after');
  void b.send();
  for (let i = 0; i < 50; i++) await flush();
  assert.deepEqual([x.effects, await b.look()], [1, 'unclear'], 'still under way');
});

test('after a restart a missing reservation proves something only when both journals agree', async () => {
  const w = await hostWorld(), a = change(w, w.connect(w.p.session()));
  const no = { fence: async () => {}, sent: () => false, sending: async () => {} };
  const over = (o: object, queue = no) => auditedEffects({ sessions: w.sessions, reader: () => null, queue, effect: async () => ({ value: null }), audit: { engine: w.p.engine, authority: w.p.t.authority, clock: w.clock, plan: () => null, ledger: { head: { seq: 1 }, recordDecision: async () => 'ref_x', records: [], entry: () => ({ facts: { actor: 'agent:synthetic-builder' } }), find: () => null, halted: false, ...o } as never } }).readback(a.record, NEVER);
  await a.decided();
  assert.deepEqual([await over({}), await over({}, { ...no, sent: () => true }), await over({ entry: () => null }), await over({ halted: true })], ['never', 'unclear', 'unclear', 'unclear']);
  // An earlier write for the same request that changed nothing says nothing about this one.
  const find = () => ({ auditId: 'ref_earlier-write-000000', status: 'failed' });
  assert.deepEqual([await over({ find }), await over({ find }, { ...no, sent: () => true })], ['never', 'unclear']);
  // Who cannot write to a journal does not know whether somebody else can.
  const shut = async (): Promise<never> => { throw new Refusal('JOURNAL_UNAVAILABLE', 'synthetic'); };
  assert.deepEqual([await over({}, { ...no, fence: shut }), await over({ recordDecision: shut })], ['unclear', 'unclear']);
});

test('while the sending goes on nobody may say that it did not happen', async () => {
  const w = await hostWorld(), a = change(w, w.connect(w.p.session())), get = w.p.state.get.bind(w.p.state);
  await a.decided();
  let go = (): void => {}, held = true;
  // The first read of the target hangs, so nothing is reserved yet.
  w.p.state.get = ((k: string) => (held ? new Promise((r) => { go = () => { held = false; r(get(k)); }; }) : get(k))) as typeof get;
  w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  const sending = a.send();
  for (let i = 0; i < 50; i++) await flush();
  assert.deepEqual([await a.look(), w.effects], ['unclear', 0]);
  go();
  assert.deepEqual([await sending, await a.look(), w.effects], ['accepted', 'applied', 1]);
});

test('a repeat of a write is judged by that write, not by its own plan', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), before = w.p.state.get('api')!, first = change(w, c);
  w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  assert.equal(await first.send(), 'accepted');
  const after = w.p.state.get('api')!;
  // The same change planned twice, before the first one was carried out.
  w.p.state.set('api', before);
  const again = change(w, c);
  await again.decided();
  w.p.state.set('api', after);
  assert.notEqual(again.record.planRef, first.record.planRef);
  assert.deepEqual([await again.send(), await again.look(), w.effects], ['accepted', 'applied', 1]);
});

test('the budget of the profile counts every connection of the project, and forgets after a minute', async () => {
  const w = await hostWorld(), budget = profileBudget({ authority: w.p.t.authority, sessions: w.sessions, clock: w.clock }), all = Array.from({ length: 3 }, (_, i) => w.connect(w.p.session('operator', { subject: `agent:number-${'abc'[i]}` })).session);
  for (let i = 0; i < 59; i++) assert.equal(budget.take(all[i % 3]!), null);
  w.clock.advance(1_000);
  assert.equal(budget.take(all[0]!), null);
  assert.equal(budget.take(all[1]!), 59_000);
  w.clock.advance(59_000);
  assert.equal(budget.take(all[2]!), null);
  const places = [0, 1, 2, 0].map((i) => budget.hold(all[i]!));
  assert.ok(places.every((x) => x !== null) && budget.hold(all[1]!) === null);
  places[0]!(); places[0]!();
  assert.ok(budget.hold(all[1]!) !== null && budget.hold(all[1]!) === null, 'a place given back twice is one place');
  assert.throws(() => budget.take({ ...all[0]! }), { code: 'SESSION_NOT_LIVE' });
});
