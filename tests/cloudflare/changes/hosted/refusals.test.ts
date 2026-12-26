// Every variant of `edge.configure` (#98) against everything that has to stop it,
// under the real policy engine, approval and ledger. The provider is a lab. What
// counts is that no write leaves, whichever part of the host says no.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyEdge, edgeConfigure, planEdge } from '../../../../src/cloudflare/changes/edge-changes/index.ts';
import { EdgeWorld, REFS } from '../../../../src/cloudflare/changes/edge-changes/testing.ts';
import { openEdge, type Variant, VARIANTS } from './edges.ts';
import { REQUEST, requestId } from './support.ts';

type Open = Awaited<ReturnType<typeof openEdge>>;
const MINUTE = 60_000, OTHER = 'ref_zone-of-others-0001';
/** The engine lends no credential for reads of class S, and who may enter is one. So this one stops before its plan. */
const CLOSED = 'access-policy';
const RUN = VARIANTS.filter((v) => v.name !== CLOSED);

/** Everything is ready to be sent: planned, looked at and signed. */
async function ready(v: Variant, options?: Parameters<typeof openEdge>[1]) {
  const x = await openEdge(v, options), s = x.h.session(), made = await x.plan(s);
  x.confirm(made);
  return { ...x, s, made, grant: await x.h.approve(s, made.plan) };
}
const nothingLeft = (x: Pick<Open, 'w' | 'h'>, name: string): void => {
  assert.deepEqual([x.w.lab.writes, x.w.lab.effects, x.h.wire.lent.filter((l) => l.startsWith('write')).length], [0, 0, 0], name);
};
/** Changes one thing after the approval, and expects that nothing leaves. Says who refused. */
async function stopped(v: Variant, change: (x: Awaited<ReturnType<typeof ready>>) => void | Promise<void>, options?: Parameters<typeof openEdge>[1]): Promise<string> {
  const x = await ready(v, options);
  await change(x);
  const r = await x.apply(x.s, x.made.plan, x.grant);
  assert.ok(['denied', 'failed'].includes(r.status), `${v.name} ${r.status} ${r.code}`);
  nothingLeft(x, `${v.name} ${r.code}`);
  assert.equal(x.h.ledger.unresolved().length, 0);
  // A second try with the same approval changes nothing about that.
  await x.apply(x.s, x.made.plan, x.grant);
  nothingLeft(x, `${v.name} again`);
  return r.code;
}
/** The plan itself is refused. */
async function unplanned(v: Variant, change: Value | null, before: (x: Open) => void = () => {}): Promise<string> {
  const x = await openEdge(v), s = x.h.session();
  before(x);
  const code = await x.plan(s, { ...v.values[0], ...change }).then(() => 'planned', (e: { code?: string }) => String(e.code));
  assert.notEqual(code, 'planned', v.name);
  nothingLeft(x, v.name);
  return code;
}
/** What each variant answers. */
const codes = async (over: readonly Variant[], of: (v: Variant) => Promise<string>): Promise<Record<string, string>> => Object.fromEntries(await Promise.all(over.map(async (v) => [v.name, await of(v)] as const)));

const each = (over: readonly Variant[], code: string): Record<string, string> => Object.fromEntries(over.map((v) => [v.name, code]));
const zoned = (v: Variant): boolean => v.listed[2] === 'site';

test('eight of the nine variants run under the real policy, and Access stays closed there', async () => {
  for (const v of RUN) {
    const x = await ready(v), r = await x.apply(x.s, x.made.plan, x.grant);
    assert.deepEqual([r.status, x.made.plan.risk, x.w.lab.writes, x.w.lab.effects], ['ok', 'H', 1, 1], `${v.name} ${r.code}`);
    assert.deepEqual(x.h.wire.lent.filter((l) => l.startsWith('write')), ['write development']);
  }
  assert.equal(await unplanned(VARIANTS.find((v) => v.name === CLOSED)!, null), 'NO_CREDENTIAL');
});

