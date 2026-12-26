import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HANDLES, type LeasedTransport } from '../../../../src/cloudflare/changes/hosted/index.ts';
import { accountRef, resourceRef } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { iso, type Kind, planChange, type Transport } from '../../../../src/cloudflare/changes/planner/index.ts';
import { SCOPE } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { evidenceRef, look, openCase, type RecoveryCase, type RecoveryPorts, releasePromote, workerRollback } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { commitOf, RecoveryWorld, SECRET, TARGETS } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { APPROVER, catalogue, HostedWorld, requestId } from './support.ts';

const MINUTE = 60_000;
const where = { project: 'alpha-stage', environment: 'production' as const };
const NAMES = new Map<string, string>([[TARGETS.worker, resourceRef(where, 'worker-deployment', 'api')], [TARGETS.web, resourceRef(where, 'pages-deployment', 'web')], [SCOPE, accountRef(where, 'main')]]);

async function open() {
  let leased: LeasedTransport | null = null, n = 0;
  const transport: Transport = { send: (q, c) => leased!.send(q, c) }, w = new RecoveryWorld({ n: 1 }, 'simulator', { names: NAMES, wire: { transport, credentials: HANDLES } });
  const sides = [{ ref: w.targets.worker, kind: 'worker.deployment' }, { ref: w.targets.web, kind: 'pages.deployment' }] as const;
  const h = await HostedWorld.open({
    environment: 'production', world: w.world, lab: w.lab, secret: SECRET, ownership: w.ctx.ownership as never, evidence: w.ctx.evidence as never, grants: [['read', 'Pages Read', 'main'], ['production', 'Pages Write', 'main']],
    executors: (t) => { leased = t; return [{ kinds: ['worker.deployment', 'pages.deployment'], adapter: w.ctx.adapter, around: () => sides }]; },
  });
  const over = (host: HostedWorld, s: TrustedSession): RecoveryPorts => ({ ...w.ctx, catalogue, ...host.hosted.for(s) });
  const reading = <T>(host: HostedWorld, s: TrustedSession, work: () => Promise<T>): Promise<T> => host.hosted.reading(s, sides[0], work, sides);
  const again = async (host: HostedWorld, s: TrustedSession, c: RecoveryCase, minutes = 0): Promise<RecoveryCase> => { await host.wait(minutes * MINUTE); return reading(host, s, () => look(c.ref, over(host, s))); };
  const start = (host: HostedWorld, s: TrustedSession, input: Parameters<typeof openCase>[0]): Promise<RecoveryCase> => reading(host, s, () => openCase(input, over(host, s)));
  /** Plans the next step, has it signed by the person who read its risks, and calls the tool. */
  const run = async (host: HostedWorld, s: TrustedSession, c: RecoveryCase) => {
    const step = c.packet.steps[c.done]!, kind: Kind = step.side === 'web' ? 'pages.deployment' : 'worker.deployment', target = w.targets[step.side], mine = host.hosted.for(s);
    const plan = await reading(host, s, async () => {
      const snapshot = await w.ctx.adapter.read(target, kind);
      w.world.addSnapshot(snapshot);
      const recoveryRef = step.action === 'rollback' ? evidenceRef(String(c.packet.knownGoodRef), step.side) : null;
      return planChange({ action: step.action, kind, targetRef: target, desiredRef: w.world.want(kind, step.value, { recoveryRef }), snapshotRef: snapshot.ref, ownerRef: (await w.world.ownership.claims(target)).claims[0]!.ref }, { ...w.ctx, catalogue, projectRef: mine.projectRef, actorRef: mine.actorRef } as never);
    });
    await host.plans.put(plan);
    w.confirmed.set(plan.ref, { planRef: plan.ref, caseRef: c.ref, codes: c.packet.findings.map((f) => f.code), principalRef: APPROVER, principalKind: 'human', at: iso(w.clock.now()) });
    const grantRef = await host.approve(s, plan), input = w.input(c, { plan, grantRef }, { requestId: requestId(++n) });
    return { plan, result: await reading(host, s, () => (plan.operation!.id.startsWith('worker.') ? workerRollback : releasePromote)(input, over(host, s))) };
  };
  const baseline = async (host: HostedWorld, s: TrustedSession): Promise<string> => { const done = await again(host, s, await start(host, s, { purpose: 'verify', workerTarget: w.targets.worker }), 6); assert.equal(done.status, 'verified', done.code); return done.receipt!.knownGood.ref; };
  return { w, h, over, again, start, run, baseline };
}

