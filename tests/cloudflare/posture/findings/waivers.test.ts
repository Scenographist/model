// An exception that is not valid must not hide the deviation that it is about, and evidence that nobody can follow is none.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Json, JsonObject } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { assess, type Check, type ExceptionsUse, type Finding, parseBaseline, type Posture, type Rule, RULES } from '../../../../src/cloudflare/posture/findings/index.ts';
import { CANARY, type Case, dataOf, setup, worldOf } from './support.ts';

const FLEXIBLE = { '/provider/ssl/value': 'flexible', '/provider/dns/www/proxied': false } as const;
const GOOD: JsonObject = { id: 'tls-move', rule: 'tls-mode', version: 1, targetRef: '@site', subject: null, conditions: ['mode-flexible'], reason: 'migration', requestedBy: 'person:asks', approvedBy: 'person:decides', approvedAt: '2025-12-20T00:00:00.000Z', expiresAt: '2026-02-20T00:00:00.000Z' };
interface Answer { findings: Finding[]; exceptions: ExceptionsUse; summary: { ruleId: string; accepted: number; deviations: number }[] }
/** The findings about TLS and DNS, with one or more exceptions. */
async function with_(entries: readonly JsonObject[], change: Case['change'] = FLEXIBLE) {
  const s = setup(worldOf({ ...change, '/exceptions': entries as unknown as Json })), r = await s.assess(), d = dataOf<Answer>(r);
  return { r, d, tls: d.findings.find((f) => f.ruleId === 'tls-mode')!, dns: d.findings.find((f) => f.ruleId === 'dns-exposure') };
}
const without = (key: string): JsonObject => Object.fromEntries(Object.entries(GOOD).filter(([k]) => k !== key)) as JsonObject;

test('a valid exception is the control: it accepts exactly its own finding', async () => {
  const { r, d, tls, dns } = await with_([GOOD]);
  assert.deepEqual([tls.classification, tls.exception?.state, dns!.classification, d.exceptions, r.warnings.filter((w) => w.startsWith('exception'))], ['accepted', 'active', 'deviation', { state: 'used', rejected: [] }, []]);
});

const INVALID: readonly (readonly [string, JsonObject, readonly string[]])[] = [
  ['approved by the person who asked', { ...GOOD, approvedBy: 'person:asks' }, ['self-approved']],
  ['without anybody who approved it', without('approvedBy'), ['no-approver']],
  ['approved by an agent', { ...GOOD, approvedBy: 'agent:decides' }, ['no-approver']],
  ['without an end', without('expiresAt'), ['no-end']],
  ['that ends before it starts', { ...GOOD, expiresAt: '2025-12-19T00:00:00.000Z' }, ['no-end']],
  ['for more than 90 days', { ...GOOD, expiresAt: '2026-03-20T00:00:00.001Z' }, ['too-long']],
  ['that ends on a day that does not exist', { ...GOOD, expiresAt: '2026-02-31T00:00:00.000Z' }, ['no-end']],
  ['that was approved on a day that does not exist', { ...GOOD, approvedAt: '2025-11-31T00:00:00.000Z' }, ['malformed']],
  ['that accepts no condition', { ...GOOD, conditions: [] }, ['malformed']],
  ['with a text of its own', { ...GOOD, note: CANARY }, ['malformed']],
  ['with two faults', { ...GOOD, approvedBy: 'person:asks', expiresAt: '2027-01-01T00:00:00.000Z' }, ['self-approved', 'too-long']],
];
for (const [name, entry, problems] of INVALID) {
  test(`an exception ${name} hides nothing, and the finding says why it does not count`, async () => {
    const { r, d, tls, dns } = await with_([entry]);
    assert.deepEqual([r.status, tls.classification, tls.severity, tls.exception], ['partial', 'deviation', 'critical', { id: 'tls-move', state: 'invalid', problems }]);
    assert.ok(tls.evidenceRefs.length && tls.observedAt && tls.remediation.proposal, 'the finding is whole');
    assert.equal(dns!.classification, 'deviation');
    assert.deepEqual([d.exceptions, d.summary.reduce((n, x) => n + x.accepted, 0)], [{ state: 'used', rejected: [{ position: 1, id: 'tls-move', problems }] }, 0]);
    assert.ok(r.warnings.includes('exception-rejected'));
    assert.ok(!JSON.stringify(r).includes(CANARY));
    // It does not take a good one with it, and a good one does not repair it.
    const both = await with_([entry, { ...GOOD, id: 'www-move', rule: 'dns-exposure', version: 3, targetRef: '@www', conditions: ['not-proxied'] }]);
    assert.deepEqual([both.tls.classification, both.dns!.classification], ['deviation', 'accepted']);
  });
}