test('wrong zone or account: refused when it is planned, and again when it changed after the approval', async () => {
  // The request names another zone or Worker than the one its target is in.
  assert.deepEqual(await codes(RUN, (v) => unplanned(v, zoned(v) ? { zoneRef: OTHER } : { worker: 'live' })), { ...each(RUN, 'REPLACEMENT_REFUSED'), 'dns-create': 'WRONG_PARENT', 'waf-create': 'WRONG_PARENT' });
  // The handle suddenly stands for something in another zone or account.
  const moved = await codes(RUN, (v) => stopped(v, (x) => x.entry(zoned(v) ? { zone: { ...x.w.entries.get(x.ref)!.zone!, id: 'f'.repeat(32) } } : { accountId: 'f'.repeat(32) })));
  for (const [name, code] of Object.entries(moved)) assert.ok(['STATE_CHANGED', 'STATE_UNAVAILABLE'].includes(code), `${name} ${code}`);
  // The plan is for a handle that the profile of this project does not have.
  for (const v of RUN) {
    const x = await ready(v), { plan } = x.made, foreign = { ...plan, target: { ...plan.target, ref: 'ref_resource-of-somebody-else-01' } };
    assert.equal((await x.apply(x.s, foreign, x.grant)).status, 'denied', v.name);
    nothingLeft(x, v.name);
  }
});

test('a dependency of somebody else: refused when it is planned, and again when it changed hands after the approval', async () => {
  const delegated = (x: Open): void => { for (const name of ['new.lab.example', 'app.lab.example']) x.w.lab.record({ type: 'NS', name, content: 'ns.elsewhere.example', ttl: 300, proxied: false }); };
  const claimed = (x: Open): void => { x.w.world.projections.push(x.w.world.projection({ ref: x.ref, kind: x.target.kind, manager: 'terraform', environment: 'development' })); };
  const live = (x: Open): void => { x.w.workers.set('dev-lab', { ref: 'ref_worker-live-000001', environment: 'production' }); };
  const taken = (x: Open): void => { const db = x.h.ref('d1', 'scenes'); x.w.world.cloud.resources.set(db, { ...x.w.world.cloud.resources.get(db)!, environment: 'production' }); };
  const gone = (x: Open): void => { x.w.vault.clear(); };
  const cases: Readonly<Record<string, readonly [before: (x: Open) => void, change: Value | null, atPlan: string, late: string]>> = {
    'dns-create': [delegated, null, 'DELEGATED', 'DELEGATED'], 'dns-edit': [delegated, null, 'DELEGATED', 'DELEGATED'],
    'route-edit': [live, null, 'WORKER_OF_OTHER_ENVIRONMENT', 'WORKER_OF_OTHER_ENVIRONMENT'], 'tls-setting': [claimed, null, 'OWNER_CONFLICT', 'OWNER_CONFLICT'],
    'waf-create': [() => {}, { rulesetRef: 'ref_ruleset-of-others-01' }, 'WRONG_PARENT', 'OWNER_CONFLICT'], 'waf-edit': [() => {}, { rulesetRef: 'ref_ruleset-of-others-01' }, 'REPLACEMENT_REFUSED', 'OWNER_CONFLICT'],
    'worker-settings': [taken, null, 'DEPENDENCY_ENVIRONMENT', 'DEPENDENCY_MISSING'], 'worker-secret': [gone, null, 'SECRET_UNAVAILABLE', 'SECRET_UNAVAILABLE'],
  };
  const all = Object.keys(cases);
  assert.deepEqual(all, RUN.map((v) => v.name));
  assert.deepEqual(await codes(RUN, (v) => unplanned(v, cases[v.name]![1], cases[v.name]![0])), Object.fromEntries(all.map((n) => [n, cases[n]![2]])));
  // A ruleset cannot change under a rule, but another manager can take the rule over.
  assert.deepEqual(await codes(RUN, (v) => stopped(v, v.name.startsWith('waf') ? claimed : cases[v.name]![0])), Object.fromEntries(all.map((n) => [n, cases[n]![3]])));
});

