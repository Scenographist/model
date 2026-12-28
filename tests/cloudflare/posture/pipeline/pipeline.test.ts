import assert from 'node:assert/strict';
import test from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { validate } from '../../../../src/core/json-schema.ts';
import { createPipeline, markdown, REPORT } from '../../../../src/cloudflare/posture/pipeline/index.ts';
import { assertNoViolations } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { METRICS_FRAGMENT } from '../../../../src/cloudflare/signals/analytics/index.ts';
import { FRAGMENTS, lines, open, sound, type World } from './support.ts';

for (const environment of ['production', 'preview'] as const) {
  test(`from an authorized project to a report, on the real transport, policy and ledger: ${environment}`, async () => {
    const w = await open({ environment });
    const r = await w.run();
    assert.deepEqual(validate(REPORT, r).errors, []);
    assert.equal(r.outcome, 'deviations-found');
    const found = lines(r).filter((l) => !l.startsWith('grant-excess'));
    const both = ['binding-drift deviation type plain_text binding-undeclared count-1', 'binding-drift deviation type secret_text binding-undeclared count-1'];
    assert.deepEqual(found, environment === 'production' ? [...both, 'worker-exposure deviation version-urls public-address-not-approved'] : [
      'access-coverage deviation - bypass-for-everyone policies-89eb1a0cda25', ...both, 'storage-exposure deviation custom-domains domain-outside-scope domains-62b8349c9323 outside-1', 'storage-exposure deviation r2.dev public-address-not-approved',
      'tls-minimum deviation - minimum-1-0', 'tls-mode deviation - mode-flexible', 'waf-phase deviation http_ratelimit no-active-rule', 'worker-exposure deviation workers.dev public-address-not-approved',
    ]);
    // Everything that the assignment asks of a finding.
    for (const f of r.assessment.findings) for (const key of ['ref', 'targetRef', 'evidenceRefs', 'source', 'observedAt', 'severity', 'confidence', 'ruleVersion', 'remediation', 'verification', 'limitations'] as const) assert.ok(f[key] !== undefined && String(f[key]).length, `${f.ruleId} ${key}`);
    // Bindings, the queue and both frontends are joined by provider identity.
    const { counts, unresolved } = r.relationships;
    assert.deepEqual([counts['binds']!['matched'], counts['produces']!['matched'], counts['consumes']!['matched'], counts['dependsOn']!['matched'], unresolved], [4, 1, 1, 2, []]);
    assert.ok(counts['routesTo']!['undeclared'] === 2 && counts['deploys']!['undeclared'] === 1);
    assert.ok(r.resources.length >= 14 && r.readings.every((x) => x.status === 'ok'), JSON.stringify(r.readings.filter((x) => x.status !== 'ok')));
    // Whatever was asked is in the ledger, and nothing was written.
    assert.equal(new Set(r.readings.map((x) => x.auditId)).size, r.readings.length);
    assert.ok(w.seen.every((q) => q.method === 'GET' || q.path === '/graphql' || q.path.endsWith('/query')));
    assert.deepEqual([w.sim.effects.length, w.failed], [0, []]);
    assertNoViolations(w.sim);
    w.clean([r, markdown(r)]);
  });
}

test('a project without a deviation says so only when nothing at all is missing', async () => {
  const s = await sound();
  const r = await s.run();
  assert.deepEqual([r.outcome, r.open, r.assessment.findings], ['no-deviation-seen', [], []]);
  assert.ok(r.assessment.rules.every((x) => x.passed > 0));
  assert.match(markdown(r), /Everything that the baseline names was read, and nothing differed\./);
  // The same project gives the same words.
  const again = await (await sound()).run();
  assert.deepEqual(again, r);
});

test('what is switched off is named and never called', async () => {
  const w = await open();
  const r = await w.run();
  const state = (tool: string): string[] => r.capabilities.filter((c) => c.tool === tool).map((c) => [c.state, ...c.reasons].join(' '));
  assert.deepEqual([state('logs.query'), state('health.inspect'), state('usage.inspect')], [['disabled disabled'], ['not-asked needs-its-own-request'], ['not-offered not-in-catalogue']]);
  assert.ok(!w.asked.some((a) => /^(logs|health|usage)\./.test(a)) && !w.seen.some((q) => q.path.includes('observability')));
});

