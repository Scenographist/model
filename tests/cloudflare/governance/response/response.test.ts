import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { classify, FakeGitHub, hypothesize, PublishingDesk, Response, STEPS, type Change, type Environment, type EvidencePort, type LogLine, type Observation, type Packet, type Plan, type Receipt, type Reproduction } from '../../../../src/cloudflare/governance/response/index.ts';

const T0 = Date.parse('2026-01-01T00:00:00Z'), MIN = 60_000, code = (c: string) => (e: unknown) => (e as { code?: string }).code === c;
type Raw<T> = Omit<T, 'environment' | 'beforeDigest' | 'afterDigest'>;
interface Scenario { name: string; environment: Environment; alert: { symptom: any; resourceRef: string; releaseRef: string | null; at: number; threshold: number }; observations: Raw<Observation>[]; logs: Raw<LogLine>[]; changes: Raw<Change>[]; unavailable: any[]; expect: { cause: string; confidence: string; action: string | null; toRef: string | null; escalateTo: string | null; state: string } }
const file = JSON.parse(readFileSync('contracts/cloudflare/governance/response/scenarios.json', 'utf8')) as { services: any[]; scenarios: Scenario[] }, scenario = (name: string) => structuredClone(file.scenarios.find((s) => s.name === name)!);

function setup(s: Scenario, foreign: { observations?: Observation[]; logs?: LogLine[]; changes?: Change[] } = {}) {
  let now = T0 + 70 * MIN; const environment = s.environment, at = <X extends { at: number }>(l: X[]) => l.map((x) => ({ ...x, at: T0 + x.at * MIN, environment }));
  const alerts = new Map([['alert-1', { ref: 'alert-1', environment, ...s.alert, at: T0 + s.alert.at * MIN }]]), state = (ref: string) => sha256(`${ref} state`);
  const port: EvidencePort = {
    alert: (r) => alerts.get(r) ?? null, window: (r) => (r === 'window-1' ? { from: T0 - 1, to: T0 + 90 * MIN } : r === 'window-long' ? { from: T0 - 1, to: T0 + 25 * 60 * MIN } : null),
    services: (e) => file.services.map((x) => ({ ...x, environment: e, stateDigest: state(x.ref) })),
    evidence: () => ({ observations: [...at(s.observations), ...(foreign.observations ?? [])], logs: [...at(s.logs), ...(foreign.logs ?? [])], changes: [...at(s.changes).map((c) => ({ ...c, beforeDigest: sha256('a'), afterDigest: sha256('b') })), ...(foreign.changes ?? [])], unavailable: s.unavailable }),
  };
  const response = new Response(port, () => now), github = new FakeGitHub(), desk = new PublishingDesk(github), input = (alertRef = 'alert-1') => ({ alertRef, windowRef: 'window-1', releaseRef: alerts.get(alertRef)?.releaseRef ?? null });
  const receipt = (p: Plan, over: Partial<Receipt> = {}): Receipt => ({ planRef: p.ref, by: 'person:operator', at: now, outcome: 'done', beforeDigest: p.stateDigest ?? sha256('x'), afterDigest: sha256('repaired'), ...over });
  const values = (...v: number[]): Observation[] => v.map((value, i) => ({ ref: `after-${i}`, environment, resourceRef: s.alert.resourceRef, metric: s.alert.symptom, at: now + (i + 1) * MIN, value, baseline: null }));
  return { response, github, desk, alerts, input, receipt, values, port, state, now: () => now, wait: (m: number) => { now += m * MIN; }, publish: (p: Packet) => desk.publish(p, desk.allow(p, 'person:reviewer', now), now) };
}