test('a stale plan: the state is another one, or its time is over', async () => {
  const edits: Readonly<Record<string, (x: Open) => void>> = {
    'dns-create': ({ w }) => { w.lab.record({ type: 'A', name: 'new.lab.example', content: '192.0.2.20', ttl: 1, proxied: true, comment: w.mark([...w.entries.values()].find((e) => e.alias === 'new.lab.example')!.ref) }); },
    'dns-edit': ({ w }) => { w.lab.records[0] = { ...w.lab.records[0], content: '192.0.2.99' }; }, 'route-edit': ({ w }) => { w.lab.routes[0] = { ...w.lab.routes[0], script: 'other' }; },
    'tls-setting': ({ w }) => { w.lab.settings.set('min_tls_version', { id: 'min_tls_version', value: '1.0', editable: true }); }, 'waf-create': ({ w }) => { w.lab.rules.reverse(); }, 'waf-edit': ({ w }) => { w.lab.rules.reverse(); },
    'worker-settings': ({ w }) => { w.lab.script = { ...w.lab.script, compatibility_date: '2026-07-01' }; }, 'worker-secret': ({ w }) => { w.lab.versions.unshift('version-0002'); },
  };
  const got = await codes(RUN, (v) => stopped(v, edits[v.name]!));
  for (const [name, code] of Object.entries(got)) assert.ok(['STATE_CHANGED', 'STALE_STATE', 'IMPACT_CHANGED', 'STAGED_VERSION', 'BLOCKS_NEEDED_TRAFFIC'].includes(code), `${name} ${code}`);
  assert.deepEqual(await codes(RUN, (v) => stopped(v, async (x) => { await x.h.wait(20 * MINUTE); })), each(RUN, 'NOT_CONFIRMED'));
});

test('an absent scope: by the word of the inventory, and by the grants that somebody verified', async () => {
  const change = (x: Open, scopes: (permission: string) => { permission: string; boundaryRef: string }[]): void => x.entry({ scopes: scopes(x.w.entries.get(x.ref)!.scopes[0]!.permission) });
  assert.deepEqual(await codes(RUN, (v) => unplanned(v, null, (x) => change(x, () => []))), each(RUN, 'SCOPE_ABSENT'));
  assert.deepEqual(await codes(RUN, (v) => stopped(v, (x) => change(x, () => []))), each(RUN, 'SCOPE_ABSENT'));
  assert.deepEqual(await codes(RUN, (v) => stopped(v, (x) => change(x, (permission) => [{ permission, boundaryRef: OTHER }]))), each(RUN, 'SCOPE_ABSENT'));
  assert.deepEqual(await codes(RUN, (v) => stopped(v, (x) => change(x, (permission) => [...x.w.entries.get(x.ref)!.scopes, { permission: `${permission} All`, boundaryRef: OTHER }]))), each(RUN, 'SCOPE_TOO_WIDE'));
  // The inventory says yes, and the signed list of grants does not have it.
  const group = (v: Variant): string => ({ dns: 'DNS Write', route: 'Workers Routes Write', tls: 'Zone Settings Write', waf: 'Zone WAF Write', worker: 'Workers Scripts Write' })[v.name.split('-')[0]!]!;
  assert.deepEqual(await codes(RUN, (v) => stopped(v, () => {}, { without: group(v) })), each(RUN, 'NOT_SENT'));
});

test('a used approval opens nothing: not the same plan again, and not another one', async () => {
  for (const v of RUN) {
    const x = await ready(v), first = await x.apply(x.s, x.made.plan, x.grant);
    assert.equal(first.status, 'ok', `${v.name} ${first.code}`);
    const again = await x.apply(x.s, x.made.plan, x.grant);
    assert.deepEqual([again.code, again.entryRef, x.w.lab.writes], ['DUPLICATE', first.entryRef, 1], v.name);
    if (v.action === 'create') continue;
    const next = await x.plan(x.s, v.values[1]);
    x.confirm(next);
    // With the used one, and with a new one that belongs to the first plan only.
    const r = await x.apply(x.s, next.plan, x.grant);
    assert.deepEqual([r.status, x.w.lab.writes], ['denied', 1], `${v.name} ${r.code}`);
  }
});

