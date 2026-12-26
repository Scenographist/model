// What a plan promises, and what stops it (#89), on the merged host. Each case is
// ready to be sent before one thing about it changes. Nothing may leave after that.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangePlan, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { seal } from '../../../../src/cloudflare/changes/planner/plan.ts';
import { applyState } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import { openQueues } from './queues.ts';
import { requestId } from './support.ts';

const MINUTE = 60_000;
async function ready() {
  const x = await openQueues(), s = x.h.session(), p = await x.plan(x.h, s, 'configure', x.refs.jobs, x.queue(30)), grant = await x.h.approve(s, p);
  let n = 0;
  const run = async (plan: ChangePlan = p, g = grant, by = s, h = x.h) => (async () => applyState(plan, g, { requestId: requestId(++n) }, x.over(h, by)))().catch((e: { code?: string }) => ({ status: 'denied' as const, code: String(e.code), entryRef: null }));
  return { ...x, s, p, grant, run, sent: (): readonly number[] => [x.w.lab.writes, x.h.wire.lent.filter((l) => l.startsWith('write')).length] };
}
type Ready = Awaited<ReturnType<typeof ready>>;

test('another plan under the reference of the approved one never runs, whichever field it changes', async () => {
  const D = `sha256:${'d'.repeat(64)}`;
  const x = await ready(), { p } = x, { ref: _r, digest: _d, ...body } = p;
  const other: { readonly [K in keyof ChangePlan]?: ChangePlan[K] } = {
    changeDigest: D, action: 'create', projectRef: 'ref_project-of-others-01', scopeRef: 'ref_account-of-others-01', target: { ...p.target, ref: x.refs.dead }, desiredRef: 'ref_want-something-else', beforeDigest: D, afterDigest: D,
    diff: [], owner: { ...p.owner, stateVersion: p.owner.stateVersion + 1 }, preconditions: p.preconditions.slice(1), risk: 'R', riskReasons: [], expectedEffects: ['nothing at all'], approval: { ...p.approval, humans: 0 },
    operation: { ...p.operation!, id: 'state.create/queue' }, expiry: new Date(Date.parse(p.expiry) + 60 * MINUTE).toISOString(), rollbackRef: 'ref_somewhere-else-0001', verification: { ...p.verification, expectedDigest: D } as ChangePlan['verification'],
    recovery: { ...p.recovery, strategy: 'none' as never }, policyRevision: 'policy-0', setRef: 'ref_set-of-others-00001',
  };
  for (const [name, value] of Object.entries(other)) {
    // As it is, with a digest that fits again, and that one under the old reference.
    const sealed = seal({ ...body, [name]: value } as typeof body);
    for (const plan of [{ ...p, [name]: value } as ChangePlan, sealed, { ...sealed, ref: p.ref }]) {
      const r = await x.run(plan);
      assert.deepEqual([r.status, x.sent()], ['denied', [0, 0]], `${name} ${r.code}`);
    }
  }
  // None of that has used the plan or its approval up.
  assert.deepEqual([(await x.run()).code, x.sent()], ['APPLIED', [1, 1]]);
});

test('what changes after the approval stops the plan before anything is sent', async () => {
  const cases: Readonly<Record<string, readonly [change: (x: Ready) => unknown, code: string]>> = {
    'another state': [(x) => { x.w.lab.edit(x.w.ids.get(x.refs.jobs)!.id, { settings: { delivery_delay: 7, message_retention_period: 345_600 } }); }, 'STATE_CHANGED'],
    'the time of the plan and its approval is over': [(x) => x.h.wait(20 * MINUTE), 'PLAN_INVALID'],
    'the approver was revoked': [(x) => x.h.p.t.authority.revokeSubject('person:owner'), 'SESSION_STALE'],
    'the session was revoked': [(x) => x.h.p.t.authority.revokeSession(x.s), 'SESSION_STALE'],
    'an emergency stop': [(x) => { x.h.p.stop = true; }, 'EMERGENCY_STOP'],
    'another owner': [(x) => { x.w.world.projections.push(x.w.world.projection({ ref: x.refs.jobs, kind: 'queue', manager: 'terraform', environment: 'development' })); }, 'OWNER_CONFLICT'],
  };
  for (const [name, [change, code]] of Object.entries(cases)) {
    const x = await ready();
    await change(x);
    const r = await x.run();
    assert.deepEqual([r.status === 'denied' || r.status === 'failed', r.code], [true, code], name);
    assert.deepEqual([x.sent(), x.h.ledger.unresolved().length], [[0, 0], 0], name);
  }
});

test('another session or subject cannot carry the plan out with the approval of the first', async () => {
  const x = await ready(), stranger = x.h.p.session('operator', { subject: 'agent:somebody-else' });
  for (const by of [stranger, x.h.session()]) { const r = await x.run(x.p, x.grant, by); assert.deepEqual([r.status, x.sent()], ['denied', [0, 0]], r.code); }
  assert.equal((await x.run()).code, 'APPLIED');
});

