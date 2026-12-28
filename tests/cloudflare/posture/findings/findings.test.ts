import assert from 'node:assert/strict';
import test from 'node:test';
import type { Json, JsonObject } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { compileCatalog, operationId, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { AUDIENCES } from '../../../../src/cloudflare/posture/controls/operations.ts';
import { kindsWith } from '../../../../src/cloudflare/changes/planner/index.ts';
import { inspectIdentity } from '../../../../src/cloudflare/identity/profile/index.ts';
import { SyntheticTenant } from '../../../../src/cloudflare/identity/profile/synthetic.ts';
import { createInventory, INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { assess, type Check, compare, createPosture, type Finding, FINDINGS_FRAGMENT, Kept, parseBaseline, parseExceptions, type Posture, type Rule, ruleRefOf, RULES, type RuleId } from '../../../../src/cloudflare/posture/findings/index.ts';
import { Snapshots } from '../../../../src/cloudflare/posture/controls/index.ts';
import { ACCOUNT, counter, failure, hex, page, REF_KEY, REQUEST_ID, scopeOf, world, ZONE } from '../../inventory/graph/support/fakes.ts';
import { CANARY, type Case, CASES, dataOf, linesOf, REVIEW, SCOPE, setup, type World, worldOf } from './support.ts';

const MIN = 60_000;
interface Compared { readonly verdict: string; readonly why: readonly string[]; readonly passed: number; readonly changes: readonly { readonly targetRef: string; readonly subject?: string; readonly verdict: string; readonly reasons: readonly string[]; readonly before: string; readonly after: string }[] }
const ruleRef = (id: RuleId): string => ruleRefOf(RULES.find((r) => r.id === id)!);
const refuses = (fn: () => unknown, code: string, text: RegExp = /./): void => assert.throws(fn, (e) => e instanceof Refusal && e.code === code && text.test(e.message));
const denied = (r: Result, code = 'DENIED'): void => assert.deepEqual([r.status, r.error?.code, r.data], ['denied', code, undefined]);

/** Assesses, changes the project, waits, reads everything again and compares. */
async function recheck(before: Case['change'], after: Case['change'], rule: RuleId, more: { readonly wait?: number; readonly views?: readonly string[]; readonly ageAfter?: number } = {}) {
  const s = setup(worldOf(before));
  const first = dataOf(await s.assess());
  s.w.ports.clock.advance(more.wait ?? 5 * MIN);
  s.become(worldOf(after));
  const taken = s.posture.capture(await s.readings(more.views));
  s.w.ports.clock.advance(more.ageAfter ?? 0);
  const second = dataOf(await s.assess(taken));
  const result = await s.ask('posture.compare', { beforeRef: first.assessmentRef, afterRef: second.assessmentRef, ruleRef: ruleRef(rule) });
  const data = dataOf<Compared>(result);
  return { s, first, second, result, data, said: [data.verdict, data.why, data.changes.map((c) => [s.names.get(c.targetRef), ...(c.subject ? [c.subject] : []), c.verdict, ...c.reasons].join(' ')).sort()] };
}
const FLEX = { '/provider/ssl/value': 'flexible' }, FULL = { '/provider/ssl/value': 'full' }, NO_SSL = { '/provider/ssl': 'DENIED' };

test('a finding names the rule and its version, the resource, the evidence, the impact, a way forward and an end', async () => {
  const s = setup(worldOf(FLEX));
  const input = await s.readings();
  const r = await s.assess(s.posture.capture(input));
  const { findings, summary } = dataOf(r);
  assert.equal(findings.length, 1);
  const f = findings[0]!;
  const rule = RULES[0]!;
  assert.deepEqual({ ...f, ref: 'x' }, {
    ref: 'x', ruleId: 'tls-mode', ruleVersion: 1, ruleRef: 'ref_rule-tls-mode-v1', targetRef: s.ref('site'), classification: 'deviation', severity: 'critical', confidence: 'high', evidenceRefs: [input.controls![1]], source: 'controls.inspect/tls', observedAt: '2026-01-01T00:00:00.000Z', coverage: 'complete', conditions: ['mode-flexible'], reasons: [],
    impact: rule.impact, remediation: { step: rule.step, proposal: { tool: 'change.plan', action: 'configure', kind: 'zone.setting', targetRef: s.ref('site'), needs: ['desiredRef', 'snapshotRef', 'ownerRef'] } }, verification: rule.verify, limitations: rule.limits, expiry: '2026-01-01T01:00:00.000Z',
  });
  assert.deepEqual(summary.map((x) => [x.ruleId, x.passed, x.deviations, x.missing, x.accepted].join(' ')), [
    'tls-mode 0 1 0 0', 'tls-minimum 1 0 0 0', 'dns-exposure 4 0 0 0', 'waf-phase 3 0 0 0', 'access-coverage 3 0 0 0', 'api-inventory 3 0 0 0', 'grant-excess 4 0 0 0', 'binding-drift 3 0 0 0', 'dependency-advisory 2 0 0 0', 'worker-exposure 2 0 0 0', 'storage-exposure 2 0 0 0',
  ]);
  // Everything seen, and one advisory that nobody reviewed.
  assert.deepEqual([r.status, r.warnings], ['partial', ['unreviewed-advisory-ignored', 'worker-addresses-not-known']], 'nobody has read the routes');
});

test('every deviation has evidence and a resource of the project, and every proposal is one that change.plan knows', async () => {
  let deviations = 0;
  const plans = new Set<string>();
  for (const c of CASES) {
    const s = setup(worldOf(c.change));
    const input = await s.readings();
    const { findings } = dataOf(await s.assess(s.posture.capture(input)));
    for (const f of findings) {
      assert.ok(s.names.has(f.targetRef), c.id);
      // A deviation says when it was seen. Missing evidence may have no time, and then nothing was read.
      assert.ok(f.source && f.limitations.length && (f.observedAt !== undefined || (f.classification === 'missing-evidence' && !f.evidenceRefs.length)), c.id);
      const p = f.remediation.proposal;
      if (f.classification === 'missing-evidence') { assert.deepEqual([p, f.severity, f.confidence, f.conditions.length, f.reasons.length > 0], [undefined, 'not-rated', 'none', 0, true], c.id); continue; }
      deviations += 1;
      assert.ok(f.evidenceRefs.length && f.conditions.length && !f.reasons.length && f.severity !== 'not-rated' && f.confidence !== 'none', c.id);
      if (!p) continue;
      assert.ok((kindsWith(p.action) as string[]).includes(p.kind), `${p.action} ${p.kind}`);
      // Either the finding's own resource is what changes, or a person has to name it.
      assert.equal(p.targetRef === undefined, p.needs.includes('target'));
      assert.deepEqual(p.needs.filter((n) => n !== 'target'), ['desiredRef', 'snapshotRef', 'ownerRef']);
      plans.add(`${f.ruleId} ${f.conditions.join('+')} ${p.action} ${p.kind}`);
    }
  }
  assert.ok(deviations > 80);
  for (const p of ['dns-exposure record-absent create dns.record', 'dns-exposure not-proxied update dns.record', 'waf-phase everything-skipped update waf.rule', 'waf-phase no-active-rule create waf.rule']) assert.ok(plans.has(p), p);
  // Nothing to change exists there, so no plan is offered.
  assert.doesNotMatch([...plans].join('\n'), /phase-absent|application-absent|record-not-approved/);
});

test('an assessment and a comparison send nothing, and show nothing that a provider wrote', async () => {
  const s = setup(worldOf({ ...FLEX, '/provider/otherDns/x': { type: 'A', proxied: false } }));
  const taken = s.posture.capture(await s.readings());
  const calls = s.calls();
  s.w.decision = () => { throw new Error('nothing may be asked of the policy for a provider call'); };
  const r = await s.assess(taken);
  const again = await s.ask('posture.compare', { beforeRef: dataOf(r).assessmentRef, afterRef: dataOf(r).assessmentRef, ruleRef: ruleRef('tls-mode') });
  assert.equal(s.calls(), calls);
  assert.doesNotMatch(JSON.stringify([r, again]), new RegExp(`${CANARY}|${ZONE}|${ACCOUNT}`));
  assert.deepEqual(FINDINGS_FRAGMENT.operations.map((o) => [operationId(o), o.provider.kind, o.budget.calls, Object.values(o.risk).join('')]), [['posture.assess/default', 'local', 0, 'LLL'], ['posture.compare/default', 'local', 0, 'LLL']]);
});

test('a fix counts when a new reading shows it under the same rule and the same baseline', async () => {
  const { data, said, result } = await recheck(FLEX, {}, 'tls-mode');
  assert.deepEqual([said, data.passed, result.status, result.warnings], [['fixed', [], ['site fixed']], 0, 'ok', []]);
  assert.deepEqual([data.changes[0]!.before, data.changes[0]!.after], ['deviation', 'pass']);
});

for (const [name, before, after, rule, want, more] of [
  ['no reading after', FLEX, NO_SSL, 'tls-mode', ['unknown', ['no-evidence-after'], ['site unknown no-evidence-after']]],
  ['the view was not read at all', FLEX, {}, 'tls-mode', ['unknown', ['no-evidence-after'], ['site unknown no-evidence-after']], { views: ['dns'] }],
  ['no reading before', NO_SSL, {}, 'tls-mode', ['unknown', ['no-evidence-before'], ['site unknown no-evidence-before']]],
  ['a gap that nobody could see before', NO_SSL, FLEX, 'tls-mode', ['unknown', ['deviation-without-evidence-before'], ['site unknown deviation-without-evidence-before']]],
  ['nothing read since', FLEX, {}, 'tls-mode', ['unknown', ['no-new-observation'], ['site unknown no-new-observation']], { wait: 0 }],
  ['the reading after is too old', FLEX, {}, 'tls-mode', ['unknown', ['no-evidence-after'], ['site unknown no-evidence-after']], { ageAfter: 61 * MIN }],
  ['still there', FLEX, FLEX, 'tls-mode', ['unchanged', ['unresolved'], ['site unchanged unresolved']]],
  ['better, and still not approved', FLEX, FULL, 'tls-mode', ['unchanged', ['unresolved'], ['site unchanged unresolved']]],
  ['equally bad in a new way', { '/provider/dns/api/type': 'CNAME' }, { '/provider/dns/api': '(removed)' }, 'dns-exposure', ['unknown', ['different-gap'], ['api unknown different-gap']]],
  ['another gap that is rated the same', { '/provider/minTls/value': '1.0' }, { '/provider/minTls/value': '1.1' }, 'tls-minimum', ['unknown', ['different-gap'], ['site unknown different-gap']]],
  ['worse', FULL, FLEX, 'tls-mode', ['regressed', ['worsened'], ['site regressed worsened']]],
  ['introduced', {}, FLEX, 'tls-mode', ['regressed', ['introduced'], ['site regressed introduced']]],
  ['fine before and after', {}, {}, 'tls-mode', ['unchanged', [], []]],
  ['one fixed and one still open', { '/provider/dns/www/proxied': false, '/provider/dns/api/proxied': false }, { '/provider/dns/api/proxied': false }, 'dns-exposure', ['unchanged', ['unresolved'], ['api unchanged unresolved', 'www fixed']]],
  ['one fixed and one introduced', { '/provider/dns/www/proxied': false }, { '/provider/dns/api/proxied': false }, 'dns-exposure', ['regressed', ['introduced'], ['api regressed introduced', 'www fixed']]],
  ['one fixed and one that cannot be seen', { '/provider/dns/www/proxied': false }, { '/provider/dns/api/type': 'FOO' }, 'dns-exposure', ['unknown', ['no-evidence-after'], ['api unknown no-evidence-after', 'old unknown no-evidence-after', 'www fixed']]],
  ['a change of something else', FLEX, { ...FLEX, '/provider/dns/www/proxied': false, '/provider/otherApi/x': { method: 'GET' } }, 'tls-mode', ['unchanged', ['unresolved'], ['site unchanged unresolved']]],
  ['an undeclared binding is gone', { '/worker/bindings/-': { name: 'OLD', type: 'kv_namespace', state: 'undeclared', targetState: 'assigned' } }, {}, 'binding-drift', ['fixed', [], ['api-worker OLD fixed']]],
  ['it is not listed, in a list that is not complete', { '/worker/bindings/-': { name: 'OLD', type: 'kv_namespace', state: 'undeclared', targetState: 'assigned' } }, { '/worker/status': 'partial' }, 'binding-drift', ['unknown', ['no-evidence-after'], ['api-worker unknown no-evidence-after', 'api-worker OLD unknown no-evidence-after']]],
  ['it is not listed, in a list that is too old', { '/worker/bindings/-': { name: 'OLD', type: 'kv_namespace', state: 'undeclared', targetState: 'assigned' } }, { '/worker/bindings': [] }, 'binding-drift', ['unknown', ['no-evidence-after'], ['DB', 'ASSETS', 'STAGE', 'OLD'].map((x) => `api-worker ${x} unknown no-evidence-after`)], { ageAfter: 61 * MIN }],
  ['a new grant', {}, { '/grants/verified/-': ['read', 'Billing Read', 'main'] }, 'grant-excess', ['regressed', ['introduced'], ['main read Billing Read regressed introduced']]],
  ['a grant is gone', { '/grants/verified/-': ['read', 'Billing Read', 'main'] }, {}, 'grant-excess', ['fixed', [], ['main read Billing Read fixed']]],
  ['all grants are gone', { '/grants/verified/-': ['read', 'Billing Read', 'main'] }, { '/grants/verified': [] }, 'grant-excess', ['fixed', [], ['main read Billing Read fixed']]],
  ['the grants were not read', { '/grants/verified/-': ['read', 'Billing Read', 'main'] }, { '/grants': null }, 'grant-excess', ['unknown', ['no-evidence-after'], 6]],
  ['the package was updated', { '/dependencies/packages/0/version': '1.4.1' }, {}, 'dependency-advisory', ['fixed', [], ['api-worker SYN-2026-0001 fixed']]],
  ['the package has no known version now', { '/dependencies/packages/0/version': '1.4.1' }, { '/dependencies/packages/0/version': null }, 'dependency-advisory', ['unknown', ['no-evidence-after'], ['api-worker SYN-2026-0001 unknown no-evidence-after']]],
] as [string, Case['change'], Case['change'], RuleId, [string, string[], string[] | number], Parameters<typeof recheck>[3]?][]) {
  test(`compare: ${name}`, async () => {
    const { said, result, data } = await recheck(before, after, rule, more);
    if (data.verdict === 'unknown') assert.equal(result.warnings.includes('missing-evidence'), !want[1].includes('different-gap'));
    if (typeof want[2] === 'number') assert.deepEqual([said[0], said[1], data.changes.length], want); else assert.deepEqual(said, [want[0], want[1], [...want[2]].sort()]);
    assert.equal(result.status, want[0] === 'unknown' && !want[1].includes('different-gap') ? 'partial' : 'ok');
  });
}

test('an accepted gap is still open, so the end of an exception is no regression and its start is no fix', async () => {
  const accepted = CASES.find((c) => c.area === 'exceptions')!.change;
  for (const [before, after] of [[FULL, accepted], [accepted, FULL]] as const) assert.deepEqual((await recheck(before, after, 'tls-mode')).said.slice(0, 2), ['unchanged', ['unresolved']]);
});

test('another rule version, another baseline or one posture twice cannot show a fix', async () => {
  const s = setup(worldOf(FLEX));
  const taken = s.posture.capture(await s.readings());
  const first = dataOf(await s.assess(taken)).assessmentRef;
  s.w.ports.clock.advance(5 * MIN);
  const say = async (afterRef: string, rule = ruleRef('tls-mode')) => { const d = dataOf<Compared>(await s.ask('posture.compare', { beforeRef: first, afterRef, ruleRef: rule })); return [d.verdict, ...d.why, d.changes.length]; };
  assert.deepEqual(await say(dataOf(await s.assess(taken)).assessmentRef), ['unknown', 'no-new-observation', 0]);
  // "Fixed" by asking for less.
  s.become(worldOf({ ...FLEX, '/baseline/tls/0/modes': ['flexible'] }));
  const easier = dataOf(await s.assess(s.posture.capture(await s.readings()))).assessmentRef;
  assert.deepEqual(await say(easier), ['unknown', 'baseline-changed', 0]);
  s.become(worldOf());
  const fine = dataOf(await s.assess()).assessmentRef;
  assert.deepEqual(await say(fine, 'ref_rule-tls-mode-v2'), ['unknown', 'rule-version-not-in-both', 0]);
  assert.deepEqual(await say(fine), ['fixed', 1]);

  // The same rule after a change of what it decides.
  const newer: readonly Rule[] = RULES.map((r) => (r.id === 'tls-mode' ? { ...r, version: 2 } : r));
  const later = createPosture({ session: s.inventory.session, controls: s.controls.snapshots, baselines: (ref) => s.documents.get(ref) ?? null, rules: newer });
  const r = await later.call('posture.assess', { v: 1, requestId: REQUEST_ID, target: s.ref('project'), snapshotRef: later.capture(await s.readings()), baselineRef: s.store(s.baseline()) });
  assert.equal(dataOf(r).summary[0]!.ruleRef, 'ref_rule-tls-mode-v2');
});

test('a comparison says unknown once the second reading is older than the baseline allows', async () => {
  const { s, first, second, said } = await recheck(FLEX, {}, 'tls-mode');
  assert.deepEqual(said.slice(0, 2), ['fixed', []]);
  const again = async (rule: RuleId = 'tls-mode') => { const r = await s.ask('posture.compare', { beforeRef: first.assessmentRef, afterRef: second.assessmentRef, ruleRef: ruleRef(rule) }), d = dataOf<Compared>(r); return [d.verdict, d.why, d.passed, r.warnings, r.observedAt]; };
  s.w.ports.clock.advance(60 * MIN);
  assert.equal((await again())[0], 'fixed');
  // Somebody switches it off again, and nobody reads it.
  s.become(worldOf(FLEX));
  s.w.ports.clock.advance(1);
  assert.deepEqual(await again(), ['unknown', ['evidence-too-old'], 0, ['missing-evidence'], '2026-01-01T00:05:00.000Z']);
  // What passed both times is not known to pass now, either.
  assert.deepEqual((await again('tls-minimum')).slice(0, 3), ['unknown', ['evidence-too-old'], 0]);
  s.w.ports.clock.advance(22 * 60 * MIN);
  assert.equal((await again())[0], 'unknown');
  // Not even bad news is kept.
  const worse = await recheck({}, FLEX, 'tls-mode'); assert.equal(worse.data.verdict, 'regressed');
  worse.s.w.ports.clock.advance(60 * MIN + 1);
  assert.equal(dataOf<Compared>(await worse.s.ask('posture.compare', { beforeRef: worse.first.assessmentRef, afterRef: worse.second.assessmentRef, ruleRef: ruleRef('tls-mode') })).verdict, 'unknown');
});

test('nothing expected is nothing to compare', async () => {
  const none = { '/baseline/bindings': [], '/baseline/dnsZones': [], '/baseline/dns': [], '/baseline/advisories': [], '/baseline/grants': null, '/baseline/apiZones': [], '/baseline/api': [], '/baseline/workers': [], '/baseline/buckets': [] };
  assert.deepEqual((await recheck(none, none, 'binding-drift')).said, ['unknown', ['nothing-to-compare'], []]);
  const { summary } = (await recheck({ ...none, '/dependencies': null }, none, 'tls-mode')).first;
  assert.deepEqual(summary.filter((x) => x.passed + x.deviations + x.missing).map((x) => x.ruleId), ['tls-mode', 'tls-minimum', 'waf-phase', 'access-coverage']);
});

test('old evidence is missing evidence, in every rule', async () => {
  const s = setup(worldOf({ ...FLEX, '/worker/bindings/0/state': 'drifted' }));
  const taken = s.posture.capture(await s.readings());
  s.w.ports.clock.advance(60 * MIN);
  assert.deepEqual(linesOf(dataOf(await s.assess(taken)), s.names), ['deviation|critical|tls-mode|site', 'deviation|high|binding-drift|api-worker|DB']);
  s.w.ports.clock.advance(1);
  const r = await s.assess(taken);
  const { findings, summary } = dataOf(r);
  assert.ok(findings.length > 20 && findings.every((f) => f.classification === 'missing-evidence' && f.reasons.join() === 'evidence-too-old' && !f.remediation.proposal));
  assert.ok(summary.every((x) => x.passed + x.deviations + x.accepted === 0));
  assert.deepEqual([r.observedAt, r.warnings.includes('missing-evidence')], ['2026-01-01T00:00:00.000Z', true]);
});

test('an exception ends to the millisecond, says so, and shortens the finding it covers', async () => {
  const accepted = worldOf(CASES.find((c) => c.area === 'exceptions')!.change);
  const [entry] = accepted.exceptions;
  const s = setup({ ...accepted, exceptions: [{ ...entry!, expiresAt: '2026-01-01T00:10:00.000Z' }] });
  const taken = s.posture.capture(await s.readings());
  s.w.ports.clock.advance(10 * MIN - 1);
  const state = { id: 'accepted-1', state: 'active', expiresAt: '2026-01-01T00:10:00.000Z' };
  const pick = async () => { const f = dataOf(await s.assess(taken)).findings[0]!; return [f.classification, f.exception, f.expiry]; };
  assert.deepEqual(await pick(), ['accepted', state, '2026-01-01T00:10:00.000Z']);
  s.w.ports.clock.advance(1);
  assert.deepEqual(await pick(), ['deviation', { ...state, state: 'expired' }, '2026-01-01T01:00:00.000Z']);
});

test('the best of several exceptions counts, and an exception that does not count says why', async () => {
  const base = worldOf(CASES.find((c) => c.area === 'exceptions')!.change), [entry] = base.exceptions;
  const with_ = async (...more: JsonObject[]) => { const s = setup({ ...base, exceptions: more.map((m, i) => ({ ...entry!, id: `e-${i}`, ...m })) }); const f = dataOf(await s.assess()).findings[0]!; return [f.classification, f.exception?.id, f.exception?.state]; };
  const old = { expiresAt: '2025-12-31T00:00:00.000Z' }, other = { conditions: ['mode-off'] }, later = { approvedAt: '2026-01-05T00:00:00.000Z' };
  assert.deepEqual(await with_(old, other, {}), ['accepted', 'e-2', 'active']);
  assert.deepEqual(await with_(old, later, other), ['deviation', 'e-2', 'does-not-cover']);
  assert.deepEqual(await with_(old, later), ['deviation', 'e-1', 'not-yet-valid']);
  assert.deepEqual(await with_({}, { expiresAt: '2026-01-20T00:00:00.000Z' }), ['accepted', 'e-1', 'active']);
  assert.deepEqual(await with_({ subject: 'x' }), ['deviation', undefined, undefined]);
  // The severity stays visible. Accepting does not make it smaller.
  const s = setup(base);
  assert.equal(dataOf(await s.assess()).findings[0]!.severity, 'high');
});

test('a baseline and exceptions must be reviewed, closed, bounded and free of contradictions', () => {
  const s = setup();
  const b = s.baseline() as JsonObject & Record<string, Json[]>, entry = { id: 'e', rule: 'tls-mode', version: 1, targetRef: '@site', subject: null, conditions: ['mode-full'], reason: 'r', requestedBy: 'person:a', approvedBy: 'person:b', approvedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-04-01T00:00:00.000Z' };
  assert.deepEqual(parseBaseline(b), b);
  for (const [field, extra] of [['tls', {}], ['dns', {}], ['waf', {}], ['access', {}], ['api', {}], ['advisories', {}]] as const) refuses(() => parseBaseline({ ...b, [field]: [...b[field]!, { ...b[field]![0] as object, ...extra }] }), 'INVALID', /two things/);
  for (const more of [{ reviewedIn: 'https://example.com/pull/1' }, { note: CANARY }, { maxAgeMinutes: 0 }, { maxAgeMinutes: 1441 }]) refuses(() => parseBaseline({ ...b, ...more }), 'INVALID');
  try { parseBaseline({ ...b, project: `${CANARY} x` }); assert.fail(); } catch (e) { assert.doesNotMatch(String(e), new RegExp(CANARY)); }
  const advisory = b['advisories']![0] as JsonObject;
  for (const [introduced, fixed] of [['2.0.0', '1.4.2'], ['1.4.2', '1.4.2']]) refuses(() => parseBaseline({ ...b, advisories: [{ ...advisory, introduced: introduced!, fixed: fixed! }] }), 'INVALID', /fixed before it was introduced/);
  for (const fixed of [null, '1.10.0']) assert.ok(parseBaseline({ ...b, advisories: [{ ...advisory, introduced: '1.9.0', fixed }] }));
  const e = (more: JsonObject = {}) => s.exceptions([{ ...entry, ...more }]);
  assert.equal(parseExceptions(e()).entries.length, 1);
  const why = (more: JsonObject = {}) => { const { entries, rejected } = parseExceptions(e(more)); return [entries.length, ...rejected.flatMap((x) => x.problems)]; };
  assert.deepEqual(why({ expiresAt: '2026-04-01T00:00:00.001Z' }), [0, 'too-long']);
  assert.deepEqual([why({ expiresAt: entry.approvedAt }), why({ expiresAt: 'never' }), why({ expiresAt: null })], [[0, 'no-end'], [0, 'no-end'], [0, 'no-end']]);
  assert.deepEqual(why({ approvedBy: 'person:a' }), [0, 'self-approved']);
  assert.deepEqual([why({ approvedBy: 'agent:a' }), why({ approvedBy: null })], [[0, 'no-approver'], [0, 'no-approver']]);
  for (const more of [{ conditions: [] }, { reason: 'Any text' }, { note: CANARY }, { requestedBy: 'agent:a' }, { approvedAt: 'x' }] as JsonObject[]) assert.deepEqual(why(more), [0, 'malformed']);
  assert.deepEqual(why({ approvedBy: 'person:a', expiresAt: '2027-01-01T00:00:00.000Z', conditions: [] }), [0, 'malformed', 'self-approved', 'too-long']);
  // Nobody can say which of two with one id was approved, so neither counts. The others still do.
  const three = parseExceptions(s.exceptions([entry, entry, { ...entry, id: 'f' }]));
  assert.deepEqual([three.entries.map((x) => x.id), three.rejected.map((x) => [x.position, ...x.problems])], [['f'], [[1, 'id-used-twice'], [2, 'id-used-twice']]]);
  for (const bad of [null, 'x', 7, []]) assert.deepEqual(parseExceptions({ ...s.exceptions([]), entries: [bad as unknown as Json] }).rejected, [{ position: 1, problems: ['malformed', 'no-approver', 'no-end'] }]);
  // Around the entries nothing may be wrong.
  for (const more of [{ entries: null }, { entries: Array.from({ length: 201 }, () => entry) }, { reviewedIn: 'https://example.com/pull/1' }, { note: CANARY }] as JsonObject[]) refuses(() => parseExceptions({ ...s.exceptions([entry]), ...more }), 'INVALID');
});

test('what does not exist, is not valid or belongs to somebody else gives one refusal', async () => {
  const s = setup();
  const snapshotRef = s.posture.capture(await s.readings()), baselineRef = s.store(s.baseline());
  const ask = (more: JsonObject, target?: string) => s.ask('posture.assess', { snapshotRef, baselineRef, ...more }, target);
  const nowhere = `ref_${'0'.repeat(40)}`;
  denied(await ask({ baselineRef: nowhere }));
  denied(await ask({ exceptionsRef: nowhere }));
  denied(await ask({}, s.ref('site')));
  denied(await ask({ snapshotRef: nowhere }), 'STALE');
  let n = 0;
  for (const more of [{ project: 'other' }, { environment: 'preview' }, { maxAgeMinutes: 0 }]) {
    const ref = s.inventory.session.refOf(`document ${n++}`);
    denied(await ask({ baselineRef: s.store(s.baseline({ ref, ...more })) }));
  }
  // Stored under one name, and calling itself another.
  s.documents.set(nowhere, s.baseline());
  denied(await ask({ baselineRef: nowhere }));
  const ref = s.inventory.session.refOf('exceptions of another');
  denied(await ask({ exceptionsRef: s.store(s.exceptions([], { ref, project: 'other' })) }));
  const good = dataOf(await ask({})).assessmentRef;
  denied(await s.ask('posture.compare', { beforeRef: good, afterRef: nowhere, ruleRef: ruleRef('tls-mode') }), 'STALE');
  denied(await s.ask('posture.compare', { beforeRef: good, afterRef: good, ruleRef: ruleRef('tls-mode') }, s.ref('main')));
  await assert.rejects(ask({ rules: ['tls-mode'] }), (e) => e instanceof Refusal && e.code === 'INVALID');
  const { baselineRef: _b, ...without } = { baselineRef, snapshotRef };
  await assert.rejects(s.ask('posture.assess', without), (e) => e instanceof Refusal && e.code === 'INVALID');
});

test('a posture and an assessment end with the authority that they were made under, and after a day', async () => {
  const s = setup();
  const snapshotRef = s.posture.capture(await s.readings()), baselineRef = s.store(s.baseline());
  const assess = () => s.ask('posture.assess', { snapshotRef, baselineRef });
  const { assessmentRef } = dataOf(await assess());
  const compare = () => s.ask('posture.compare', { beforeRef: assessmentRef, afterRef: assessmentRef, ruleRef: ruleRef('tls-mode') });
  s.w.scope = { ...SCOPE, policyRevision: 'policy-2' };
  denied(await assess(), 'STALE');
  denied(await compare(), 'STALE');
  s.w.scope = null;
  denied(await assess());
  refuses(() => s.posture.capture({}), 'DENIED');
  s.w.scope = SCOPE;
  s.w.ports.clock.advance(24 * 60 * MIN - 1);
  assert.equal((await assess()).status, 'partial');
  s.w.ports.clock.advance(1);
  denied(await assess(), 'STALE');
  denied(await compare(), 'STALE');
});

test('only so many are kept, and the oldest goes first', () => {
  const s = setup();
  const kept = new Kept<{ ref: string }>(s.w.ports.clock, { max: 2 });
  for (const ref of ['a', 'b', 'c']) kept.put(SCOPE, { ref });
  refuses(() => kept.get(SCOPE, 'a'), 'STALE');
  assert.deepEqual([kept.get(SCOPE, 'b').ref, kept.get(SCOPE, 'c').ref], ['b', 'c']);
});

test('capture takes only finished readings of this project, one of each, and none from the future', async () => {
  const s = setup();
  const all = await s.readings();
  const { capture } = s.posture, worker = all.workers![0]!, identity = all.identity!, dependency = all.dependencies![0]!;
  refuses(() => capture({}), 'INVALID', /at least one/);
  refuses(() => capture({ controls: [all.controls![0]!, all.controls![0]!] }), 'INVALID', /one reading/);
  refuses(() => capture({ workers: [worker, worker] }), 'INVALID', /one reading/);
  refuses(() => capture({ dependencies: [dependency, dependency] }), 'INVALID', /one reading/);
  refuses(() => capture({ controls: [`ref_${'0'.repeat(40)}`] }), 'STALE');
  const with_ = (more: object): Result => ({ ...worker, ...more }) as Result;
  refuses(() => capture({ workers: [with_({ status: 'denied' })] }), 'INVALID');
  refuses(() => capture({ workers: [with_({ data: {} })] }), 'INVALID');
  refuses(() => capture({ workers: [with_({ data: { ...worker.data as object, resource: { ref: s.ref('api-worker'), environment: 'preview' } } })] }), 'DENIED');
  refuses(() => capture({ workers: [with_({ data: { ...worker.data as object, resource: { ref: s.ref('site'), environment: 'production' } } })] }), 'DENIED');
  for (const observedAt of ['2026-01-01T00:00:00.001Z', 'soon']) {
    refuses(() => capture({ workers: [with_({ observedAt })] }), 'INVALID', /no valid time/);
    refuses(() => capture({ identity: { ...identity, observedAt } }), 'INVALID', /no valid time/);
    refuses(() => capture({ dependencies: [{ ...dependency, observedAt }] }), 'INVALID', /no valid time/);
  }
  refuses(() => capture({ dependencies: [{ ...dependency, target: `ref_${'0'.repeat(40)}` }] }), 'DENIED');
  refuses(() => capture({ identity: { ...identity, report: { ...identity.report, view: 'profile' } } }), 'INVALID');
  refuses(() => capture({ identity: { ...identity, report: { ...identity.report, aliases: [{ alias: 'other', kind: 'project' }] } } }), 'INVALID');
  refuses(() => capture({ identity: { ...identity, report: { ...identity.report, verifiedGrants: [{ slot: 'read', permissionGroup: 'DNS Read', scopeAlias: 'elsewhere', expiresAt: '2026-01-11T00:00:00.000Z' }] } } }), 'DENIED');
  assert.match(capture(all), /^ref_/);
});

test('the oldest reading dates the posture', async () => {
  const s = setup();
  const early = await s.readings();
  s.w.ports.clock.advance(MIN);
  const r = await s.assess(s.posture.capture({ ...await s.readings(), dependencies: early.dependencies! }));
  assert.equal(r.observedAt, '2026-01-01T00:00:00.000Z');
});

test('a Worker that was read without its configuration shows nothing missing, and no drift', async () => {
  const s = setup(worldOf({ '/baseline/bindings': ['@api-worker'] }));
  const input = await s.readings();
  const worker = input.workers![0]!, data = worker.data as unknown as { bindings: { state: string }[] };
  const undeclared = { ...worker, data: { ...worker.data as object, cronState: 'undeclared', others: [{ type: 'secret_text', count: 2 }], bindings: data.bindings.map((b) => ({ ...b, state: 'undeclared' })) } } as unknown as Result;
  assert.deepEqual(linesOf(dataOf(await s.assess(s.posture.capture({ ...input, workers: [undeclared] }))), s.names), ['', '|DB', '|ASSETS', '|STAGE'].map((x) => `missing-evidence|not-rated|binding-drift|api-worker${x}`).sort());
  // One declared binding shows that there was a configuration.
  const mixed = { ...undeclared, data: { ...undeclared.data as object, cronState: 'unknown', bindings: data.bindings.map((b, i) => ({ ...b, state: i ? 'undeclared' : 'matched' })) } } as unknown as Result;
  assert.deepEqual(linesOf(dataOf(await s.assess(s.posture.capture({ ...input, workers: [mixed] }))), s.names), ['ASSETS', 'STAGE', 'type secret_text'].map((x) => `deviation|medium|binding-drift|api-worker|${x}`));
});

test('a binding whose place cannot be seen is unknown, and a deviation next to it stays', async () => {
  for (const [state, want] of [['matched', 'missing-evidence|not-rated'], ['drifted', 'deviation|high']]) {
    const s = setup(worldOf({ '/worker/bindings/0/state': state!, '/worker/bindings/0/targetState': 'unknown' }));
    assert.deepEqual(linesOf(dataOf(await s.assess()), s.names), [`${want}|binding-drift|api-worker|DB`]);
  }
});

test('a verified grant that has run out since then is not known any more', async () => {
  const s = setup();
  const input = await s.readings();
  const report = input.identity!.report;
  const short = { ...report, verifiedGrants: report.verifiedGrants.map((g, i) => (i ? g : { ...g, expiresAt: '2026-01-01T00:00:00.000Z' })) };
  assert.deepEqual(linesOf(dataOf(await s.assess(s.posture.capture({ ...input, identity: { ...input.identity!, report: short } }))), s.names), ['missing-evidence|not-rated|grant-excess|site|read DNS Read']);
});

test('an answer of another view, or a half one, cannot be captured as a public address', async () => {
  const s = setup(), given = await s.readings(), one = given.exposure![0]!, bucket = given.buckets![0]!;
  const without = (r: Result, key: string): Result => ({ ...r, data: Object.fromEntries(Object.entries(r.data as object).filter(([k]) => k !== key)) as Result['data'] });
  for (const key of ['workersDev', 'previewUrls', 'target']) assert.throws(() => s.posture.capture({ ...given, exposure: [without(one, key)] }), (e: unknown) => e instanceof Refusal && e.code === 'INVALID', key);
  for (const key of ['developmentUrl', 'domains', 'target']) assert.throws(() => s.posture.capture({ ...given, buckets: [without(bucket, key)] }), (e: unknown) => e instanceof Refusal && e.code === 'INVALID', key);
});

test('findings come with the worst first, and those that are equally bad by rule, resource and subject', async () => {
  const world = worldOf(); Object.assign(world.provider, { dns: 'DENIED', ssl: 'DENIED', apps: 'DENIED', rulesets: 'DENIED', api: 'DENIED' });
  const { findings } = dataOf(await setup(world).assess()), key = (f: Finding): string[] => [f.ruleRef, f.targetRef, f.subject ?? ''];
  const alike = findings.filter((f) => f.classification === 'missing-evidence').map(key);
  assert.ok(new Set(alike.map((k) => k[0])).size > 3 && new Set(alike.map((k) => k[1])).size > 3 && alike.length > 8);
  assert.deepEqual(alike, [...alike].sort((a, b) => { const i = a.findIndex((x, n) => x !== b[n]); return i < 0 ? 0 : a[i]! < b[i]! ? -1 : 1; }));
});

test('the real identity.inspect report (#75) can be captured and checked', async () => {
  const alpha = await new SyntheticTenant('alpha').healthy();
  const report = inspectIdentity(alpha.authority, alpha.session({ entitlements: ['sensitive-read'] }), { view: 'permissions' }, () => true);
  const scope = scopeOf({ project: alpha.profile.project, environment: 'development', zones: [{ alias: 'site', zoneId: ZONE, account: 'main', grants: [] }], allowedOps: FINDINGS_FRAGMENT.operations.map(operationId) });
  const w = world(scope);
  const { session } = createInventory({ ...w.ports, catalog: compileCatalog([INVENTORY_FRAGMENT, FINDINGS_FRAGMENT], { ungated: true }), readers: READERS, declaration: null, refKey: REF_KEY, random: counter() });
  const refTo = (kind: string): string => session.refOf([...session.graph(scope).nodes.values()].find((n) => n.kind === kind)!.key);
  const slots = [...report.verifiedGrants, ...report.unknownGrants];
  assert.ok(report.verifiedGrants.length > 3);
  const approve = report.verifiedGrants.slice(1).map((g) => ({ slot: g.slot, group: g.permissionGroup, scopeRef: refTo(g.scopeAlias === 'site' ? 'zone' : 'account') }));
  const baseline = { schema: 'sceno.cloudflare.posture-baseline/v1', ref: session.refOf('b'), revision: 'b-1', project: scope.project, environment: 'development', reviewedIn: REVIEW, maxAgeMinutes: 60, tls: [], dns: [], dnsZones: [], waf: [], access: [], api: [], apiZones: [], bindings: [], advisories: [], grants: approve };
  const p = createPosture({ session, controls: new Snapshots(w.ports.clock), baselines: () => baseline });
  const r = await p.call('posture.assess', { v: 1, requestId: REQUEST_ID, target: session.projectRef(), baselineRef: baseline.ref, snapshotRef: p.capture({ identity: { report, observedAt: new Date(w.ports.clock.now()).toISOString() } }) });
  const { findings } = dataOf(r);
  assert.deepEqual(findings.filter((f) => f.classification === 'deviation').map((f) => f.subject), [`${report.verifiedGrants[0]!.slot} ${report.verifiedGrants[0]!.permissionGroup}`]);
  assert.equal(findings.length - 1, new Set(report.unknownGrants.map((g) => `${g.slot} ${g.permissionGroup}`)).size, String(slots.length));
});

test('with more findings than fit, the worst are shown, the counts stay whole, and the answer says so', async () => {
  const many = Array.from({ length: 600 }, (_, i): Check => ({ rule: 'tls-mode', target: '', subject: `s-${i}`, outcome: 'deviation', conditions: ['x'], reasons: [], severity: i === 599 ? 'critical' : 'low', coverage: 'complete', evidence: [], observedAt: '2026-01-01T00:00:00.000Z' }));
  const s = setup();
  const rules: readonly Rule[] = [{ ...RULES[0]!, judge: (p: Posture) => ({ checks: many.map((c) => ({ ...c, target: p.projectRef, evidence: [p.controls[0]!.ref] })), extents: [], notes: [] }) }];
  const p = createPosture({ session: s.inventory.session, controls: s.controls.snapshots, baselines: (ref) => s.documents.get(ref) ?? null, rules });
  const ask = async () => p.call('posture.assess', { v: 1, requestId: REQUEST_ID, target: s.ref('project'), snapshotRef: p.capture(await s.readings()), baselineRef: s.store(s.baseline()) });
  const r = await ask();
  assert.deepEqual([dataOf(r).findings.length, dataOf(r).findings[0]!.severity, dataOf(r).summary[0]!.deviations, r.warnings], [500, 'critical', 600, ['truncated', 'worker-addresses-not-known']]);
});

test('the same gap keeps its ref, and two gaps have two', async () => {
  const s = setup(worldOf({ ...FLEX, '/provider/dns/www/proxied': false }));
  const first = dataOf(await s.assess()).findings.map((f) => f.ref);
  s.w.ports.clock.advance(MIN);
  s.become(worldOf({ ...FULL, '/provider/dns/www/proxied': false } as Case['change']) as World);
  assert.deepEqual(dataOf(await s.assess()).findings.map((f) => f.ref).sort(), [...first].sort());
  assert.equal(new Set(first).size, 2);
});

/** What a changed project gives, with the conditions or reasons, and the confidence. */
const details = async (change: Case['change'], views?: readonly string[]): Promise<string[]> => {
  const s = setup(worldOf(change));
  return dataOf(await s.assess(s.posture.capture(await s.readings(views)))).findings.map((f) => [f.ruleId, s.names.get(f.targetRef), ...(f.subject ? [f.subject] : []), ...f.conditions.filter((c) => !/^(policies|to)-[0-9a-f]{12}$/.test(c)), ...f.reasons, f.confidence].join(' '));
};
const MANAGED = 'http_request_firewall_managed', CUSTOM = 'http_request_firewall_custom';
const some = 'http.request.uri.path eq "/x"';
const custom = (...rules: JsonObject[]) => ({ '/provider/rulesets/custom-rules/rules': rules.map((r, i) => ({ id: `r${i}`, expression: some, enabled: true, ...r })) });

const skip = (action_parameters: JsonObject): JsonObject => ({ action: 'skip', action_parameters }), SKIP = skip({ ruleset: 'current' });
const managed = (...rules: JsonObject[]) => ({ '/provider/rulesets/managed-rules/rules': rules.map((r, i) => ({ id: `m${i}`, expression: 'true', enabled: true, ...r })) });
const run = (overrides: Json): JsonObject => ({ action: 'execute', action_parameters: { id: '@provider-managed', overrides } });
const ALL = [{ everyone: {} }], NEW = [{ kind_of_tomorrow: {} }], IP = [{ ip: { ip: '192.0.2.0/24' } }];
const everyone = (decision: string, precedence: number | null, more: JsonObject = {}): JsonObject => ({ decision, precedence, include: ALL, ...more });
const admin = (...policies: JsonObject[]) => ({ '/provider/policies/admin': policies.map((p, i) => ({ id: `p${i}`, ...p })) });

for (const [name, change, want] of [
  ['a skip that may be off', { '/provider/rulesets/managed-rules/rules': [{ id: 's', action: 'skip', action_parameters: { ruleset: 'current' }, expression: 'true' }, { id: 'b', action: 'block', expression: 'true', enabled: true }] }, [`waf-phase site ${MANAGED} rule-not-readable none`]],
  ['an unreadable rule before a skip for everything', custom({ action: 'block', enabled: null }, { action: 'skip', action_parameters: { ruleset: 'current' }, expression: 'true' }), [`waf-phase site ${CUSTOM} rule-not-readable none`]],
  ['a rule that only scores', custom({ action: 'score' }), [`waf-phase site ${CUSTOM} no-active-rule medium`]],
  ['an earlier skip that is off', custom({ action: 'skip', action_parameters: { ruleset: 'current' }, expression: 'true', enabled: false }, { action: 'block' }), []],
  ['a block that may be off', custom({ action: 'block', enabled: null }), [`waf-phase site ${CUSTOM} rule-not-readable none`]],
  ['only logging', custom({ action: 'log' }), [`waf-phase site ${CUSTOM} no-active-rule only-logging medium`]],
  ['everyone is denied, except some, and then everyone is allowed', { '/provider/policies/admin': [{ id: 'a', decision: 'deny', precedence: 1, include: [{ everyone: {} }], exclude: [{ ip: { ip: '192.0.2.0/24' } }] }, { id: 'b', decision: 'allow', precedence: 2, include: [{ everyone: {} }] }] }, ['access-coverage admin open-to-everyone high']],
  ['an open policy next to one that cannot be read', { '/provider/policies/admin': [{ id: 'a', decision: 'perhaps', precedence: 1, include: [{ everyone: {} }] }, { id: 'b', decision: 'allow', precedence: 2, include: [{ everyone: {} }] }] }, ['access-coverage admin open-to-everyone policy-not-readable medium']],
  ['an approved group with too wide a scope', { '/grants/verified/-': ['read', 'DNS Read', 'main'] }, ['grant-excess main read DNS Read scope-too-broad high']],
  ['the same, with the approved one after it', { '/grants/verified': [['read', 'DNS Read', 'main'], ['read', 'DNS Read', 'site']] }, ['grant-excess main read DNS Read scope-too-broad high']],
  ['a group that was never approved', { '/grants/verified/-': ['read', 'DNS Write', 'main'] }, ['grant-excess main read DNS Write grant-not-approved reader-can-write high']],
  ['an approved grant next to one of the same group that nobody verified', { '/grants/unknown/-': ['read', 'DNS Read', 'main'] }, ['grant-excess main read DNS Read grant-not-verified none']],
  ['drift in a list that is not complete', { '/worker/status': 'partial', '/worker/bindings/0/state': 'drifted' }, ['binding-drift api-worker DB binding-drifted medium', 'binding-drift api-worker bindings-incomplete none']],
  ['an affected package in a list that is not complete', { '/dependencies/complete': false, '/dependencies/packages/0/version': '1.4.1' }, ['dependency-advisory api-worker SYN-2026-0001 affected-version severity-high medium', 'dependency-advisory api-worker SYN-2026-0002 packages-incomplete none']],
  // Access: Bypass and Service Auth are decided before allow and deny.
  ['Service Auth for everyone after a deny for everyone', admin(everyone('deny', 1), everyone('non_identity', 2)), ['access-coverage admin open-without-login high']],
  ['a deny for everyone, and an allow whose place is not known', admin(everyone('deny', 1), everyone('allow', null)), ['access-coverage admin order-ambiguous none']],
  ['an allow for everyone, and a deny whose place is not known', admin(everyone('allow', 1), everyone('deny', null)), ['access-coverage admin order-ambiguous none']],
  ['an allow that is surely before two denies with one precedence', admin(everyone('allow', 1), everyone('deny', 2), everyone('deny', 2)), ['access-coverage admin open-to-everyone high']],
  ['an allow after two denies with one precedence', admin(everyone('deny', 1), everyone('deny', 1), everyone('allow', 2)), []],
  ['a deny that is surely first, next to one whose place is not known', admin(everyone('deny', 1), everyone('allow', 2), everyone('deny', null)), []],
  ['everyone, who must also be everyone', admin(everyone('allow', 1, { require: ALL })), ['access-coverage admin open-to-everyone high']],
  ['a bypass for everyone, who must also be everyone', admin(everyone('bypass', 1, { require: ALL })), ['access-coverage admin bypass-for-everyone high']],
  ['a deny for everyone, who must also be everyone, and then an allow', admin(everyone('deny', 1, { require: ALL }), everyone('allow', 2)), []],
  ['an allow for a kind that is not known', admin(everyone('allow', 1, { include: NEW })), ['access-coverage admin audience-not-known none']],
  ['everyone, who must meet something that is not known', admin(everyone('allow', 1, { require: NEW })), ['access-coverage admin audience-not-known none']],
  ['a kind that is not known, with a condition that is', admin(everyone('allow', 1, { include: NEW, require: IP })), []],
  ['a bypass for a kind that is not known', admin(everyone('bypass', 1, { include: NEW })), ['access-coverage admin audience-not-known bypass-for-other medium']],
  ['a bypass for everyone from one place', admin(everyone('bypass', 1, { require: IP })), ['access-coverage admin bypass-for-ip high']],
  ['a bypass for two kinds', admin(everyone('bypass', 1, { include: [...IP, { geo: { country_code: 'XX' } }] })), ['access-coverage admin bypass-for-geo bypass-for-ip high']],
  ['a bypass for every kind there is', admin(everyone('bypass', 1, { include: AUDIENCES.filter((k) => k !== 'everyone').map((k) => ({ [k]: {} })) })), [['access-coverage admin', 'audience-not-known', ...AUDIENCES.filter((k) => k !== 'everyone').map((k) => `bypass-for-${k.toLowerCase().replaceAll('_', '-')}`).sort(), 'medium'].join(' ')]],
  ['policies that leave everyone out', admin(everyone('allow', 1, { exclude: ALL }), everyone('bypass', 2, { exclude: ALL })), []],
  ['a deny for a kind that is not known', admin(everyone('deny', 1, { include: NEW }), everyone('allow', 2, { require: IP })), []],
  ['Service Auth for a place', admin(everyone('non_identity', 1, { include: IP })), ['access-coverage admin no-login-for-ip high']],
  ['Service Auth for everyone from a place', admin(everyone('non_identity', 1, { require: IP })), ['access-coverage admin no-login-for-ip high']],
  ['Service Auth for a place, with a token', admin(everyone('non_identity', 1, { include: IP, require: [{ any_valid_service_token: {} }] })), []],
  ['Service Auth for a token or a place', admin(everyone('non_identity', 1, { include: [{ certificate: {} }, ...IP] })), ['access-coverage admin no-login-for-ip high']],
  ['a bookmark', { '/provider/apps/admin/type': 'bookmark' }, ['access-coverage admin only-a-bookmark high']],
  ['a public application that nobody could see', { '/provider/apps': 'DENIED' }, ['access-coverage admin policies-incomplete provider-denied none', 'access-coverage docs provider-denied none', 'access-coverage ops policies-incomplete provider-denied none']],
  // WAF: what looks like protection and is not.
  ['a skip for some requests, where some protection is enough', custom(SKIP, { action: 'block' }), []],
  ['a skip for some requests, where all should be protected', managed({ ...SKIP, expression: some }, { action: 'block' }), [`waf-phase site ${MANAGED} skipped-for-some-requests none`]],
  ['a skip that is written to look narrow', managed({ ...SKIP, expression: 'true or http.host eq "x"' }, { action: 'block' }), [`waf-phase site ${MANAGED} skipped-for-some-requests none`]],
  ['a parent that cannot be seen, before a block', managed({ action: 'execute', action_parameters: { id: '@stranger' } }, { action: 'block' }), [`waf-phase site ${MANAGED} parent-policy-not-visible none`]],
  ['a parent that cannot be seen, for some requests, where some protection is enough', custom({ action: 'execute', action_parameters: { id: '@stranger' } }, { action: 'block' }), [`waf-phase site ${MANAGED} earlier-phase-may-skip none`]],
  ['a parent that is switched off', managed(run({ enabled: false })), [`waf-phase site ${MANAGED} no-active-rule parent-switched-off medium`]],
  ['a parent that only logs', managed(run({ action: 'log' })), [`waf-phase site ${MANAGED} no-active-rule only-logging medium`]],
  ['a parent that was changed in parts', managed(run({ rules: [{ id: 'x', enabled: false }] })), [`waf-phase site ${MANAGED} parent-changed-by-overrides none`]],
  ['a parent with overrides that cannot be read', managed(run(7)), [`waf-phase site ${MANAGED} rule-not-readable none`]],
  ['a parent that is off, and then a block', managed(run({ enabled: false }), { action: 'block' }), []],
  ['a parent that was changed, and then a block', managed(run({ rules: [{ id: 'x', enabled: false }] }), { action: 'block' }), []],
  ['only a block that matches nothing', custom({ action: 'block', expression: '(false)' }), [`waf-phase site ${CUSTOM} no-active-rule medium`]],
  ['a skip in brackets before the only block', custom({ ...SKIP, expression: '(true)' }, { action: 'block' }), [`waf-phase site ${CUSTOM} everything-skipped medium`]],
  ['a skip that matches nothing', custom({ ...SKIP, expression: 'false' }, { action: 'block' }), []],
  ['a parent of the project whose rules were not read', managed({ action: 'execute', action_parameters: { id: '@custom-rules' } }), [`waf-phase site ${MANAGED} parent-rules-not-read none`]],
  ['a skip of the next phase only', custom({ ...skip({ phases: ['http_ratelimit'] }), expression: 'true' }, { action: 'block' }), ['waf-phase site http_ratelimit skipped-by-earlier-phase medium']],
  ['a skip of something else only', custom({ ...skip({ products: ['waf'] }), expression: 'true' }, { action: 'block' }), []],
  ['a skip of rules by name', custom({ ...skip({ rulesets: ['x'] }), expression: 'true' }, { action: 'block' }), [`waf-phase site ${CUSTOM} rules-may-be-skipped none`, `waf-phase site ${MANAGED} earlier-phase-may-skip none`, 'waf-phase site http_ratelimit earlier-phase-may-skip none']],
  ['a skip that does not say what', custom({ action: 'skip', expression: 'true' }, { action: 'block' }), [`waf-phase site ${CUSTOM} rule-not-readable none`, `waf-phase site ${MANAGED} earlier-phase-may-skip none`, 'waf-phase site http_ratelimit earlier-phase-may-skip none']],
  ['a skip of a later phase that is itself skipped', custom({ ...SKIP, expression: 'true' }, { ...skip({ phases: [MANAGED] }), expression: 'true' }), [`waf-phase site ${CUSTOM} everything-skipped medium`]],
  ['a skip of a later phase after a rule that cannot be read', custom({ action: 'new' , expression: 'true' }, { ...skip({ phases: [MANAGED] }), expression: 'true' }, { action: 'block' }), [`waf-phase site ${CUSTOM} rule-not-readable none`, `waf-phase site ${MANAGED} earlier-phase-may-skip none`, 'waf-phase site http_ratelimit earlier-phase-may-skip none']],
  ['a skip of a later phase that may be off', custom({ ...skip({ phases: [MANAGED] }), expression: 'true', enabled: null }, { action: 'block' }), [`waf-phase site ${MANAGED} earlier-phase-may-skip none`]],
  ['a skip of a later phase after one that may skip it', custom({ ...SKIP, expression: 'true', enabled: null }, { ...skip({ phases: [MANAGED] }), expression: 'true' }, { action: 'block' }), [`waf-phase site ${CUSTOM} rule-not-readable none`, `waf-phase site ${MANAGED} earlier-phase-may-skip none`]],
  ['a skip in a phase that may be skipped itself', { ...custom({ ...skip({ phases: ['http_ratelimit'] }), expression: 'true', enabled: null }, { action: 'block' }), '/provider/rulesets/rate-limit/rules': [{ id: 'a', ...skip({ phases: [MANAGED] }), expression: 'true', enabled: true }, { id: 'b', action: 'block', expression: some, enabled: true }] },
    ['waf-phase site http_ratelimit earlier-phase-may-skip none', `waf-phase site ${MANAGED} earlier-phase-may-skip none`]],
  ['an earlier parent that may skip', custom({ action: 'execute', expression: 'true', action_parameters: { id: '@managed-rules' } }, { action: 'block' }), [`waf-phase site ${CUSTOM} parent-rules-not-read none`, `waf-phase site ${MANAGED} earlier-phase-may-skip none`, 'waf-phase site http_ratelimit earlier-phase-may-skip none']],
  ['a skip of its own phase by name', managed({ ...skip({ phases: [MANAGED] }), expression: 'true' }, { action: 'block' }), [`waf-phase site ${MANAGED} everything-skipped medium`]],
  ['a skip of a later phase that matches something unknown', custom({ ...skip({ phases: [MANAGED] }), expression: '' }, { action: 'block' }), [`waf-phase site ${MANAGED} earlier-phase-may-skip none`]],
  ['a skip of a later phase for some requests', custom(skip({ phases: [MANAGED] }), { action: 'block' }), [`waf-phase site ${MANAGED} earlier-phase-may-skip none`]],
  ['a skip of a later phase that is off', custom({ ...skip({ phases: [MANAGED] }), expression: 'true', enabled: false }, { action: 'block' }), []],
  ['a skip after a phase that was not read', { '/provider/rulesets/custom-rules/rules': 'DENIED', '/provider/rulesets/rate-limit/rules': [{ id: 'a', action: 'block', expression: some, enabled: true }, { id: 'b', ...skip({ phases: [MANAGED] }), expression: 'true', enabled: true }] },
    [`waf-phase site ${CUSTOM} provider-denied rules-not-read none`, `waf-phase site ${MANAGED} earlier-phase-may-skip earlier-phase-not-visible none`, 'waf-phase site http_ratelimit earlier-phase-not-visible none']],
  ['an allow and a deny with one precedence', admin(everyone('deny', 1), everyone('allow', 1)), ['access-coverage admin order-ambiguous none']],
  ['Service Auth for everyone, and a deny whose place is not known', admin(everyone('non_identity', 1), everyone('deny', null)), ['access-coverage admin open-without-login high']],
  ['a binding that leads where it should', { '/worker/bindings/0/target': 'ref_one-assigned-resource' }, []],
  // Values that an exception has to name.
  ['a record of another type', { '/provider/dns/mail/type': 'CNAME' }, ['dns-exposure mail not-proxied record-type-cname high']],
  ['a mail record that became an address with a proxy', { '/provider/dns/mail': { type: 'A', proxied: true } }, ['dns-exposure mail record-type-a high']],
  ['an address that may go without a proxy', { '/baseline/dns/1/proxied': false, '/provider/dns/api/proxied': false }, []],
  ['a record that nobody approved', { '/provider/dns/old': { type: 'TXT', proxied: false } }, ['dns-exposure old record-not-approved record-type-txt high']],
  ['an operation that nobody approved', { '/provider/api/legacy': { method: 'DELETE' } }, ['api-inventory legacy operation-not-approved verb-delete high']],
  ['an operation with another method', { '/provider/api/create-project/method': 'PUT' }, ['api-inventory create-project verb-put high']],
  ['secrets that nobody declared', { '/worker/others': [{ type: 'secret_text', count: 3 }] }, ['binding-drift api-worker type secret_text binding-undeclared count-3 high']],
  ['a grant on a zone and on its account', { '/grants/verified/-': ['read', 'DNS Write', 'main'], '/grants/unknown/-': ['read', 'DNS Write', 'site'] }, ['grant-excess main read DNS Write grant-not-approved reader-can-write high', 'grant-excess site read DNS Write grant-not-verified none']],
] as [string, Case['change'], string[]][]) {
  test(`assess: ${name}`, async () => assert.deepEqual((await details(change)).sort(), [...want].sort()));
}

test('a view that was not read leaves every expectation in it open', async () => {
  const left = async (change: Case['change'], ...views: string[]) => (await details(change, views)).map((l) => l.replace(' not-captured none', '')).sort();
  assert.deepEqual(await left({}, 'tls', 'waf', 'access'), ['api-inventory create-project', 'api-inventory list-projects', 'api-inventory site', 'dns-exposure api', 'dns-exposure mail', 'dns-exposure site', 'dns-exposure www']);
  assert.deepEqual(await left({}, 'dns', 'apiShield'), [
    'access-coverage admin', 'access-coverage docs', 'access-coverage ops', 'tls-minimum site', 'tls-mode site', `waf-phase site ${CUSTOM}`, 'waf-phase site http_ratelimit', `waf-phase site ${MANAGED}`,
  ].sort());
});

test('an exception is never put on missing evidence', async () => {
  const s = setup(worldOf({ ...CASES.find((c) => c.area === 'exceptions')!.change, ...NO_SSL }));
  const [f] = dataOf(await s.assess()).findings;
  assert.deepEqual([f!.classification, f!.exception], ['missing-evidence', undefined]);
});

test('a configuration without this binding still shows that it is undeclared', async () => {
  assert.deepEqual(await details({ '/worker/bindings': [{ name: 'OLD', type: 'd1', state: 'undeclared', targetState: 'assigned' }] }), ['binding-drift api-worker OLD binding-undeclared high']);
});

test('a grant that nobody approved and that has run out is no deviation any more', async () => {
  const s = setup(worldOf({ '/grants/verified/-': ['read', 'Billing Read', 'main'] }));
  const input = await s.readings(), report = input.identity!.report;
  const ended = { ...report, verifiedGrants: report.verifiedGrants.map((g) => (g.permissionGroup === 'Billing Read' ? { ...g, expiresAt: '2026-01-01T00:00:00.000Z' } : g)) };
  assert.deepEqual(linesOf(dataOf(await s.assess(s.posture.capture({ ...input, identity: { ...input.identity!, report: ended } }))), s.names), ['missing-evidence|not-rated|grant-excess|main|read Billing Read']);
});

test('answers carry the time of the oldest reading, and not of the assessment', async () => {
  const s = setup(worldOf(FLEX));
  const first = dataOf(await s.assess()).assessmentRef;
  s.w.ports.clock.advance(MIN);
  const early = await s.readings();
  s.w.ports.clock.advance(MIN);
  const late = await s.readings();
  const taken = s.posture.capture({ ...late, workers: early.workers! });
  s.w.ports.clock.advance(MIN);
  const second = await s.assess(taken);
  const compared = await s.ask('posture.compare', { beforeRef: first, afterRef: dataOf(second).assessmentRef, ruleRef: ruleRef('tls-mode') });
  assert.deepEqual([second.observedAt, compared.observedAt], ['2026-01-01T00:01:00.000Z', '2026-01-01T00:01:00.000Z']);
});

test('the addresses of a Worker count one by one, for this Worker, and only while the reading is new', () => {
  const s = setup(), at = '2026-01-01T00:00:00.000Z', [mine, other, route] = [s.ref('api-worker'), s.ref('assets'), s.ref('site')], revision = 'ref-1';
  const run = (facts: object, addresses?: { ref: string; revision: string }[], target = mine) => {
    const posture = { ref: 'p', project: 'stage', projectRef: 'r', environment: 'production', observedAt: at, controls: [], workers: [], identity: null, dependencies: [], exposure: [], buckets: [], unread: { workers: [], buckets: [] }, addresses: [{ target: mine, readAt: at, outside: false, found: [{ ref: route, revision }], ...facts }] } as Posture;
    return assess({ posture, baseline: parseBaseline(s.baseline({ workers: [{ target, workersDev: false, previewUrls: false, ...(addresses ? { addresses } : {}) }] })), clock: s.w.ports.clock, refOf: (x) => x }).notes.filter((n) => n.startsWith('worker-'));
  };
  const good = [{ ref: route, revision }], missing = ['worker-address-not-in-baseline'];
  assert.deepEqual(run({}, good), []);
  assert.deepEqual([run({}), run({}, []), run({}, [{ ref: other, revision }])], [missing, missing, missing]);
  assert.deepEqual(run({}, [{ ref: route, revision: 'ref-2' }]), missing, 'the same route with another address');
  assert.deepEqual(run({ found: [{ ref: route, revision: null }] }, good), missing);
  assert.deepEqual(run({}, good, other), missing, 'approved for another Worker');
  assert.deepEqual([run({ found: [] }), run({ readAt: null, found: [] }), run({ outside: true }, good)], [[], ['worker-addresses-not-known'], ['worker-domain-outside-scope']]);
  s.w.ports.clock.advance(25 * 60 * MIN);
  assert.deepEqual(run({}, good), ['worker-addresses-not-known'], 'an old list says how it was');
});

test('the functions behind the tools refuse to mix projects and rule versions on their own', () => {
  const s = setup();
  const posture: Posture = { ref: 'p', project: 'stage', projectRef: 'r', environment: 'production', observedAt: '2026-01-01T00:00:00.000Z', controls: [], workers: [], identity: null, dependencies: [], exposure: [], buckets: [], addresses: [], unread: { workers: [], buckets: [] } };
  const run = (more: Partial<Posture> = {}, rules: readonly Rule[] = RULES, change: JsonObject = {}) =>
    assess({ posture: { ...posture, ...more }, baseline: parseBaseline(s.baseline(change)), clock: s.w.ports.clock, refOf: (x) => x, rules });
  refuses(() => run({ project: 'other' }), 'DENIED');
  refuses(() => run({ environment: 'preview' }), 'DENIED');
  const a = run();
  refuses(() => compare(a, run({ project: 'other' }, RULES, { project: 'other' }), ruleRef('tls-mode'), s.w.ports.clock.now()), 'DENIED');
  refuses(() => compare(a, run({ environment: 'preview' }, RULES, { environment: 'preview' }), ruleRef('tls-mode'), s.w.ports.clock.now()), 'DENIED');
  const v2 = run({ ref: 'q' }, RULES.map((r) => ({ ...r, version: 2 })));
  for (const [x, y, ref] of [[a, v2, 'ref_rule-tls-mode-v1'], [a, v2, 'ref_rule-tls-mode-v2'], [v2, a, 'ref_rule-tls-mode-v1']] as const) assert.deepEqual(compare(x, y, ref, s.w.ports.clock.now()).reasons, ['rule-version-not-in-both']);
});

test('a setting that was not seen is unknown, also when nobody says why', () => {
  const s = setup(), site = s.ref('site');
  const control = (type: string) => ({ type, ref: 'c', target: site, state: 'unknown' as const, reasons: [] });
  const tls = { ref: 'x', view: 'tls' as const, target: site, project: 'stage', environment: 'production' as const, policyRevision: 'p', observedAt: '2026-01-01T00:00:00.000Z', contentDigest: 'd', parts: [], controls: [control('tls-mode'), control('tls-minimum')] };
  const { checks } = assess({ posture: { ref: 'p', project: 'stage', projectRef: 'r', environment: 'production', observedAt: tls.observedAt, controls: [tls], workers: [], identity: null, dependencies: [], exposure: [], buckets: [], addresses: [], unread: { workers: [], buckets: [] } }, baseline: parseBaseline(s.baseline()), clock: s.w.ports.clock, refOf: (x) => x });
  assert.deepEqual(checks.filter((c) => c.rule.startsWith('tls')).map((c) => [c.rule, c.outcome, ...c.reasons]), [['tls-mode', 'unknown', 'not-seen'], ['tls-minimum', 'unknown', 'not-seen']]);
});

test('a phase that passes says that a part of the firewall was not read', () => {
  const s = setup(), site = s.ref('site'), of = { ref: 'c', target: site, state: 'observed' as const, reasons: [], phase: 'http_ratelimit' };
  const part = (coverage: 'complete' | 'not-read') => ({ source: 'x', coverage, reasons: [], observedAt: '2026-01-01T00:00:00.000Z' });
  const waf = (coverage: 'complete' | 'not-read') => ({ ref: 'x', view: 'waf' as const, target: site, project: 'stage', environment: 'production' as const, policyRevision: 'p', observedAt: '2026-01-01T00:00:00.000Z', contentDigest: 'd', parts: [part(coverage)], controls: [{ ...of, type: 'waf-phase' }, { ...of, type: 'waf-rule', action: 'block', enabled: 'yes', matches: 'all' }] });
  for (const [coverage, want] of [['complete', 'complete'], ['not-read', 'partial']] as const) {
    const { checks } = assess({ posture: { ref: 'p', project: 'stage', projectRef: 'r', environment: 'production', observedAt: '2026-01-01T00:00:00.000Z', controls: [waf(coverage)], workers: [], identity: null, dependencies: [], exposure: [], buckets: [], addresses: [], unread: { workers: [], buckets: [] } }, baseline: parseBaseline(s.baseline()), clock: s.w.ports.clock, refOf: (x) => x });
    assert.deepEqual(checks.filter((c) => c.subject === 'http_ratelimit').map((c) => [c.outcome, c.coverage]), [['pass', want]]);
  }
});

const TOKEN = [{ service_token: { token_id: 'x' } }], GEO = [{ geo: { country_code: 'XX' } }], PLACE = everyone('bypass', 1, { include: IP });
const drifted = (target: string): Case['change'] => ({ '/worker/bindings/0/state': 'drifted', '/worker/bindings/0/target': target });
test('an address without a proxy is high, also where another type was approved without one', async () => {
  for (const [type, severity] of [['A', 'high'], ['TXT', 'medium']] as const) {
    const s = setup(worldOf({ '/provider/dns/mail/type': type }));
    assert.deepEqual(linesOf(dataOf(await s.assess()), s.names), [`deviation|${severity}|dns-exposure|mail`]);
  }
});

/** Accept what was found first. What becomes of that when the value changes? */
for (const [name, accepted, later, rule, want, verdict] of [
  ['a grant on one zone, and later on the whole account', { '/grants/verified/-': ['read', 'DNS Write', 'site'] }, { '/grants/verified/-': ['read', 'DNS Write', 'main'] }, 'grant-excess', ['deviation|critical|grant-excess|main|read DNS Write'], 'regressed'],
  ['a record that became MX, and later CNAME', { '/provider/dns/api/type': 'MX' }, { '/provider/dns/api/type': 'CNAME' }, 'dns-exposure', ['deviation|medium|dns-exposure|api'], 'unknown'],
  ['a method that became PUT, and later DELETE', { '/provider/api/create-project/method': 'PUT' }, { '/provider/api/create-project/method': 'DELETE' }, 'api-inventory', ['deviation|medium|api-inventory|create-project'], 'unknown'],
  ['one secret, and later three', { '/worker/others': [{ type: 'secret_text', count: 1 }] }, { '/worker/others': [{ type: 'secret_text', count: 3 }] }, 'binding-drift', ['deviation|medium|binding-drift|api-worker|type secret_text'], 'unknown'],
  ['a bypass for one place, and later for a country', admin(everyone('bypass', 1, { include: IP })), admin(everyone('bypass', 1, { include: [{ geo: { country_code: 'XX' } }] })), 'access-coverage', ['deviation|high|access-coverage|admin'], 'unknown'],
  ['an advisory that got worse', { '/dependencies/packages/0/version': '1.4.1', '/baseline/advisories/0/severity': 'low' }, { '/dependencies/packages/0/version': '1.4.1', '/baseline/advisories/0/severity': 'critical' }, 'dependency-advisory', ['deviation|critical|dependency-advisory|api-worker|SYN-2026-0001'], 'unknown'],
  ['everyone who logs in, and later without a login', admin(everyone('allow', 1)), admin(everyone('non_identity', 1)), 'access-coverage', ['deviation|critical|access-coverage|admin'], 'unknown'],
  ['a bypass, and later also a policy that cannot be read', admin(PLACE), admin(PLACE, everyone('perhaps', 2)), 'access-coverage', ['deviation|high|access-coverage|admin'], 'regressed'],
  ['a bypass, and later also a kind that is not known', admin(PLACE), admin(PLACE, everyone('allow', 2, { include: NEW })), 'access-coverage', ['deviation|high|access-coverage|admin'], 'regressed'],
  ['a bypass that also asks for a token, and later does not', admin({ ...PLACE, require: TOKEN }), admin(PLACE), 'access-coverage', ['deviation|high|access-coverage|admin'], 'unknown'],
  ['a bypass for one place and one country, and later for either', admin(everyone('bypass', 1, { include: IP, require: GEO })), admin(everyone('bypass', 1, { include: [...IP, ...GEO] })), 'access-coverage', ['deviation|high|access-coverage|admin'], 'unknown'],
  ['a binding that leads elsewhere, and later to a third place', drifted('ref_one-assigned-resource'), drifted('ref_two-assigned-resource'), 'binding-drift', ['deviation|high|binding-drift|api-worker|DB'], 'unknown'],
  ['a binding that still leads to the same other place', drifted('ref_one-assigned-resource'), drifted('ref_one-assigned-resource'), 'binding-drift', ['accepted|high|binding-drift|api-worker|DB'], 'unchanged'],
  ['a bypass, and later also Service Auth with a token', admin(PLACE), admin(PLACE, everyone('non_identity', 2, { include: TOKEN })), 'access-coverage', ['accepted|high|access-coverage|admin'], 'unchanged'],
  ['the same bypass in another order', admin(PLACE, everyone('bypass', 2, { include: GEO })), admin(everyone('bypass', 1, { include: GEO }), { ...PLACE, precedence: 2 }), 'access-coverage', ['accepted|high|access-coverage|admin'], 'unchanged'],
  ['the same as before', { '/provider/dns/api/type': 'MX' }, { '/provider/dns/api/type': 'MX' }, 'dns-exposure', ['accepted|medium|dns-exposure|api'], 'unchanged'],
] as [string, Case['change'], Case['change'], RuleId, string[], string][]) {
  test(`an exception covers what was accepted: ${name}`, async () => {
    const s = setup(worldOf(accepted)), before = await s.assess(), { findings } = dataOf(before);
    assert.deepEqual(findings.map((f) => f.classification), ['deviation']);
    const [f] = findings, ruleRef = f!.ruleRef;
    const exceptions = s.store(s.exceptions([{ id: 'one', rule, version: f!.ruleVersion, targetRef: f!.targetRef, subject: f!.subject ?? null, conditions: [...f!.conditions], reason: 'r', requestedBy: 'person:a', approvedBy: 'person:b', approvedAt: '2025-12-30T00:00:00.000Z', expiresAt: '2026-01-10T00:00:00.000Z' }]));
    s.w.ports.clock.advance(MIN);
    s.become(worldOf(later));
    const after = await s.ask('posture.assess', { snapshotRef: s.posture.capture(await s.readings()), baselineRef: s.store(s.baseline()), exceptionsRef: exceptions });
    assert.deepEqual(linesOf(dataOf(after), s.names), want);
    const change = await s.ask('posture.compare', { beforeRef: dataOf(before).assessmentRef, afterRef: dataOf(after).assessmentRef, ruleRef });
    assert.equal(dataOf<{ verdict: string }>(change).verdict, verdict);
  });
}

test('an answer of worker.inspect without its count of other bindings is not taken', async () => {
  const s = setup(), worker = s.worker(), { others: _others, ...data } = worker.data as JsonObject;
  refuses(() => s.posture.capture({ workers: [{ ...worker, data }] }), 'INVALID');
});

test('packages of one Worker say nothing about another', async () => {
  const s = setup(), input = await s.readings();
  const elsewhere = { ...input, dependencies: input.dependencies!.map((d) => ({ ...d, target: s.ref('www') })) };
  assert.deepEqual(linesOf(dataOf(await s.assess(s.posture.capture(elsewhere))), s.names), ['missing-evidence|not-rated|dependency-advisory|api-worker']);
});

test('public addresses: closing one is a fix only when a new reading shows it', async () => {
  const open = { '/provider/developmentUrl/enabled': true, '/provider/subdomain/enabled': true };
  for (const [rule, denied_] of [['storage-exposure', '/provider/developmentUrl'], ['worker-exposure', '/provider/subdomain']] as const) {
    assert.equal((await recheck(open, {}, rule)).said[0], 'fixed', rule);
    assert.equal((await recheck(open, { [denied_]: 'DENIED' }, rule)).said[0], 'unknown', rule);
    assert.equal((await recheck(open, open, rule)).said[0], 'unchanged', rule);
    assert.equal((await recheck({}, open, rule)).said[0], 'regressed', rule);
  }
  const more = { '/provider/bucketDomains': [{ enabled: true, zone: '@here' }] };
  assert.equal((await recheck(more, { '/provider/bucketDomains': [{ enabled: true, zone: '@here' }, { enabled: true, zone: '@here' }] }, 'storage-exposure')).said[0], 'unknown', 'another number of domains is another gap, and never "unchanged"');
});

test('public addresses: only a finished answer about the right resource is captured, and only once', async () => {
  const s = setup();
  const input = await s.readings();
  const [e, b] = [input.exposure![0]!, input.buckets![0]!];
  const take = (more: object) => () => s.posture.capture({ ...input, ...more });
  const changed = (r: Result, more: object): Result => ({ ...r, data: { ...(r.data as JsonObject), ...more } }) as Result;
  assert.doesNotThrow(take({}));
  for (const more of [{ exposure: [b] }, { buckets: [e] }, { exposure: [s.worker()] }, { exposure: [{ ...e, status: 'denied' }] }, { buckets: [{ ...b, data: undefined }] }, { exposure: [e, e] }, { buckets: [b, b] }]) refuses(take(more), 'INVALID');
  refuses(take({ exposure: [changed(e, { target: s.ref('assets') })] }), 'DENIED');
  refuses(take({ buckets: [changed(b, { target: s.ref('api-worker') })] }), 'DENIED');
  refuses(take({ buckets: [changed(b, { target: `ref_${'0'.repeat(40)}` })] }), 'DENIED');
  refuses(take({ exposure: [{ ...e, observedAt: '2026-01-02T00:00:00.000Z' }] }), 'INVALID');
});

test('a baseline from before the two exposure rules still counts, and nothing passes for them', async () => {
  const s = setup(worldOf({ '/provider/developmentUrl/enabled': true, '/baseline/workers': '(removed)', '/baseline/buckets': '(removed)' }));
  const { findings, summary } = dataOf(await s.assess());
  assert.deepEqual([findings, summary.filter((x) => x.ruleId.endsWith('-exposure') && x.ruleId !== 'dns-exposure').map((x) => x.passed + x.missing)], [[], [0, 0]]);
  const { baseline } = setup();
  const twice = { target: `ref_${'1'.repeat(40)}`, workersDev: false, previewUrls: false };
  refuses(() => parseBaseline(baseline({ workers: [twice, twice] })), 'INVALID');
  const bucket = { target: `ref_${'1'.repeat(40)}`, developmentUrl: false, customDomains: false };
  refuses(() => parseBaseline(baseline({ buckets: [bucket, bucket] })), 'INVALID');
});

test('public addresses: what was not read beside a finding lowers its confidence, and an unknown zone is no pass', async () => {
  const of = async (change: Case['change']) => { const s = setup(worldOf(change)); return dataOf(await s.assess()).findings.map((f) => [f.targetRef === s.ref('assets') ? f.subject : 'worker', f.classification, f.coverage, f.confidence, ...f.reasons]); };
  const domain = '/provider/bucketDomains/-', allowed = { '/baseline/buckets/0/customDomains': true };
  // Access in front of a workers.dev address is not read, so nobody can be sure that it is open.
  assert.deepEqual(await of({ '/provider/subdomain/enabled': true }), [['worker', 'deviation', 'partial', 'medium']]);
  assert.deepEqual(await of({ [domain]: { enabled: true, zone: '@here' } }), [['custom-domains', 'deviation', 'complete', 'high']]);
  assert.deepEqual(await of({ '/provider/bucketDomains': [{ enabled: true, zone: '@here' }, { zone: '@here' }] }), [['custom-domains', 'deviation', 'partial', 'medium']]);
  assert.deepEqual(await of({ ...allowed, [domain]: { enabled: true } }), [['custom-domains', 'missing-evidence', 'none', 'none', 'zone-not-known']]);
  assert.deepEqual(await of({ ...allowed, [domain]: { enabled: false } }), []);
  // Found by a review: approved domains hid that this one, in a zone that is not ours, may be on.
  assert.deepEqual(await of({ ...allowed, [domain]: { zone: '@elsewhere' } }), [['custom-domains', 'missing-evidence', 'none', 'none', 'setting-not-readable']]);
  assert.deepEqual(await of({ ...allowed, [domain]: { zone: '@here' } }), [], 'on or off, this one is approved');
  assert.deepEqual(await of({ ...allowed, [domain]: { enabled: false, zone: '@elsewhere' } }), []);
});

test('an exception for one public domain does not cover another that takes its place', async () => {
  const s = setup(worldOf({ '/provider/bucketDomains': [{ enabled: true, zone: '@here' }] }));
  const [f] = dataOf(await s.assess()).findings;
  const accepted = { id: 'press-kit', rule: 'storage-exposure', version: 2, targetRef: '@assets', subject: 'custom-domains', conditions: [...f!.conditions], reason: 'press-kit', requestedBy: 'person:asks', approvedBy: 'person:decides', approvedAt: '2025-12-20T00:00:00.000Z', expiresAt: '2026-02-20T00:00:00.000Z' };
  // The host of a domain in this test is its place in the list. The first one is off now, and a second one is on.
  const say = async (domains: { enabled?: boolean; zone: string }[]) => dataOf(await setup(worldOf({ '/provider/bucketDomains': domains, '/exceptions': [accepted] })).assess()).findings.map((x) => [x.classification, x.exception?.state]);
  assert.deepEqual(await say([{ enabled: true, zone: '@here' }]), [['accepted', 'active']]);
  assert.deepEqual(await say([{ enabled: false, zone: '@here' }, { enabled: true, zone: '@here' }]), [['deviation', 'does-not-cover']]);
  // The same domain, and now next to it something that nobody could read. The exception was given without that.
  assert.deepEqual(await say([{ enabled: true, zone: '@here' }, { zone: '@here' }]), [['deviation', 'does-not-cover']]);
});

test('something public that the baseline does not name is said, although no rule judges it', async () => {
  const of = async (change: Case['change']) => { const r = await setup(worldOf(change)).assess(); return r.warnings.filter((x) => x.startsWith('public-') || x.endsWith('-exposure-not-known')); };
  assert.deepEqual(await of({ '/provider/developmentUrl/enabled': true, '/baseline/buckets': [] }), ['public-bucket-not-in-baseline']);
  assert.deepEqual(await of({ '/provider/bucketDomains': [{ enabled: true, zone: '@here' }], '/baseline/buckets': '(removed)' }), ['public-bucket-not-in-baseline']);
  for (const key of ['enabled', 'previews_enabled']) assert.deepEqual(await of({ [`/provider/subdomain/${key}`]: true, '/baseline/workers': [] }), ['public-worker-not-in-baseline']);
  assert.deepEqual(await of({ '/baseline/buckets': [], '/baseline/workers': [] }), []);
  // Not known is not closed either.
  for (const change of [{ '/provider/developmentUrl': 'DENIED' }, { '/provider/bucketDomains': [{ zone: '@here' }] }, { '/provider/bucketDomains': 'DENIED' }] as Case['change'][]) assert.deepEqual(await of({ ...change, '/baseline/buckets': [] }), ['bucket-exposure-not-known']);
  assert.deepEqual(await of({ '/provider/subdomain': { enabled: false }, '/baseline/workers': [] }), ['worker-exposure-not-known']);
  // Nor is a reading that never came.
  assert.deepEqual(await of({ '/provider/subdomain': 'DENIED', '/baseline/workers': [] }), ['worker-exposure-not-known']);
  assert.deepEqual(await of({ '/provider/developmentUrl': 'DENIED', '/provider/bucketDomains': 'DENIED', '/baseline/buckets': [] }), ['bucket-exposure-not-known']);
  assert.deepEqual(await of({ '/provider/developmentUrl/enabled': true, '/baseline/buckets/0/developmentUrl': true }), []);
});

test('a bucket domain in a zone that left the account is outside the scope, or not known', async () => {
  for (const [account, state] of [[ACCOUNT, []], [hex(0xbad), [['deviation', 'domain-outside-scope']]], [null, [['missing-evidence', 'zone-not-known']]]] as const) {
    const s = setup(worldOf({ '/baseline/buckets/0/customDomains': true, '/provider/bucketDomains': [{ enabled: true, zone: '@here' }] })), before = s.w.answer;
    // The provider says who holds the zone now, or no longer shows it.
    s.w.answer = (a, signal) => (a.operation === 'inventory.read-zone/default' ? page(account === null ? [] : [{ id: ZONE, account: { id: account } }]) : a.operation === 'inventory.zone/default' ? (account === null ? failure('DENIED') : page({ id: ZONE, account: { id: account } })) : before(a, signal));
    await s.inventory.call('inventory.list', { v: 1, requestId: REQUEST_ID, target: s.ref('project'), kind: 'zone' });
    // The controls of a zone that is not ours cannot be read any more. The bucket can.
    const mine = dataOf(await s.assess(s.posture.capture(await s.readings([])))).findings.filter((f) => f.ruleId === 'storage-exposure');
    assert.deepEqual(mine.map((f) => [f.classification, [...f.conditions, ...f.reasons].find((x) => ['domain-outside-scope', 'zone-not-known'].includes(x))]), state);
  }
});