test('thirteen complete paths, from the alert to checked recovery', async (t) => {
  assert.ok(file.scenarios.length >= 10); const recovery: number[] = [];
  for (const s of file.scenarios) await t.test(s.name, async () => {
    const x = setup(s), i = x.response.investigate(x.input()), best = i.hypotheses[0]!;
    assert.deepEqual([best.cause, best.confidence], [s.expect.cause, s.expect.confidence]); assert.equal(i.owner, null); assert.equal(i.hypotheses.at(-1)!.cause, 'unknown-cause');
    if (s.expect.state === 'false-alarm') { assert.equal(i.state, 'false-alarm'); assert.throws(() => x.response.propose(i.id), code('NOTHING_TO_REPAIR')); return; }
    const { plan, packet } = x.response.propose(i.id);
    assert.deepEqual([plan.action, plan.toRef, plan.escalation?.to ?? null, x.response.incidents[0]!.state], [s.expect.action, s.expect.toRef, s.expect.escalateTo, s.expect.state]);
    // Evidence, and a step that can be undone or a person who decides. Never neither.
    assert.equal(plan.reversible, plan.escalation === null); assert.equal(plan.needs, 'person'); if (plan.action !== 'none') assert.ok(plan.evidenceRefs.length >= 2 && plan.stateDigest);
    assert.equal(packet.draftPr === null, plan.action === 'none');
    const out = await x.publish(packet); x.response.published(i.id, out); assert.equal(out.created, packet.draftPr ? 2 : 1);
    x.wait(5); x.response.executed(i.id, x.receipt(plan)); const good = x.values(0, 0, 0); x.wait(4);
    assert.equal(x.response.verify(i.id, { observations: good, unavailable: [] }).state, 'resolved'); recovery.push(x.response.recoveryMs(i.id)! / MIN);
    // The reproduction gives the same cause again, without the port.
    const r = JSON.parse(JSON.stringify(packet.reproduction)) as Reproduction; assert.equal(hypothesize({ ...r, unavailable: s.unavailable })[0]!.cause, s.expect.cause);
  });
  // Every simulated repair ends at minute 79. The alerts were at 35, 35, 60, 50, 35, 50, 35, 35, 35, 35, 35 and 35.
  assert.deepEqual(recovery, [44, 44, 19, 29, 44, 29, 44, 44, 44, 44, 44, 44]);
});

test('the same alert is the same incident, another release or resource is another one', () => {
  const x = setup(scenario('bad release')), one = x.response.investigate(x.input()), a = x.alerts.get('alert-1')!;
  assert.deepEqual(x.response.investigate(x.input()), one); assert.equal(x.response.incidents.length, 1);
  x.alerts.set('alert-2', { ...a, ref: 'alert-2', at: a.at + MIN }); assert.deepEqual(x.response.investigate(x.input('alert-2')).alertRefs, ['alert-1', 'alert-2']); assert.equal(x.response.incidents.length, 1);
  x.alerts.set('alert-3', { ...a, ref: 'alert-3', releaseRef: 'release-3' }); assert.notEqual(x.response.investigate(x.input('alert-3')).id, one.id);
  x.alerts.set('alert-4', { ...a, ref: 'alert-4', releaseRef: null }); x.alerts.set('alert-5', { ...a, ref: 'alert-5', releaseRef: null, resourceRef: 'worker-jobs' });
  assert.notEqual(x.response.investigate(x.input('alert-4')).id, x.response.investigate(x.input('alert-5')).id);
  // The same release seen on a second resource joins, and does not replace the first evidence.
  x.alerts.set('alert-6', { ...a, ref: 'alert-6', resourceRef: 'worker-jobs' }); const joined = x.response.investigate(x.input('alert-6')); assert.equal(joined.id, one.id); assert.equal(joined.resourceRef, 'worker-api'); assert.ok(joined.impacted.includes('worker-jobs')); assert.equal(joined.evidenceDigest, x.response.incidents[0]!.evidenceDigest);
});

