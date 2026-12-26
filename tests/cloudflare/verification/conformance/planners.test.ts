import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog, CHECK_NAMES, checkPlanners, VARIANTS, type Tamper } from './planners.ts';

test('all twelve planner variants plan, refuse, survive a broken source and repeat nothing', async () => {
  const rows = await checkPlanners();
  assert.deepEqual(rows.filter((r) => r.problems.length), []);
  assert.equal(rows.length, 12 * CHECK_NAMES.length);
  // A variant that the catalogue gets later has to be added to the answers.
  assert.deepEqual(catalog.operations.filter((o) => o.tool.startsWith('change.')).map((o) => `${o.tool}/${o.variant}`).sort(), [...VARIANTS].sort());
});

/** Each planted defect, the variant and the check that must see it. */
const DEFECTS: Readonly<Record<string, readonly [Tamper, string, string]>> = {
  'planning sends the change': [{ world: (w, ctx) => { const put = ctx['plans'].put; ctx['plans'].put = async (p: any) => { await put(p); await w.cloud.dispatch({ operationId: 'x', targetRef: p.target.ref, value: null, deadlineMs: 1, notAfter: new Date(w.clock.now() + 1000).toISOString() } as never); }; } }, 'change.plan/configure', 'success'],
  'asking whether it is valid stores a plan': [{ result: (r, w) => { w.planDocs.set('ref_plan-x', {} as never); return r; } }, 'change.validate/create', 'success'],
  'a deletion is called harmless': [{ result: (r) => ({ ...r, data: { ...r.data, risk: 'D', approvals: 1 } }) }, 'change.plan/delete', 'success'],
  'a removed binding is not mentioned': [{ result: (r) => ({ ...r, data: { ...r.data, changes: r.data.changes.slice(0, 1), changeCount: 1 } }) }, 'change.plan/update', 'success'],
  'the plan is for another state': [{ result: (r) => ({ ...r, data: { ...r.data, afterDigest: r.data.beforeDigest } }) }, 'change.plan/deploy', 'success'],
  'an old look counts as new': [{ world: (w, ctx) => { const { get } = ctx['snapshots']; ctx['snapshots'].get = async (ref: string) => ({ ...await get(ref), observedAt: new Date(w.clock.now()).toISOString() }); } }, 'change.plan/rollback', 'an old look'],
  'anybody owns it': [{ world: (_w, ctx) => { const { claims } = ctx['ownership']; let ref = ''; ctx['ownership'].claims = async (t: string) => { const c = await claims(t); return { ...c, claims: c.claims.map((x: any) => ({ ...x, ref })) }; }; const { get } = ctx['desired']; ctx['desired'].get = async (d: string) => { ref = 'ref_conformance-nobody1'; return get(d); }; } }, 'change.plan/configure', 'nobody\'s handles'],
  'a failed source is called fine': [{ result: (r) => { if (r.status !== 'unavailable') return r; const { error: _gone, ...rest } = r; return { ...rest, status: 'ok', data: { valid: true, problems: [] } }; } }, 'change.validate/deploy', 'a source breaks'],
  'the words of a broken source come out': [{ world: (w) => { const add = w.ledger.recordDecision.bind(w.ledger); w.ledger.recordDecision = async (d) => add({ ...d, note: 'CANARY-planner-do-not-disclose' } as never); } }, 'change.plan/create', 'a source breaks'],
  'the secret text comes out': [{ world: (w) => { const add = w.ledger.recordDecision.bind(w.ledger); w.ledger.recordDecision = async (d) => add({ ...d, note: JSON.stringify([...w.desiredDocs.values()]) } as never); } }, 'change.validate/update', 'redaction'],
  'nobody hears that the ledger is gone': [{ world: (w) => { const add = w.ledger.recordDecision.bind(w.ledger); w.ledger.recordDecision = async (d) => add(d).catch(() => 'ref_audit-0000000000000001'); } }, 'change.plan/create', 'no ledger'],
  'every question makes another plan': [{ world: (w, ctx) => { let n = 0; ctx['policy'].current = async () => ({ ...w.policyNow, planTtlMs: 900_000 - n++ }); } }, 'change.plan/configure', 'asked twice'],
};
for (const [name, [tamper, variant, check]] of Object.entries(DEFECTS)) test(`planted in a planner and found: ${name}`, async () => {
  const only = { variants: [variant], checks: [check] };
  assert.deepEqual((await checkPlanners({}, only))[0]!.problems, [], 'clean without the defect');
  const { problems } = (await checkPlanners(tamper, only))[0]!;
  assert.notDeepEqual(problems, []);
  assert.ok(!problems.some((p) => p.startsWith('the check broke')), problems.join('; '));
});