test('a change in small steps needs an approval for each of them', async () => {
  const x = await ready(), parts: Value[] = [x.queue(30), { ...x.queue(30), messageRetentionSeconds: 600_000 }];
  const whole = await x.plan(x.h, x.s, 'configure', x.refs.jobs, parts[1]!);
  assert.equal((await x.run()).code, 'APPLIED');
  const second = await x.plan(x.h, x.s, 'configure', x.refs.jobs, parts[1]!), classes = 'RSDPHX';
  assert.ok(Math.max(classes.indexOf(x.p.risk), classes.indexOf(second.risk)) >= classes.indexOf(whole.risk), 'a part is not harmless because it is small');
  // The approval of the first step, or none for this one, opens nothing, and the plan for the whole is stale.
  assert.equal((await x.run(second, x.grant)).status, 'denied');
  assert.deepEqual([(await x.run(whole, x.grant)).status, x.sent()], ['denied', [1, 1]]);
});

// The next two come from the closed work on `cf/ledger-link` and ask the same of the merged host.
test('the process may die at any line of the ledger, and nothing is sent twice or forgotten', async () => {
  const seen: Record<string, unknown> = {};
  for (const event of ['reserved', 'started', 'succeeded'] as const) for (const when of ['before', 'after'] as const) {
    const name = `${when} ${event}`, x = await ready(), store = x.h.setup.records as MemoryJournal;
    store[when] = (l) => { if ((JSON.parse(l) as { event: string }).event === event) throw new Error('the process died'); };
    const r = await x.run(), writes = x.w.lab.writes;
    assert.ok(r.code !== 'APPLIED' && writes === (event === 'succeeded' ? 1 : 0), `${name} ${r.status} ${r.code} ${writes}`);
    // The ledger has stopped, so nothing gets past it.
    const next = await x.plan(x.h, x.s, 'configure', x.refs.dead, { name: 'dead', deliveryDelaySeconds: 9, messageRetentionSeconds: 345_600 }).then((q) => x.run(q)).catch((e: { code: string }) => e);
    assert.notEqual(next.code, 'APPLIED', name);
    store[when] = null;
    const h = await x.h.restart(), t = h.session(), kept = h.ledger.byPlan(x.p.ref);
    const again = await x.run(x.p, x.grant, t, h);
    assert.equal(x.w.lab.writes, writes, `${name}: no repeat, ${again.code}`);
    seen[name] = [kept?.status ?? null, again.status, h.ledger.unresolved().length];
    if (!h.ledger.unresolved().length) continue;
    await h.wait(16 * MINUTE);
    const look = await x.over(h, t).host!.look(h.ledger.byPlan(x.p.ref)!.auditId, x.p);
    assert.equal(look.code, writes ? 'APPLIED_WITHOUT_ACK' : 'NOT_APPLIED', name);
    assert.deepEqual([x.w.lab.writes, h.ledger.unresolved().length], [writes, 0]);
  }
  assert.deepEqual(seen, {
    'before reserved': [null, 'denied', 0], 'after reserved': ['failed', 'failed', 0], 'before started': ['failed', 'failed', 0],
    'after started': ['unknown', 'unknown', 1], 'before succeeded': ['unknown', 'pending', 1], 'after succeeded': ['succeeded', 'ok', 0],
  });
});

test('a change that was reserved before another one lost its answer is not sent', async () => {
  const x = await ready(), q = await x.plan(x.h, x.s, 'configure', x.refs.dead, { name: 'dead', deliveryDelaySeconds: 9, messageRetentionSeconds: 345_600 }), grant = await x.h.approve(x.s, q), ctx = x.over(x.h, x.s);
  const r = await ctx.host!.run({ requestId: requestId(99), projectRef: ctx.projectRef, actorRef: ctx.actorRef, plan: q, grantRef: grant }, async () => {
    x.w.lab.faults.push({ fault: 'late', delayMs: 5 * MINUTE });
    assert.equal((await x.run()).status, 'unknown');
    return null;
  });
  assert.deepEqual([r.status, x.sent()], ['failed', [1, 1]], r.code);
});

test('a change whose credential was opening while another one lost its answer is not sent', async () => {
  const x = await ready(), q = await x.plan(x.h, x.s, 'configure', x.refs.dead, { name: 'dead', deliveryDelaySeconds: 9, messageRetentionSeconds: 345_600 }), grant = await x.h.approve(x.s, q), { vault } = x.h.p.t;
  const { lab } = x.w, send = lab.send.bind(lab), open = vault.open.bind(vault);
  let lose = (): void => {}, left = (): void => {}, writes = 0;
  const sent = new Promise<void>((done) => { left = done; });
  lab.send = (request, context) => {
    if (request.method === 'GET') return send(request, context);
    writes += 1;
    return new Promise((_done, fail) => { lose = () => { fail(new Error('connection reset')); }; left(); });
  };
  // The first one is on its way, and nobody knows yet that its answer will be lost.
  const first = x.run();
  await sent;
  vault.open = async (ref, generation) => {
    if (ref.endsWith('-development')) { assert.equal(x.h.ledger.unresolved().length, 0); lose(); assert.equal((await first).status, 'unknown'); }
    return open(ref, generation);
  };
  const r = await applyState(q, grant, { requestId: requestId(99) }, x.over(x.h, x.s));
  assert.deepEqual([r.status, r.code, writes, x.h.ledger.unresolved().length], ['failed', 'NOT_SENT', 1, 1]);
});