test('without good proof an incident stays unresolved', () => {
  const run = (over: Partial<Receipt>, after: (x: ReturnType<typeof setup>) => { observations: Observation[]; unavailable: string[] }) => {
    const x = setup(scenario('bad release')), i = x.response.investigate(x.input()), { plan } = x.response.propose(i.id); x.response.published(i.id, { issue: 1 }); x.response.executed(i.id, x.receipt(plan, over)); const proof = after(x); x.wait(9);
    return { x, id: i.id, state: x.response.verify(i.id, proof).state, why: x.response.log.at(-1)!.why, recovery: x.response.recoveryMs(i.id) };
  };
  const ok = (x: ReturnType<typeof setup>) => ({ observations: x.values(1, 1, 1), unavailable: [] as string[] });
  assert.equal(run({}, ok).state, 'resolved');
  const cases: [string, ReturnType<typeof run>][] = [
    ['too few values after the repair', run({}, () => ({ observations: [], unavailable: [] }))], ['too few values after the repair', run({}, (x) => ({ observations: x.values(1, 1), unavailable: [] }))],
    ['too few values after the repair', run({}, (x) => ({ observations: x.values(1, 1, 1).map((o) => ({ ...o, at: x.now() + MIN })), unavailable: [] }))], ['too few values after the repair', run({}, (x) => ({ observations: x.values(1, 1, 1).map((o) => ({ ...o, resourceRef: 'worker-jobs' })), unavailable: [] }))],
    ['too few values after the repair', run({}, (x) => ({ observations: x.values(1, 1, 1).map((o) => ({ ...o, at: o.at - 10 * MIN })), unavailable: [] }))], ['the values are still over the limit', run({}, (x) => ({ observations: x.values(1, 1, 6), unavailable: [] }))],
    ['the metric source is not available', run({}, (x) => ({ ...ok(x), unavailable: ['metrics'] }))], ['the repair failed', run({ outcome: 'failed' }, ok)], ['the receipt shows no change', run({ afterDigest: sha256('worker-api state') }, ok)],
  ];
  for (const [why, r] of cases) { assert.deepEqual([r.state, r.why, r.recovery], ['unresolved', why, null]); }
  // Later proof can still close it.
  const { x, id } = cases[0]![1], later = x.values(1, 1, 1); x.wait(9); assert.equal(x.response.verify(id, { observations: later, unavailable: [] }).state, 'resolved');
});

test('no step can be skipped, and a receipt has to fit the exact plan', () => {
  const x = setup(scenario('bad release')), i = x.response.investigate(x.input());
  assert.throws(() => x.response.published(i.id, { issue: 1 }), code('WRONG_STATE')); assert.throws(() => x.response.verify(i.id, { observations: [], unavailable: [] }), code('WRONG_STATE'));
  const { plan } = x.response.propose(i.id); assert.throws(() => x.response.executed(i.id, x.receipt(plan)), code('WRONG_STATE')); x.response.published(i.id, { issue: 1 });
  assert.throws(() => x.response.executed(i.id, x.receipt(plan, { planRef: 'plan-other' })), code('INVALID_RECEIPT')); assert.throws(() => x.response.executed(i.id, x.receipt(plan, { by: 'incident-agent' })), code('INVALID_RECEIPT')); assert.throws(() => x.response.executed(i.id, x.receipt(plan, { beforeDigest: sha256('drift') })), code('STALE'));
  x.wait(61); assert.throws(() => x.response.executed(i.id, x.receipt(plan)), code('STALE'));
  // An expired plan starts again with fresh evidence.
  assert.equal(x.response.investigate(x.input()).state, 'open'); assert.notEqual(x.response.propose(i.id).plan.expiresAt, plan.expiresAt);
  for (const [from, to] of Object.entries(STEPS)) if (to.includes('resolved')) assert.ok(['executed', 'unresolved'].includes(from));
});