test('a tool that the catalogue does not have is named in every reading that needed it', async () => {
  const r = await (await open({ fragments: FRAGMENTS.filter((f) => f !== METRICS_FRAGMENT) })).run();
  const at = r.readings.filter((x) => x.tool === 'metrics.query');
  assert.ok(at.length);
  assert.deepEqual([...new Set(at.map((x) => [x.status, ...x.reasons].join(' ')))], ['not-offered not-in-catalogue']);
  assert.ok(r.measurements.length && r.measurements.every((m) => m.state === 'not-read' && !m.complete));
});

test('the page names the binding of an unresolved relation, and leaves the place empty where there is none', async () => {
  const r = await (await open()).run(), one = { kind: 'binds', from: 'ref-a', to: 'ref-b', state: 'absent' };
  const text = markdown({ ...r, relationships: { ...r.relationships, unresolved: [{ ...one, label: 'DB' }, one] as typeof r.relationships.unresolved } });
  assert.match(text, /\| binds \| ref-a \| ref-b \| DB \| absent \|\n\| binds \| ref-a \| ref-b \|  \| absent \|/);
});

test('a session that ends on the way gives no report', async () => {
  let n = 0;
  const w: World = await open({ provider: (q) => { if (q.path.endsWith('/subdomain') && n++ === 0) w.policy.t.authority.revokeProfile(); return null; } });
  await assert.rejects(w.run(), (e) => e instanceof Refusal && ['DENIED', 'SESSION_NOT_LIVE', 'PROFILE_REVOKED'].includes(e.code));
  const before = w.seen.length;
  await assert.rejects(w.run());
  assert.equal(w.seen.length, before, 'and nothing more is asked');
});

test('without a baseline, a configuration or grants the report says what it could not judge', async () => {
  const w = await open({ declared: false, identity: false, baseline: () => ({ grants: [{ slot: 'read', group: 'DNS Read', scopeRef: 'ref_0000000000000000' }] }) });
  w.documents.clear();
  const r = await w.run();
  assert.deepEqual([r.outcome, r.assessment.status, r.assessment.findings, r.assessment.assessmentRef], ['not-enough-evidence', 'denied', [], undefined]);
  assert.ok(r.open.includes('not-assessed'));
  assert.ok(r.readings.length > 20, 'the inventory is still there');
});

test('an operation that could write is refused before it is called, whatever its name says', async () => {
  const w = await open(), { catalog } = w.session.options, asked: string[] = [];
  const pipeline = createPipeline({
    session: w.session, posture: w.posture, newRequestId: () => '00000000-0000-4000-9000-000000000001', call: (tool) => { asked.push(tool); return Promise.reject(new Error('not reached')); },
    catalog: { ...catalog, operations: catalog.operations.map((o) => (o.tool === 'inventory.list' ? { ...o, effect: 'write' } : o)) },
  });
  await assert.rejects(pipeline.run({ baselineRef: w.baselineRef }), /is not a read/);
  assert.deepEqual(asked, []);
});

test('a scope that changes between two answers gives no report, although each answer was allowed', async () => {
  const w = await open(), { options } = w.session;
  const scopes = options.scopes as { current: typeof options.scopes.current }, real = scopes.current.bind(scopes);
  const call = (): Promise<never> => {
    scopes.current = (session) => { const now = real(session); return now && { ...now, resources: now.resources.slice(1) }; };
    return Promise.resolve({ v: 1, requestId: 'x', status: 'failed', evidenceRefs: [], warnings: [], observedAt: '', auditId: 'x' } as never);
  };
  const pipeline = createPipeline({ session: w.session, posture: w.posture, catalog: options.catalog, newRequestId: () => '00000000-0000-4000-9000-000000000001', call });
  await assert.rejects(pipeline.run({ baselineRef: w.baselineRef }), /the authority changed during the run/);
});

test('a page for people cannot be broken by a value', async () => {
  const w = await open(), r = await w.run({ window: null });
  const text = markdown({ ...r, resources: r.resources.map((x) => (x.alias === 'api' ? { ...x, alias: 'a|b\n# c' } : x)) });
  assert.ok(text.includes('a\\|b # c') && !text.includes('\n# c'));
});