test('an exception that ran out, or starts later, leaves the deviation and says so', async () => {
  for (const [more, state] of [[{ expiresAt: '2025-12-31T00:00:00.000Z' }, 'expired'], [{ approvedAt: '2026-01-02T00:00:00.000Z' }, 'not-yet-valid'], [{ conditions: ['mode-full'] }, 'does-not-cover']] as const) {
    const { tls, d } = await with_([{ ...GOOD, ...more, conditions: [...('conditions' in more ? more.conditions : ['mode-flexible'])] }]);
    assert.deepEqual([tls.classification, tls.exception?.state, d.exceptions.rejected], ['deviation', state, []]);
  }
});

test('a rejected exception on missing evidence leaves it missing: neither a deviation nor a pass', async () => {
  const { tls, d } = await with_([{ ...GOOD, approvedBy: 'person:asks' }], { '/provider/ssl': 'DENIED' });
  assert.deepEqual([tls.classification, tls.exception, d.summary.find((x) => x.ruleId === 'tls-mode')], ['missing-evidence', undefined, { ruleRef: tls.ruleRef, ruleId: 'tls-mode', ruleVersion: 1, passed: 0, deviations: 0, missing: 1, accepted: 0 }]);
});

test('an entry of any depth or kind is one bad entry, and never an error', async () => {
  let deep: Json = [];
  for (let i = 0; i < 20_000; i++) deep = [deep];
  const list = Object.assign([], GOOD) as unknown as JsonObject;
  for (const bad of [{ ...GOOD, note: deep }, { ...GOOD, conditions: deep }, { ...GOOD, run: () => CANARY } as unknown as JsonObject, list]) {
    const s = setup(worldOf(FLEXIBLE)), r = await s.ask('posture.assess', { snapshotRef: s.posture.capture(await s.readings()), baselineRef: s.store(s.baseline()), exceptionsRef: s.store({ ...s.exceptions([]), entries: [bad] }) });
    const d = dataOf<Answer>(r);
    assert.deepEqual([d.findings.find((f) => f.ruleId === 'tls-mode')!.classification, d.exceptions.rejected.map((x) => x.position)], ['deviation', [1]]);
    assert.ok(!JSON.stringify(r).includes(CANARY));
  }
});

test('a document that does not fit as a whole counts for nothing, and one of another project is refused', async () => {
  const s = setup(worldOf(FLEXIBLE)), snapshotRef = s.posture.capture(await s.readings()), baselineRef = s.store(s.baseline());
  const ask = (more: JsonObject) => s.ask('posture.assess', { snapshotRef, baselineRef, exceptionsRef: s.store(s.exceptions([GOOD], more)) });
  for (const more of [{ reviewedIn: 'https://example.com/1' }, { schema: 'x' }, { entries: 'x' }, { note: CANARY }]) {
    const r = await ask(more), d = dataOf<Answer>(r);
    assert.deepEqual([d.findings.find((f) => f.ruleId === 'tls-mode')!.classification, d.exceptions, r.warnings.includes('exceptions-not-usable')], ['deviation', { state: 'not-usable', rejected: [] }, true]);
    assert.ok(!JSON.stringify(r).includes(CANARY));
  }
  // Whose it is has to be plain. The refusal is the one that an unknown document gets.
  const nowhere = await s.ask('posture.assess', { snapshotRef, baselineRef, exceptionsRef: `ref_${'0'.repeat(40)}` });
  for (const more of [{ project: 'other' }, { environment: 'preview' }, { project: null }, { project: 'other', schema: 'x' }, { environment: 'preview', schema: 'x' }]) {
    const r = await ask(more);
    assert.deepEqual([r.status, r.error, r.data], [nowhere.status, nowhere.error, undefined]);
    assert.equal(r.status, 'denied');
  }
});