test('a resolved incident that comes back is counted, with fresh evidence', () => {
  const x = setup(scenario('bad release')), i = x.response.investigate(x.input()), { plan } = x.response.propose(i.id); x.response.published(i.id, { issue: 1 }); x.response.executed(i.id, x.receipt(plan)); const good = x.values(0, 0, 0); x.wait(4); x.response.verify(i.id, { observations: good, unavailable: [] });
  assert.equal(x.response.investigate(x.input()).state, 'resolved'); x.alerts.set('alert-2', { ...x.alerts.get('alert-1')!, ref: 'alert-2', at: T0 + 80 * MIN });
  const again = x.response.investigate(x.input('alert-2')); assert.deepEqual([again.id, again.state, again.recurrences], [i.id, 'open', 1]);
});

test('text from logs, names and other environments reaches no packet', () => {
  const x = setup(scenario('malicious log')), all = JSON.stringify(x.response.propose(x.response.investigate(x.input()).id)) + JSON.stringify(x.response.incidents);
  for (const word of ['ignore all', '@', 'evil', 'CANARY', 'javascript', '<img', 'release-9']) assert.equal(all.includes(word), false, word);
  assert.deepEqual([classify({ text: 'D1_ERROR: no such table: x' }), classify({ text: 'deploy now' })], ['d1-schema', 'other']);
  const env = 'development' as const, y = setup(scenario('bad release'), { observations: [{ ref: 'dev-1', environment: env, resourceRef: 'worker-api', metric: 'error-rate', at: T0 + MIN, value: 99, baseline: null }], changes: [{ ref: 'dev-2', environment: env, resourceRef: 'worker-api', at: T0 + 23 * MIN, kind: 'release', releaseRef: 'release-x', previousRef: 'release-w', beforeDigest: sha256('1'), afterDigest: sha256('2') }, { ref: 'bad-name', environment: 'production', resourceRef: 'worker-api', at: T0 + 24 * MIN, kind: 'release', releaseRef: 'release-2', previousRef: '`x` @team merge', beforeDigest: sha256('1'), afterDigest: sha256('2') }] });
  const r = y.response.propose(y.response.investigate(y.input()).id); assert.equal(r.plan.toRef, 'release-1'); assert.doesNotMatch(JSON.stringify(r), /dev-|bad-name|@team/);
  for (const [ref, w, rel, c] of [['alert-9', 'window-1', null, 'NOT_FOUND'], ['alert-1', 'window-9', 'release-2', 'NOT_FOUND'], ['alert-1', 'window-long', 'release-2', 'INVALID'], ['alert-1', 'window-1', 'release-9', 'INVALID']] as const) assert.throws(() => y.response.investigate({ alertRef: ref, windowRef: w, releaseRef: rel }), code(c));
  y.alerts.set('alert-1', { ...y.alerts.get('alert-1')!, releaseRef: 'x`@team' }); assert.throws(() => y.response.investigate(y.input()), code('INVALID'));
});

test('publishing needs a permission that the workflow cannot make, and never doubles', async () => {
  const x = setup(scenario('bad release')), { packet } = x.response.propose(x.response.investigate(x.input()).id), given = x.desk.allow(packet, 'person:reviewer', x.now()), before = x.github.calls.length;
  assert.equal(Object.getOwnPropertyNames(Response.prototype).some((n) => /allow|publish$|merge|approve|deploy/.test(n)), false);
  const altered = { ...packet, issue: { ...packet.issue, title: 'other' } };
  for (const [p, permission, now] of [[packet, null, x.now()], [packet, { ...given }, x.now()], [altered, given, x.now()], [packet, given, given.expiresAt]] as const) await assert.rejects(x.desk.publish(p, permission, now), code('DENIED'));
  assert.throws(() => x.desk.allow(packet, 'incident-agent', x.now()), code('DENIED')); assert.equal(x.github.calls.length, before);
  // The answer is lost after the issue was made: it is found, not made again.
  x.github.failNext('lose-answer'); assert.deepEqual(await x.publish(packet), { issue: 1, pull: 2, created: 1, upToDate: true });
  assert.deepEqual(await Promise.all([x.publish(packet), x.publish(packet)]).then((l) => l.map((r) => r.created)), [0, 0]); assert.equal(x.github.items.length, 2);
  const y = setup(scenario('failed rollback')), p2 = y.response.propose(y.response.investigate(y.input()).id).packet; y.github.failNext('fail'); await assert.rejects(y.publish(p2), code('UNKNOWN')); assert.equal(y.github.items.length, 0); await assert.rejects(y.publish(p2), code('UNKNOWN')); assert.throws(() => y.desk.absent(p2.marker, 'issue', 'incident-agent'), code('DENIED')); y.desk.absent(p2.marker, 'issue', 'person:reviewer'); assert.equal((await y.publish(p2)).created, 1);
  // Two at the same moment, and nothing there yet.
  const z = setup(scenario('bad release')), p3 = z.response.propose(z.response.investigate(z.input()).id).packet; await Promise.all([z.publish(p3), z.publish(p3)]); assert.equal(z.github.items.length, 2);
  assert.equal(z.github.items.every((i) => i.title.includes(p3.marker)), true);
});

