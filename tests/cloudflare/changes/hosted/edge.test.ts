import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HANDLES } from '../../../../src/cloudflare/changes/hosted/index.ts';
import { type ChangePlan, iso, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyEdge, compensation, EdgeAdapter, type EdgeReview, type EdgeWork, planEdge } from '../../../../src/cloudflare/changes/edge-changes/index.ts';
import { CREDENTIAL, EdgeWorld, REFS } from '../../../../src/cloudflare/changes/edge-changes/testing.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { APPROVER, catalogue, HostedWorld, REQUEST, requestId } from './support.ts';

/** The DNS record of the assigned zone in the lab, under the handle that the profile gives it. */
async function open(write = true) {
  const w = new EdgeWorld();
  let adapter!: EdgeAdapter;
  const h = await HostedWorld.open({
    environment: 'development', world: w.world, lab: w.lab, secret: CREDENTIAL, ownership: w.ctx.ownership, grants: [['read', 'Workers Routes Read', 'site'], ...(write ? [['development', 'DNS Write', 'site'] as const] : [])],
    executors: (transport) => { adapter = new EdgeAdapter({ ...w.ports, transport, credentials: HANDLES }); return [{ kinds: ['dns.record'], adapter }]; },
  });
  const ref = h.ref('dns-record', 'www'), old = w.entries.get(REFS.record)!;
  w.entries.delete(REFS.record); w.entries.set(ref, { ...old, ref, scopeRef: h.account });
  for (const [k, v] of w.names) if (v === REFS.record) w.names.set(k, ref);
  const over = (host: HostedWorld, s: TrustedSession): EdgeWork => ({ ...w.ctx, catalogue, ...host.hosted.for(s), adapter });
  type Made = { readonly plan: ChangePlan; readonly review: EdgeReview };
  const plan = async (host: HostedWorld, s: TrustedSession, change: Value): Promise<Made> => {
    const { plan, review } = await host.hosted.reading(s, { ref, kind: 'dns.record' }, async () => planEdge(await w.ask('update', ref, await w.value(ref, change)), over(host, s)));
    return { plan, review: review! };
  };
  const confirm = ({ plan, review }: Made, principalRef = APPROVER): void => { w.confirmations.set(plan.ref, { planRef: plan.ref, reviewRef: review.ref, codes: review.findings.map((f) => f.code), principalRef, principalKind: 'human', at: iso(w.clock.now()) }); };
  return { w, h, over, plan, confirm };
}

test('a DNS change needs a review, the signature of whoever read it, and one write credential of the zone', async () => {
  const { w, h, over, plan, confirm } = await open(), s = h.session(), ctx = over(h, s);
  const made = await plan(h, s, { content: '192.0.2.11' });
  assert.equal(made.plan.risk, 'H');
  const grant = await h.approve(s, made.plan);
  assert.equal((await applyEdge(made.plan, grant, { requestId: REQUEST }, ctx)).code, 'NOT_CONFIRMED');
  // Somebody read the review, and somebody else signed.
  confirm(made, 'ref_person-passer-by1');
  assert.equal((await applyEdge(made.plan, grant, { requestId: requestId(2) }, ctx)).code, 'NOT_CONFIRMED');
  assert.equal(w.lab.writes, 0);
  confirm(made);
  const r = await applyEdge(made.plan, grant, { requestId: requestId(3) }, ctx);
  assert.deepEqual([r.status, r.code, w.lab.writes, w.lab.effects], ['ok', 'APPLIED', 1, 1]);
  assert.deepEqual(h.wire.lent.filter((x) => x.startsWith('write')), ['write development']);
  assert.deepEqual(h.events().filter((e) => e.startsWith('decided/deny')), ['decided/deny:NOT_CONFIRMED', 'decided/deny:NOT_CONFIRMED']);
});

test('a permission that nobody verified opens no credential, and then nothing was sent', async () => {
  const { w, h, over, plan, confirm } = await open(false), s = h.session(), made = await plan(h, s, { content: '192.0.2.11' });
  confirm(made);
  const r = await applyEdge(made.plan, await h.approve(s, made.plan), { requestId: REQUEST }, over(h, s));
  assert.deepEqual([r.status, r.code, w.lab.writes], ['failed', 'NOT_SENT', 0]);
});

test('something around the record that changed after the review stops the write', async () => {
  const { w, h, over, plan, confirm } = await open(), s = h.session(), made = await plan(h, s, { content: '192.0.2.11' });
  confirm(made);
  const grant = await h.approve(s, made.plan);
  const { name } = made.review.after;
  w.lab.record({ type: 'A', name: String(name), content: '192.0.2.99', ttl: 1, proxied: true });
  const r = await applyEdge(made.plan, grant, { requestId: REQUEST }, over(h, s));
  assert.deepEqual([r.status, w.lab.writes], ['failed', 0]);
  assert.equal(r.code, 'IMPACT_CHANGED');
});

test('a DNS write without an answer stays open past the usual wait, and offers no way back until it is settled', async () => {
  const { w, h, over, plan, confirm } = await open(), s = h.session(), ctx = over(h, s), made = await plan(h, s, { content: '192.0.2.11' });
  confirm(made);
  const grant = await h.approve(s, made.plan);
  w.lab.faults.push({ fault: 'timeout-before' });
  const r = await applyEdge(made.plan, grant, { requestId: REQUEST }, ctx);
  assert.deepEqual([r.status, w.lab.writes], ['unknown', 1]);
  await assert.rejects(compensation(made.plan, ctx), { code: 'OUTCOME_OPEN' });
  // The process ends here. A DNS change may take a day to show, so twenty minutes prove nothing.
  w.clock.advance(20 * 60_000);
  h.p.t.observeAll();
  const next = await h.restart(), t = next.session(), after = over(next, t);
  assert.equal((await after.host!.look(r.entryRef!, made.plan)).status, 'unknown');
  await assert.rejects(compensation(made.plan, after), { code: 'OUTCOME_OPEN' });
  assert.equal(w.lab.writes, 1);
});

test('the desk waits a day for a DNS change, and a person cannot say earlier that it did not happen', async () => {
  const { w, h, over, plan, confirm } = await open(), s = h.session(), made = await plan(h, s, { content: '192.0.2.11' });
  confirm(made);
  w.lab.faults.push({ fault: 'timeout-before' });
  const r = await applyEdge(made.plan, await h.approve(s, made.plan), { requestId: REQUEST }, over(h, s)), id = r.entryRef!;
  const c = h.desk.board().cases[0]!;
  assert.ok(Date.parse(c.mayLandUntil!) - Date.parse(c.unknownSince) >= 86_400_000);
  await h.wait(30 * 60_000);
  const early = await h.desk.look(h.session(), id);
  assert.ok('next' in early);
  assert.deepEqual([early.lastLook!.seen, early.next, early.outcomes], ['before', 'wait', []]);
  await assert.rejects(h.desk.resolve(h.statement(id, { evidenceRef: early.lastLook!.evidenceRef })), { code: 'EVIDENCE_EARLY' });
  await h.wait(25 * 3_600_000);
  const end = await h.desk.look(h.session(), id);
  assert.ok('outcome' in end);
  assert.deepEqual([end.outcome, end.settledBy, h.desk.board().cases, w.lab.writes], ['not-applied', 'look', [], 1]);
});