test('a verdict whose evidence is not in the posture is missing evidence, also when the rule says pass', () => {
  const at = '2026-01-01T00:00:00.000Z', s = setup();
  const posture = { ref: 'p', project: 'stage', projectRef: 'r', environment: 'production', observedAt: at, controls: [], workers: [], identity: null, dependencies: [], exposure: [{ target: 't', evidence: 'ref-1', observedAt: at, workersDev: 'off', previewUrls: 'off' }], buckets: [], addresses: [], unread: { workers: [], buckets: [] } } as unknown as Posture;
  const say = (outcome: 'pass' | 'deviation', evidence: string[], observedAt: string | null = at) => {
    const check: Check = { rule: 'worker-exposure', target: 't', subject: null, outcome, conditions: outcome === 'pass' ? [] : ['x'], reasons: [], severity: outcome === 'pass' ? null : 'high', coverage: 'complete', evidence, observedAt };
    const rules: readonly Rule[] = [{ ...RULES.find((r) => r.id === 'worker-exposure')!, judge: () => ({ checks: [check], extents: [], notes: [] }) }];
    const a = assess({ posture, baseline: parseBaseline(s.baseline()), clock: s.w.ports.clock, refOf: (x) => x, rules });
    return [a.summary[0]!.passed, ...a.findings.flatMap((f) => [f.classification, f.severity, ...f.reasons, f.evidenceRefs.length])];
  };
  assert.deepEqual([say('pass', ['ref-1']), say('deviation', ['ref-1'])], [[1], [0, 'deviation', 'high', 1]]);
  assert.deepEqual(say('pass', ['ref-1'], null), [0, 'missing-evidence', 'not-rated', 'evidence-not-in-posture', 0]);
  for (const evidence of [[], ['made-up'], ['ref-1', 'made-up']]) for (const outcome of ['pass', 'deviation'] as const) assert.deepEqual(say(outcome, evidence), [0, 'missing-evidence', 'not-rated', 'evidence-not-in-posture', 0]);
});

test('a target counts as wholly seen only with a reading of the posture', () => {
  const at = '2026-01-01T00:00:00.000Z', s = setup();
  const posture = { ref: 'p', project: 'stage', projectRef: 'r', environment: 'production', observedAt: at, controls: [], workers: [], identity: null, dependencies: [], exposure: [{ target: 't', evidence: 'ref-1', observedAt: at, workersDev: 'off', previewUrls: 'off' }], buckets: [], addresses: [], unread: { workers: [], buckets: [] } } as unknown as Posture;
  const whole = (evidence: string) => assess({ posture, baseline: parseBaseline(s.baseline()), clock: s.w.ports.clock, refOf: (x) => x, rules: [{ ...RULES.find((r) => r.id === 'worker-exposure')!, judge: () => ({ checks: [], extents: [{ rule: 'worker-exposure', target: 't', complete: true, evidence, observedAt: at }], notes: [] }) }] }).extents[0]!.complete;
  assert.deepEqual([whole('ref-1'), whole('made-up')], [true, false]);
});

test('evidence of another project cannot be captured', async () => {
  const s = setup(), all = await s.readings(), other = `ref_${'9'.repeat(40)}`, denied = (f: () => unknown) => assert.throws(f, (e) => e instanceof Refusal && ['DENIED', 'STALE'].includes(e.code));
  for (const kind of ['exposure', 'buckets'] as const) { const [r] = all[kind]!; denied(() => s.posture.capture({ [kind]: [{ ...r!, data: { ...r!.data as object, target: other } }] })); }
  const [w] = all.workers!;
  denied(() => s.posture.capture({ workers: [{ ...w!, data: { ...w!.data as object, resource: { ref: other, environment: 'production' } } } as typeof w & object] }));
  denied(() => s.posture.capture({ workers: [{ ...w!, data: { ...w!.data as object, resource: { ref: s.ref('api-worker'), environment: 'preview' } } } as typeof w & object] }));
  denied(() => s.posture.capture({ controls: [other] }));
  denied(() => s.posture.capture({ dependencies: [{ ...all.dependencies![0]!, target: other }] }));
});

test('the storage false pass of version 1 stays fixed', async () => {
  // Custom domains are approved. One is in a zone that is not ours, and the provider does not say whether it is on.
  const { d } = await with_([], { '/baseline/buckets/0/customDomains': true, '/provider/bucketDomains/-': { zone: '@elsewhere' } });
  const mine = d.findings.filter((f) => f.ruleId === 'storage-exposure');
  assert.deepEqual(mine.map((f) => [f.classification, f.subject, ...f.reasons]), [['missing-evidence', 'custom-domains', 'setting-not-readable']]);
});