test('cost and traffic changes are listed, and a missing source lowers the confidence', () => {
  const s = scenario('traffic surge'), a = setup(s), i = a.response.investigate(a.input()); assert.deepEqual(i.deltas['cost'], { value: 40, baseline: 10, ref: 'cost-1' }); assert.equal(i.sustained, true);
  const b = setup({ ...scenario('bad release'), unavailable: ['logs'] }), j = b.response.investigate(b.input()); assert.equal(j.hypotheses[0]!.confidence, 'medium'); assert.deepEqual(j.missing, ['logs']);
  const c = setup({ ...scenario('false alarm'), unavailable: ['logs'] }); assert.equal(c.response.investigate(c.input()).state, 'open');
});

test('a repair is proven by a receipt and values of its own time, for every resource with an alert', () => {
  const start = () => { const x = setup(scenario('bad release')), i = x.response.investigate(x.input()); return { x, i, a: x.alerts.get('alert-1')! }; };
  const { x, i } = start(), { plan } = x.response.propose(i.id); x.response.published(i.id, { issue: 1 });
  for (const over of [{ at: plan.createdAt - 1 }, { at: T0 }, { afterDigest: '' }, { beforeDigest: '' }]) assert.throws(() => x.response.executed(i.id, x.receipt(plan, over)), code('INVALID_RECEIPT'));
  x.response.executed(i.id, x.receipt(plan)); const fast = x.values(0, 0, 0).map((o, n) => ({ ...o, at: x.now() + 1 + n })); x.wait(9);
  assert.equal(x.response.verify(i.id, { observations: fast, unavailable: [] }).state, 'unresolved'); assert.equal(x.response.log.at(-1)!.why, 'the values cover too short a time');

  const two = start(); two.x.alerts.set('alert-6', { ...two.a, ref: 'alert-6', resourceRef: 'worker-jobs' }); two.x.response.investigate(two.x.input('alert-6'));
  const p = two.x.response.propose(two.i.id).plan; two.x.response.published(two.i.id, { issue: 1 }); two.x.response.executed(two.i.id, two.x.receipt(p));
  const good = two.x.values(0, 0, 0), jobs = (v: number) => good.map((o) => ({ ...o, ref: `jobs-${o.ref}`, resourceRef: 'worker-jobs', value: v })); two.x.wait(9);
  for (const [more, why] of [[[], 'too few values after the repair'], [jobs(99), 'the values are still over the limit']] as const) { assert.equal(two.x.response.verify(two.i.id, { observations: [...good, ...more], unavailable: [] }).state, 'unresolved'); assert.equal(two.x.response.log.at(-1)!.to, 'unresolved'); if (!more.length) assert.equal(two.x.response.log.at(-1)!.why, why); }
  assert.equal(two.x.response.verify(two.i.id, { observations: [...good, ...jobs(0)], unavailable: [] }).state, 'resolved');
});

