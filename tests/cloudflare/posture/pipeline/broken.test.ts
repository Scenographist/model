// What the provider does wrong, one thing at a time.
import assert from 'node:assert/strict';
import test from 'node:test';
import { markdown } from '../../../../src/cloudflare/posture/pipeline/index.ts';
import { json, ok, reading, sound, type Wire } from './support.ts';

/** One broken answer at a time. The rule that needed it must not pass, and no other rule may change. */
const BROKEN: readonly (readonly [string, (q: Wire) => ReturnType<typeof ok> | null, string, readonly [string, string], string])[] = [
  ['a missing permission', (q) => (q.path.endsWith('/settings/ssl') ? json({ success: false, errors: [{ code: 10_000, message: 'CANARY' }], result: null }, 403) : null), 'tls-mode', ['controls.inspect', 'tls'], 'partial'],
  ['an overloaded provider that never recovers', (q) => (q.path.endsWith('/subdomain') ? json('{}', 429, { 'retry-after': '1' }) : null), 'worker-exposure', ['worker.inspect', 'exposure'], 'unavailable'],
  ['an answer that is not JSON', (q) => (q.path.endsWith('/domains/managed') ? json('<html>CANARY') : null), 'storage-exposure', ['state.inspect', 'publicAccess'], 'partial'],
  ['a value of the wrong type', (q) => (q.path.endsWith('/domains/managed') ? ok({ enabled: 'false' }) : null), 'storage-exposure', ['state.inspect', 'publicAccess'], 'partial'],
  ['a server fault', (q) => (q.path.endsWith('/dns_records') ? json('{}', 500) : null), 'dns-exposure', ['controls.inspect', 'dns'], 'unavailable'],
];
for (const [name, breaks, rule, [tool, variant], status] of BROKEN) {
  test(`${name} is missing evidence, and never a pass`, async () => {
    const s = await sound(breaks);
    const r = await s.run();
    assert.deepEqual([r.outcome, r.assessment.findings.some((f) => f.classification === 'deviation')], ['not-enough-evidence', false]);
    assert.ok(r.open.includes('missing-evidence') && r.open.includes('readings-not-whole'), r.open.join());
    assert.deepEqual([...new Set(r.assessment.findings.map((f) => f.ruleId))], [rule]);
    const at = reading(r, tool, variant);
    assert.equal(at.status, status);
    assert.ok(at.reasons.length);
    assert.equal(r.capabilities.find((c) => c.tool === tool && c.variant === variant)!.state, status === 'partial' ? 'partly' : 'not-answered');
    const others = r.capabilities.filter((c) => c.tool === tool && c.variant !== variant && c.state !== 'none-assigned');
    assert.ok(others.length);
    assert.deepEqual(others.filter((c) => c.state !== 'answered'), [], 'the other views of the same tool were answered');
    assert.match(markdown(r), /This is not a pass\./);
    s.w.clean([r, markdown(r)]);
  });
}

test('a refusal by an overloaded provider that passes changes nothing but the number of calls', async () => {
  const seen = new Map<string, number>();
  const s = await sound((q) => { const n = (seen.get(q.path) ?? 0) + 1; seen.set(q.path, n); return n === 1 && /\/(subdomain|dns_records|rulesets)$/.test(q.path) ? json('{}', 503) : null; });
  const r = await s.run(), plain = await (await sound()).run();
  assert.deepEqual([r.outcome, r.assessment.findings, r.assessment.rules], [plain.outcome, plain.assessment.findings, plain.assessment.rules]);
  assert.ok(s.w.seen.length >= plain.readings.length && seen.get([...seen.keys()].find((p) => p.endsWith('/subdomain'))!) === 2);
});
