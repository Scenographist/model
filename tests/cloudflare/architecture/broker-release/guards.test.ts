// Rules of the broker's host that could be broken without any other test noticing.
// Each was found by damaging the rule. Each test fails when its rule is damaged.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonicalJson } from '../../../../src/core/json-schema.ts';
import { digestJson } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { JournalPlanStore, projectRef, subjectRef } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { approvalFor, catalogueOf, type ChangePlan, planChange, planProblems, seal } from '../../../../src/cloudflare/changes/planner/index.ts';
import { FileJournal, firstLink, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import { activate } from '../../../../src/cloudflare/architecture/broker-release/index.ts';
import { fragment, scope } from '../transport/support.ts';
import { catalog as reviewed, deployment, Host, REQUEST } from './planned-support.ts';
import { deploy, gate, gated, newSim, release } from './support.ts';

const code = (want: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, want); return true; };
const HOUR = 3_600_000;

test('an answer that needs a person each time is never kept, and without a time nothing is', async () => {
  const sensitive = structuredClone(fragment) as any;
  const operation = sensitive.operations.find((o: any) => o.tool === 'dns.records');
  operation.risk.production = 'S'; operation.approval.production = 'sensitive-grant';
  const catalog = gated(sensitive);
  for (const [what, ports, cacheMs, sent] of [['routine', {}, 60_000, 1], ['sensitive', { catalog }, 60_000, 2], ['no time to keep it', {}, 0, 2]] as const) {
    const sim = newSim(), installed = release({ catalogDigest: 'catalog' in ports ? catalog.digest : release().manifest.catalogDigest });
    const d = deploy(sim, 'aurora', { installed, config: { cacheMs }, ports: { authorize: () => ({ ...scope(), subject: 'agent' }), ...ports } });
    for (const n of [1, 2]) assert.equal((await d.call('dns.records', d.input(n))).status, 'ok', what);
    assert.equal(sim.attempts.length, sent, what);
  }
});

/** A deployment that its set made destructive, with evidence that the earlier state can come back. */
async function destructive(change: { readonly expiresAt?: string; readonly verified?: boolean; readonly environment?: string } = {}) {
  const h = await Host.open(), { world } = h, target = h.put();
  world.policyNow = { ...world.policyNow, destructive: true };
  const s = h.p.session('operator', { subject: 'agent:destroyer' });
  const recoveryRef = world.addEvidence('backup', target, { environment: 'production', ...change } as never);
  const made = await planChange(await world.ask('deploy', target, deployment('two'), { recoveryRef }), { ...world, catalogue: catalogueOf(reviewed), projectRef: projectRef(h.p.t.profile), actorRef: subjectRef(s.subject) } as never);
  const { ref: _r, digest: _d, ...body } = made;
  const plan = seal({ ...body, risk: 'X', approval: approvalFor('X', false) } as never) as ChangePlan;
  assert.deepEqual(planProblems(plan), []);
  await h.plans.put(plan);
  return { h, s, plan, recoveryRef };
}

test('a destructive plan needs two people and its own credential, also on the host', async () => {
  const { h, s, plan } = await destructive();
  const r = await h.changes.requestApproval(s, plan.ref);
  assert.deepEqual([r.risk, r.approvalsNeeded, r.recoveryEvidenceRef], ['X', 2, plan.recovery.evidenceRef]);
  h.p.engine.submitApproval(h.p.sign(r));
  assert.notEqual((await h.changes.apply(s, { planRef: plan.ref, requestId: REQUEST })).status, 'ok', 'one person is not enough');
  assert.equal(h.sends, 0);
  h.p.engine.submitApproval(h.p.sign(r, 'person:second', 'confirm'));
  const before = h.now(), done = await h.changes.apply(s, { planRef: plan.ref, requestId: REQUEST });
  // Its own credential may not write Workers here, and the ordinary one does not take its place.
  assert.deepEqual([done.status, h.sends, h.now(), h.leases.filter((l) => l.startsWith('write'))], ['unknown', 0, before, []]);
});

test('without evidence that holds now, nobody is even asked to approve a destructive plan', async () => {
  for (const change of [{ verified: false }, { environment: 'development' }]) {
    const { h, s, plan } = await destructive(change);
    await assert.rejects(h.changes.requestApproval(s, plan.ref), code('RECOVERY_EVIDENCE'), JSON.stringify(change));
  }
  const { h, s, plan, recoveryRef } = await destructive();
  const e = h.world.evidenceDocs.get(recoveryRef)!;
  h.world.evidenceDocs.set(recoveryRef, { ...e, expiresAt: new Date(h.world.clock.now()).toISOString() });
  await assert.rejects(h.changes.requestApproval(s, plan.ref), code('RECOVERY_EVIDENCE'), 'it ends at this moment');
  h.world.evidenceDocs.set(recoveryRef, { ...e, expiresAt: new Date(h.world.clock.now() + HOUR).toISOString() });
  assert.equal((await h.changes.requestApproval(s, plan.ref)).risk, 'X');
});