test('no name makes a change harmless: not that of the target, and not that of the call', async () => {
  for (const v of RUN) {
    const x = await openEdge(v), s = x.h.session();
    if (v.action !== 'create') x.entry({ alias: v.name === 'worker-secret' ? 'MAIL_KEY' : 'harmless-test' });
    const made = await x.plan(s), ctx = x.over(x.h, s);
    x.confirm(made);
    const grant = await x.h.approve(s, made.plan);
    assert.deepEqual([made.plan.risk, made.plan.approval.humans], ['H', 1], v.name);
    for (const other of VARIANTS.filter((o) => o.name !== v.name)) assert.equal((await edgeConfigure({ v: 1, requestId: requestId(7), target: x.ref, change: other.name, planRef: made.plan.ref, grantRef: grant }, ctx)).status, 'denied', `${v.name} as ${other.name}`);
    // A copy that says it is only class D is not the plan that was signed.
    assert.equal((await x.apply(s, { ...made.plan, risk: 'D' }, grant)).status, 'denied');
    nothingLeft(x, v.name);
  }
});

test('all nine variants, Access too, stop in the same five cases where the planner runs alone', async () => {
  const kinds: Readonly<Record<string, (w: EdgeWorld, ref: string, planRef: string) => void>> = {
    'wrong zone or account': (w, ref) => { const e = w.entries.get(ref)!; w.entries.set(ref, { ...e, ...(e.zone ? { zone: { ...e.zone, id: 'f'.repeat(32) } } : { accountId: 'f'.repeat(32) }) }); },
    'somebody else owns it': (w, ref) => { w.world.projections.push(w.world.projection({ ref, kind: w.entries.get(ref)!.kind, manager: 'terraform', environment: 'development' })); },
    'the plan is too old': (w) => { w.clock.advance(20 * MINUTE); },
    'the scope is absent': (w, ref) => { w.entries.set(ref, { ...w.entries.get(ref)!, scopes: [] }); },
  };
  const open = async (v: Variant) => { const w = new EdgeWorld(), { plan } = await planEdge(await w.ask(v.action, v.lab, v.action === 'create' ? v.values[0] : await w.value(v.lab, v.values[0])), w.ctx); return { w, plan, grant: w.approve(plan.ref) }; };
  let count = 0;
  for (const v of VARIANTS) {
    for (const [name, change] of Object.entries(kinds)) {
      const { w, plan, grant } = await open(v);
      change(w, v.lab, plan.ref);
      const r = await applyEdge(plan, grant, { requestId: REQUEST }, w.ctx);
      assert.ok(['denied', 'failed'].includes(r.status), `${v.name}, ${name}: ${r.status} ${r.code}`);
      assert.equal(w.lab.writes, 0, `${v.name}, ${name}`);
      count++;
    }
    const { w, plan, grant } = await open(v);
    assert.equal((await applyEdge(plan, grant, { requestId: REQUEST }, w.ctx)).status, 'ok', v.name);
    const again = await applyEdge(plan, grant, { requestId: requestId(2) }, w.ctx);
    assert.deepEqual([again.code, w.lab.writes], ['DUPLICATE', 1], `${v.name}, used approval`);
    count++;
  }
  assert.equal(count, 45);
  // Who may enter depends on groups. One that nobody here knows makes the policy unreadable, so there is no plan.
  const w = new EdgeWorld();
  w.lab.policies.set('policy-admin', { ...w.lab.policies.get('policy-admin'), include: [{ group: { id: 'group-of-others' } }] });
  await assert.rejects(async () => planEdge(await w.ask('update', REFS.policy, { sessionMinutes: 60 }), w.ctx), { name: 'Refusal' });
  assert.equal(w.lab.writes, 0);
});