test('a rollback of a known release runs under policy, and is healthy only after somebody looked', async () => {
  const { w, h, again, start, run, baseline } = await open(), s = h.session(), good = await baseline(h, s);
  const { version, pkg } = w.upload({ n: 2 });
  w.lab.setTraffic([{ version_id: version, percentage: 100 }]);
  w.deploySite(pkg);
  let c = await start(h, s, { purpose: 'rollback', workerTarget: w.targets.worker, knownGoodRef: good, scope: 'paired', incident: w.incident() });
  assert.equal(c.status, 'open', c.code);
  for (let i = 0; i < 5 && c.status === 'open' && c.packet.steps[c.done]; i++) {
    const { result } = await run(h, s, c);
    assert.ok(['ok', 'pending'].includes(result.status), JSON.stringify(result));
    // Accepted by the provider is not healthy.
    assert.notEqual((await again(h, s, c)).status, 'verified');
    c = await again(h, s, c, 6);
  }
  assert.equal(c.status, 'verified', c.code);
  assert.deepEqual([...new Set(h.wire.lent)].sort(), ['read read', 'write production']);
  assert.equal(h.ledger.records.filter((r) => r.event === 'succeeded').length, c.packet.steps.length);
  assert.equal(w.world.ledger.entries.size, 0, 'the stand-in ledger was not used');
});

test('a promotion whose answer is lost is found again by a new process and never sent twice', async () => {
  const { w, h, again, start, run, baseline } = await open(), s = h.session(), good = await baseline(h, s);
  w.upload({ n: 2 });
  const c = await start(h, s, { purpose: 'promote', workerTarget: w.targets.worker, candidate: { api: commitOf(2), web: commitOf(2) }, knownGoodRef: good });
  assert.equal(c.status, 'open', c.code);
  w.lab.faults.push({ on: 'traffic', fault: 'late', delayMs: 2 * MINUTE });
  const { plan, result } = await run(h, s, c), writes = w.lab.log.filter((l) => l.method !== 'GET').length;
  assert.equal(result.status, 'unknown', JSON.stringify(result));
  w.clock.advance(3 * MINUTE);
  const next = await h.restart(), t = next.session(), after = await again(next, t, c);
  assert.equal(after.done, 1, after.code);
  assert.equal((await next.hosted.for(t).ledger.find(plan.ref))!.state, 'reconciled');
  assert.equal(w.lab.log.filter((l) => l.method !== 'GET').length, writes);
});

test('a deployment by somebody else after the approval stops the recovery at its last check', async () => {
  const { w, h, start, run, baseline } = await open(), s = h.session(), good = await baseline(h, s);
  w.upload({ n: 2 });
  const { version } = w.upload({ n: 3 });
  const c = await start(h, s, { purpose: 'promote', workerTarget: w.targets.worker, candidate: { api: commitOf(2), web: commitOf(2) }, knownGoodRef: good });
  const approve = h.approve.bind(h);
  h.approve = async (...a) => { const ref = await approve(...a); w.lab.setTraffic([{ version_id: version, percentage: 100 }]); return ref; };
  const before = w.lab.log.filter((l) => l.method !== 'GET').length, { result } = await run(h, s, c);
  assert.notEqual(result.status, 'ok');
  assert.equal(w.lab.log.filter((l) => l.method !== 'GET').length, before);
});