test('a plan in the journal has to be whole, even if every link of the journal fits', async () => {
  const h = await Host.open();
  h.put();
  const plan = await h.plan(), at = { project: 'alpha-stage', environment: 'production' }, first = firstLink(at.project, at.environment);
  const open = (given: unknown) => {
    const store = new MemoryJournal(), body = { seq: 0, previous: first, plan: given };
    store.header = h.planLines instanceof MemoryJournal ? h.planLines.header : null;
    store.lines = [canonicalJson({ ...body, digest: digestJson(body) } as never)];
    return JournalPlanStore.open({ store, ...at });
  };
  assert.deepEqual((await open(plan)).read(plan.ref), plan);
  const { ref: _r, digest: _d, ...body } = plan, sealed = (target: object) => seal({ ...body, target: { ...plan.target, ...target } } as never);
  const wrong: Record<string, unknown> = {
    'another reference': { ...plan, ref: 'ref_another-plan00000' }, 'another digest': { ...plan, digest: digestJson('x') }, 'another environment': sealed({ environment: 'preview' }),
    'a target without a name': sealed({ ref: 7 }), 'a kind that does not exist': sealed({ kind: 'no.such' }), 'a kind from the prototype': sealed({ kind: 'constructor' }), 'no target': { ...plan, target: null }, 'no plan': null,
  };
  for (const [name, given] of Object.entries(wrong)) await assert.rejects(open(given), code('JOURNAL_DAMAGED'), name);
});

test('an empty journal of plans is known by its first link, and by nothing else', async () => {
  const at = { project: 'alpha-stage', environment: 'production' }, first = firstLink(at.project, at.environment);
  const open = (expect: { seq: number; digest: string }) => JournalPlanStore.open({ store: new MemoryJournal(), ...at, expect });
  assert.deepEqual((await open({ seq: -1, digest: first })).head, { seq: -1, digest: first });
  for (const expect of [{ seq: -1, digest: digestJson('x') }, { seq: 0, digest: first }, { seq: 3, digest: digestJson('x') }]) await assert.rejects(open(expect), code('JOURNAL_TRUNCATED'), JSON.stringify(expect));
});

test('whoever approves a plan sees the artifact that will run', async () => {
  const h = await Host.open();
  h.put();
  const s = h.p.session(), plan = await h.plan(), r = await h.changes.requestApproval(s, plan.ref);
  assert.match(String(plan.artifactDigest), /^[0-9a-f]{64}$/);
  assert.deepEqual([r.plan!.ref, r.plan!.artifactDigest, r.plan!.beforeDigest, r.plan!.afterDigest], [plan.ref, plan.artifactDigest, plan.beforeDigest, plan.afterDigest]);
});

test('one journal on disk is not enough: records and plans both have to outlive the process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-')), files: FileJournal[] = [], file = (name: string) => { const j = new FileJournal(join(dir, name)); files.push(j); return j; };
  try {
    await assert.rejects(Host.open({ simulated: false, records: file('a') }), code('HOST_UNSAFE'));
    await assert.rejects(Host.open({ simulated: false, planLines: file('b') }), code('HOST_UNSAFE'));
    await Host.open({ simulated: false, records: file('c'), planLines: file('d') });
  } finally { for (const j of files) await j.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a target that is not fully known, or is another one, stops an approved plan before anything is sent', async () => {
  const wrong = [{ unknownFields: ['/new'] }, { complete: false }, { state: 'inaccessible' }, { state: 'absent' }, { value: null }, { targetRef: 'ref_another-target00000' }, { kind: 'kv.namespace' }, { environment: 'preview' }];
  for (const change of wrong) {
    const h = await Host.open(), { apply } = await h.ready(), { cloud } = h.world, read = cloud.read.bind(cloud);
    cloud.read = async (ref) => ({ ...(await read(ref)), ...change }) as never;
    assert.notEqual((await apply()).status, 'ok', JSON.stringify(change));
    assert.equal(h.sends, 0, JSON.stringify(change));
  }
});

test('nobody is asked to approve a plan that changes nothing', async () => {
  const h = await Host.open();
  h.put();
  const s = h.p.session(), plan = await h.plan('one');
  assert.equal(plan.status, 'no-op');
  await assert.rejects(h.changes.requestApproval(s, plan.ref), code('NO_CHANGE'));
});

test('one operation without evidence from the provider keeps the whole package closed', () => {
  const all = gate(), proven = JSON.parse(JSON.stringify(fragment));
  for (const o of proven.operations) { o.source.kind = 'provider'; if (o.permissions.evidence) o.permissions.evidence.kind = 'provider'; }
  const kinds = new Set<string>();
  for (const [i, o] of proven.operations.entries()) for (const part of ['source', 'evidence'] as const) {
    if (part === 'evidence' && !o.permissions.evidence) continue;
    const given = JSON.parse(JSON.stringify(proven));
    (part === 'source' ? given.operations[i].source : given.operations[i].permissions.evidence).kind = 'synthetic';
    const catalog = gated(given), built = release({ host: 'separate-package', catalogDigest: catalog.digest });
    kinds.add(o.provider.kind);
    assert.throws(() => activate({ ...all, catalog, release: built, policy: { ...all.policy, releaseDigest: built.digest } }), /NOT_READY: .*1 operations have no evidence/, `${o.tool} ${part}`);
  }
  assert.deepEqual([...kinds].sort(), ['graphql', 'rest']);
});