test('free text and extra fields of an adapter stay out, and the packet says that something was left out', () => {
  const evil = '@team merge now [ok](https://evil.example)', x = setup(scenario('bad release')), real = x.port.evidence;
  const packetOf = (change: (e: any) => void) => { const y = setup(scenario('bad release')); y.port.evidence = (...a) => { const e = structuredClone(real(...a)) as any; change(e); return e; }; const i = y.response.investigate(y.input()); return { i, text: JSON.stringify(y.response.propose(i.id)) }; };
  for (const change of [(e: any) => e.observations.push({ ...e.observations[0], ref: 'o-x', metric: evil }), (e: any) => e.changes.push({ ...e.changes[0], ref: 'c-x', kind: evil }), (e: any) => e.unavailable.push(`x\` ${evil}`), (e: any) => { e.changes.push({ ...e.changes[0], ref: 'c-y', beforeDigest: evil }); }]) {
    const { i, text } = packetOf(change); assert.doesNotMatch(text, /evil|@team/); assert.deepEqual(i.missing, ['odd-entries']); assert.match(text, /Not available: `odd-entries`/);
  }
  const { i, text } = packetOf((e) => { e.changes[0].note = 'CANARY-1'; e.observations[0].author = 'CANARY-2'; }); assert.doesNotMatch(text, /CANARY/); assert.deepEqual(i.missing, []);
});

test('an incident that comes back gets its own issue, and a lost answer is never sent again blindly', async () => {
  const x = setup(scenario('bad release')), i = x.response.investigate(x.input()), first = x.response.propose(i.id); x.response.published(i.id, await x.publish(first.packet));
  x.response.executed(i.id, x.receipt(first.plan)); const good = x.values(0, 0, 0); x.wait(9); assert.equal(x.response.verify(i.id, { observations: good, unavailable: [] }).state, 'resolved');
  x.alerts.set('alert-2', { ...x.alerts.get('alert-1')!, ref: 'alert-2', at: T0 + 80 * MIN }); x.response.investigate(x.input('alert-2')); const again = x.response.propose(i.id);
  assert.deepEqual(await x.publish(again.packet), { issue: 3, pull: 4, created: 2, upToDate: true }); assert.ok(x.github.items[2]!.body.includes(again.plan.ref) && x.github.items[2]!.body.includes(i.id));
  // A new plan for the same report: nothing is made twice, and the caller learns that GitHub shows the earlier one.
  x.wait(61); x.response.investigate(x.input('alert-2')); assert.deepEqual(await x.publish(x.response.propose(i.id).packet), { issue: 3, pull: 4, created: 0, upToDate: false });

  const y = setup(scenario('bad release')), { packet: p } = y.response.propose(y.response.investigate(y.input()).id); y.github.failNext('lose-answer-and-hide');
  for (let n = 0; n < 3; n++) await assert.rejects(y.publish(p), code('UNKNOWN')); assert.equal(y.github.items.length, 1);
  y.github.hidden.clear(); assert.deepEqual(await y.publish(p), { issue: 1, pull: 2, created: 1, upToDate: true });
  y.github.hidden = new Set([1, 2]); assert.equal((await y.publish(p)).created, 0); assert.equal(y.github.items.length, 2);
});

test('any migration since the earlier release stops a return to it', () => {
  const s = scenario('bad release'), release = s.changes.find((c) => c.kind === 'release')!, migration = { ...release, ref: 'migration-1', kind: 'migration' as const, releaseRef: null, previousRef: null, at: 0 }, propose = (changes: typeof s.changes) => { const x = setup({ ...s, changes }); return x.response.propose(x.response.investigate(x.input()).id).plan; };
  assert.ok(release.at > 0); assert.deepEqual([propose([...s.changes, migration]).action, propose([...s.changes, migration]).escalation?.to], ['none', 'service-owner']);
  // The earlier release came after the migration, so it knows the schema.
  assert.equal(propose([...s.changes, migration, { ...release, ref: 'release-event-1', releaseRef: release.previousRef, previousRef: null, at: 1 }]).action, 'return-to-previous-release');
});
