// What the baseline does not name was judged by nobody.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ok, sound } from './support.ts';

test('what was read and is not in the baseline keeps the report open, and only what is missing is said', async () => {
  // Two halves, so that a word that belongs to the other half would show.
  const halves: readonly (readonly [object, readonly string[]])[] = [
    [{ access: [], tls: [], dns: [], dnsZones: [] }, ['access-app-not-in-baseline', 'dns-record-not-in-baseline', 'tls-zone-not-in-baseline']],
    [{ waf: [], api: [], apiZones: [], bindings: [] }, ['api-operation-not-in-baseline', 'waf-zone-not-in-baseline', 'worker-bindings-not-in-baseline']],
  ];
  for (const [part, words] of halves) {
    const s = await sound(), { baselineRef, documents } = s.w;
    documents.set(baselineRef, { ...documents.get(baselineRef) as object, ...part });
    const r = await s.run();
    assert.deepEqual([r.outcome, r.open.filter((x) => x.endsWith('-not-in-baseline')), r.assessment.findings.filter((f) => f.classification === 'deviation')], ['not-enough-evidence', words, []]);
  }
});

test('an Access app that is open to everyone and that nobody named is not a clean report', async () => {
  const everyone = [{ id: 'f'.repeat(32), decision: 'bypass', precedence: 1, reusable: false, include: [{ everyone: {} }] }];
  const s = await sound((q) => (/\/access\/apps\/[^/]+\/policies$/.test(q.path) ? ok(everyone) : null)), { baselineRef, documents } = s.w;
  const named = await s.run();
  assert.deepEqual([named.outcome, named.assessment.findings.map((f) => f.ruleId)], ['deviations-found', ['access-coverage']], 'the app is open');
  documents.set(baselineRef, { ...documents.get(baselineRef) as object, access: [] });
  const r = await s.run();
  assert.deepEqual([r.outcome, r.assessment.findings, r.open.includes('access-app-not-in-baseline')], ['not-enough-evidence', [], true]);
  // One named app does not speak for another.
  documents.set(baselineRef, { ...documents.get(baselineRef) as object, access: [{ target: s.w.ref('apex'), public: true }] });
  assert.ok((await s.run()).open.includes('access-app-not-in-baseline'));
});
