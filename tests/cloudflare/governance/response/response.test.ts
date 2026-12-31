import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { classify, FakeGitHub, hypothesize, MAX_ALERT_AGE, MAX_EVIDENCE_AGE, MAX_PROOF_AGE, PublishingDesk, Response, STEPS, type Change, type Environment, type EvidencePort, type LogLine, type Observation, type Packet, type Plan, type Receipt, type Reproduction } from '../../../../src/cloudflare/governance/response/index.ts';

const T0 = Date.parse('2026-01-01T00:00:00Z'), MIN = 60_000, code = (c: string) => (e: unknown) => (e as { code?: string }).code === c;
type Raw<T> = Omit<T, 'environment' | 'beforeDigest' | 'afterDigest'>;
interface Scenario { name: string; environment: Environment; alert: { symptom: any; resourceRef: string; releaseRef: string | null; at: number; threshold: number }; observations: Raw<Observation>[]; logs: Raw<LogLine>[]; changes: Raw<Change>[]; unavailable: any[]; expect: { cause: string; confidence: string; action: string | null; toRef: string | null; escalateTo: string | null; state: string } }
const file = JSON.parse(readFileSync('contracts/cloudflare/governance/response/scenarios.json', 'utf8')) as { services: any[]; scenarios: Scenario[] }, scenario = (name: string) => structuredClone(file.scenarios.find((s) => s.name === name)!);

function setup(s: Scenario, foreign: { observations?: Observation[]; logs?: LogLine[]; changes?: Change[] } = {}) {
  let now = T0 + 70 * MIN; const environment = s.environment, at = <X extends { at: number }>(l: X[]) => l.map((x) => ({ ...x, at: T0 + x.at * MIN, environment }));
  const alerts = new Map([['alert-1', { ref: 'alert-1', environment, ...s.alert, at: T0 + s.alert.at * MIN }]]), digest = (ref: string, n: number) => sha256(`${ref} state ${n}`);
  // Each change of a resource starts from the state that the one before it left, and the last one is live. A publication that stays behind has not arrived.
  const step = new Map<string, number>(), chained = at(s.changes).sort((a, b) => a.at - b.at).map((c): Change => { const n = step.get(c.resourceRef) ?? 0; step.set(c.resourceRef, n + 1); return { ...c, beforeDigest: digest(c.resourceRef, n), afterDigest: digest(c.resourceRef, n + 1) }; });
  const live = new Map<string, string>(file.services.map((x) => [x.ref, digest(x.ref, Math.max(0, (step.get(x.ref) ?? 0) - (s.alert.symptom === 'stale-version' ? 1 : 0)))])), state = (ref: string) => live.get(ref)!;
  const port: EvidencePort = {
    alert: (r) => alerts.get(r) ?? null, window: (r) => (r === 'window-1' ? { from: T0 - 1, to: T0 + 90 * MIN } : r === 'window-long' ? { from: T0 - 1, to: T0 + 25 * 60 * MIN } : null),
    services: (e) => file.services.map((x) => ({ ...x, environment: e, stateDigest: state(x.ref) })),
    evidence: () => ({ observations: [...at(s.observations), ...(foreign.observations ?? [])], logs: [...at(s.logs), ...(foreign.logs ?? [])], changes: [...chained, ...(foreign.changes ?? [])], unavailable: s.unavailable }),
  };
  const response = new Response(port, () => now), github = new FakeGitHub(), desk = new PublishingDesk(github), input = (alertRef = 'alert-1') => ({ alertRef, windowRef: 'window-1', releaseRef: alerts.get(alertRef)?.releaseRef ?? null });
  const receipt = (p: Plan, over: Partial<Receipt> = {}): Receipt => ({ planRef: p.ref, by: 'person:operator', at: now, outcome: 'done', beforeDigest: p.stateDigest ?? state(s.alert.resourceRef), afterDigest: p.toDigest ?? sha256('repaired'), ...over });
  /** A person carries it out: the live state is then what the receipt says. */
  const carry = (p: Plan, over: Partial<Receipt> = {}): Receipt => { const r = receipt(p, over); if (r.outcome === 'done') live.set(p.targetRef ?? s.alert.resourceRef, r.afterDigest); return r; };
  const values = (...v: number[]): Observation[] => v.map((value, i) => ({ ref: `after-${i}`, environment, resourceRef: s.alert.resourceRef, metric: s.alert.symptom, at: now + (i + 1) * MIN, value, baseline: null }));
  return { response, github, desk, alerts, input, receipt, carry, values, port, live, digest, state, now: () => now, wait: (m: number) => { now += m * MIN; }, publish: (p: Packet) => desk.publish(p, desk.allow(p, 'person:reviewer', now), now) };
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
    x.wait(5); x.response.executed(i.id, x.carry(plan)); const good = x.values(0, 0, 0); x.wait(4);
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
    const x = setup(scenario('bad release')), i = x.response.investigate(x.input()), { plan } = x.response.propose(i.id); x.response.published(i.id, { issue: 1 }); x.response.executed(i.id, x.carry(plan, over)); const proof = after(x); x.wait(9);
    return { x, id: i.id, state: x.response.verify(i.id, proof).state, why: x.response.log.at(-1)!.why, recovery: x.response.recoveryMs(i.id) };
  };
  const ok = (x: ReturnType<typeof setup>) => ({ observations: x.values(1, 1, 1), unavailable: [] as string[] });
  assert.equal(run({}, ok).state, 'resolved');
  const cases: [string, ReturnType<typeof run>][] = [
    ['too few values after the repair', run({}, () => ({ observations: [], unavailable: [] }))], ['too few values after the repair', run({}, (x) => ({ observations: x.values(1, 1), unavailable: [] }))],
    ['too few values after the repair', run({}, (x) => ({ observations: x.values(1, 1, 1).map((o) => ({ ...o, at: x.now() + MIN })), unavailable: [] }))], ['too few values after the repair', run({}, (x) => ({ observations: x.values(1, 1, 1).map((o) => ({ ...o, resourceRef: 'worker-jobs' })), unavailable: [] }))],
    ['too few values after the repair', run({}, (x) => ({ observations: x.values(1, 1, 1).map((o) => ({ ...o, at: o.at - 10 * MIN })), unavailable: [] }))], ['the values are still over the limit', run({}, (x) => ({ observations: x.values(1, 1, 6), unavailable: [] }))],
    ['the metric source is not available', run({}, (x) => ({ ...ok(x), unavailable: ['metrics'] }))], ['the repair failed', run({ outcome: 'failed' }, ok)], ['the receipt shows no change', run({ afterDigest: sha256('worker-api state 1') }, ok)],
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
  const x = setup(scenario('bad release')), i = x.response.investigate(x.input()), { plan } = x.response.propose(i.id); x.response.published(i.id, { issue: 1 }); x.response.executed(i.id, x.carry(plan)); const good = x.values(0, 0, 0); x.wait(4); x.response.verify(i.id, { observations: good, unavailable: [] });
  assert.equal(x.response.investigate(x.input()).state, 'resolved'); x.wait(6); x.alerts.set('alert-2', { ...x.alerts.get('alert-1')!, ref: 'alert-2', at: T0 + 80 * MIN });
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
  const y = setup(scenario('failed rollback')), p2 = y.response.propose(y.response.investigate(y.input()).id).packet; y.github.failNext('fail'); await assert.rejects(y.publish(p2), code('UNKNOWN')); assert.equal(y.github.items.length, 0); await assert.rejects(y.publish(p2), code('UNKNOWN')); await assert.rejects(y.desk.absent(p2.marker, 'issue', 'incident-agent'), code('DENIED')); await y.desk.absent(p2.marker, 'issue', 'person:reviewer'); assert.equal((await y.publish(p2)).created, 1);
  // Two at the same moment, and nothing there yet.
  const z = setup(scenario('bad release')), p3 = z.response.propose(z.response.investigate(z.input()).id).packet; await Promise.all([z.publish(p3), z.publish(p3)]); assert.equal(z.github.items.length, 2);
  assert.equal(z.github.items.every((i) => i.title.includes(p3.marker)), true);
});

test('a remembered GitHub number is not proof of the current packet', async () => {
  const x = setup(scenario('bad release')), incident = x.response.investigate(x.input());
  const original = x.response.propose(incident.id).packet;
  assert.equal((await x.publish(original)).upToDate, true);
  x.wait(61);
  x.response.investigate(x.input());
  const updated = x.response.propose(incident.id).packet;
  assert.equal(updated.marker, original.marker);
  assert.notEqual(updated.digest, original.digest);

  x.github.hidden = new Set([1, 2]);
  assert.deepEqual(await x.publish(updated), { issue: 1, pull: 2, created: 0, upToDate: false });
  assert.equal(x.desk.shown(updated), null);

  x.github.hidden.clear();
  x.github.items[0]!.body = `The plan under review is ${updated.planRef}.`;
  x.github.items[1]!.body = `The plan under review is ${updated.planRef}.`;
  assert.equal((await x.publish(updated)).upToDate, false);
  assert.equal(x.desk.shown(updated), null);
});

test('distinct packets for the same incident do not share an in-flight publication', async () => {
  const x = setup(scenario('bad release')), incident = x.response.investigate(x.input());
  const original = x.response.propose(incident.id).packet;
  x.wait(61);
  x.response.investigate(x.input());
  const updated = x.response.propose(incident.id).packet;
  assert.equal(updated.marker, original.marker);
  assert.notEqual(updated.digest, original.digest);

  const first = x.publish(original);
  await assert.rejects(x.publish(updated), code('BUSY'));
  assert.equal((await first).upToDate, true);
  assert.deepEqual(await x.publish(updated), { issue: 1, pull: 2, created: 0, upToDate: false });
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
  x.response.executed(i.id, x.carry(plan)); const fast = x.values(0, 0, 0).map((o, n) => ({ ...o, at: x.now() + 1 + n })); x.wait(9);
  assert.equal(x.response.verify(i.id, { observations: fast, unavailable: [] }).state, 'unresolved'); assert.equal(x.response.log.at(-1)!.why, 'the values cover too short a time');

  const two = start(); two.x.alerts.set('alert-6', { ...two.a, ref: 'alert-6', resourceRef: 'worker-jobs' }); two.x.response.investigate(two.x.input('alert-6'));
  const p = two.x.response.propose(two.i.id).plan; two.x.response.published(two.i.id, { issue: 1 }); two.x.response.executed(two.i.id, two.x.carry(p));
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
  x.response.executed(i.id, x.carry(first.plan)); const good = x.values(0, 0, 0); x.wait(9); assert.equal(x.response.verify(i.id, { observations: good, unavailable: [] }).state, 'resolved');
  // Somebody brings the bad release back.
  x.live.set('worker-api', first.plan.stateDigest!); x.wait(1); x.alerts.set('alert-2', { ...x.alerts.get('alert-1')!, ref: 'alert-2', at: T0 + 80 * MIN }); x.response.investigate(x.input('alert-2')); const again = x.response.propose(i.id);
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

/** A bad release up to the published proposal. */
const proposed = (change: (x: ReturnType<typeof setup>) => void = () => {}, s = scenario('bad release'), foreign: Parameters<typeof setup>[1] = {}) => {
  const x = setup(s, foreign); change(x);
  const i = x.response.investigate(x.input()), { plan, packet } = x.response.propose(i.id); x.response.published(i.id, { issue: 1 });
  return { x, i, plan, packet };
};
const API = { environment: 'production' as const, resourceRef: 'worker-api' };
const event = (minute: number, over: Partial<Change> = {}): Change => ({ ...API, ref: `later-${minute}`, at: T0 + minute * MIN, kind: 'configuration', releaseRef: null, previousRef: 'config-1', beforeDigest: sha256('1'), afterDigest: sha256('2'), ...over });

test('a return is proposed only from the state that the blamed change left, and with no later change', () => {
  const ok = proposed(); assert.deepEqual([ok.plan.action, ok.plan.stateDigest, ok.plan.toDigest, ok.plan.changeRef], ['return-to-previous-release', ok.x.digest('worker-api', 1), ok.x.digest('worker-api', 0), 'change-1']);
  const other = proposed((x) => { x.live.set('worker-api', sha256('a deliberate setting')); });
  assert.deepEqual([other.plan.action, other.plan.escalation!.to, other.plan.toRef, other.packet.draftPr], ['none', 'service-owner', null, null]); assert.match(other.plan.escalation!.reason, /not the one that the blamed change explains/);
  // The live state looks the same, and still somebody touched it since. One at the same moment counts as well.
  for (const at of [22, 23, 50]) { const later = proposed(undefined, undefined, { changes: [event(at)] }); assert.equal(later.plan.action, 'none', `${at}`); if (at === 50) assert.match(later.plan.escalation!.reason, /changed again/); }
  for (const c of [event(21), event(50, { resourceRef: 'worker-jobs' }), event(50, { environment: 'development' })]) assert.equal(proposed(undefined, undefined, { changes: [c] }).plan.action, 'return-to-previous-release');
  // An old version is not published over a newer one either.
  const stale = scenario('stale Pages version'); assert.equal(proposed(undefined, stale).plan.action, 'publish-current-version'); assert.equal(proposed(undefined, stale, { changes: [event(50, { resourceRef: 'pages-site' })] }).plan.action, 'none');
});

test('a receipt moves nothing unless the state that is read back agrees with it and with the plan', () => {
  const made = proposed(); made.x.wait(5);
  for (const over of [{}, { afterDigest: sha256('nobody saw this') }]) assert.throws(() => made.x.response.executed(made.i.id, made.x.receipt(made.plan, over)), code('NOT_SEEN'));
  assert.throws(() => made.x.response.executed(made.i.id, made.x.receipt(made.plan, { targetRef: 'worker-jobs' })), code('INVALID_RECEIPT')); assert.equal(made.x.response.incidents[0]!.state, 'published');
  const verdict = (over: Partial<Receipt>, then: (x: typeof made.x) => void = () => {}) => { const { x, i, plan } = proposed(); x.response.executed(i.id, x.carry(plan, over)); then(x); const good = x.values(0, 0, 0); x.wait(4); return [x.response.verify(i.id, { observations: good, unavailable: [] }).state, x.response.log.at(-1)!.why]; };
  assert.equal(verdict({})[0], 'resolved');
  assert.deepEqual(verdict({ afterDigest: sha256('something else') }), ['unresolved', 'the live state is not the one that the plan leads to']);
  assert.deepEqual(verdict({}, (x) => { x.live.set('worker-api', x.digest('worker-api', 1)); }), ['unresolved', 'the live state is not the one in the receipt']);
  // After an escalation the receipt may name another resource, and that one is read.
  const s = scenario('D1 errors after a migration'), { x, i, plan } = proposed(undefined, s), at = { targetRef: 'd1-main', beforeDigest: sha256('claimed') };
  assert.throws(() => x.response.executed(i.id, x.receipt(plan, { ...at, targetRef: 'other-tenant-db' })), code('INVALID_RECEIPT'));
  x.response.executed(i.id, x.receipt(plan, { ...at, afterDigest: x.state('d1-main') })); const good = x.values(0, 0, 0); x.wait(4);
  assert.equal(x.response.verify(i.id, { observations: good, unavailable: [] }).state, 'unresolved'); assert.equal(x.response.log.at(-1)!.why, 'the live state is still the one from the evidence');
});

test('old evidence opens nothing, and nothing comes from the future', () => {
  const age = (ms: number, to: number, alertAt?: number) => { const x = setup(scenario('bad release')); x.wait(ms / MIN - 70); x.port.window = () => ({ from: T0 - 1, to: T0 + to }); if (alertAt !== undefined) x.alerts.set('alert-1', { ...x.alerts.get('alert-1')!, at: T0 + alertAt }); return x; };
  const alert = 35 * MIN, day = 23 * 60 * MIN;
  assert.equal(age(alert + MAX_ALERT_AGE, day).response.investigate({ alertRef: 'alert-1', windowRef: 'w', releaseRef: 'release-2' }).state, 'open');
  assert.throws(() => { const x = age(alert + MAX_ALERT_AGE + 1 * MIN, 23.9 * 60 * MIN); x.response.investigate(x.input()); }, code('STALE'));
  assert.throws(() => { const x = age(90 * MIN + MAX_EVIDENCE_AGE + MIN, 90 * MIN); x.response.investigate(x.input()); }, code('STALE'));
  assert.throws(() => { const x = age(200 * 24 * 60 * MIN, day); x.response.investigate(x.input()); }, code('STALE'));
  assert.throws(() => { const x = age(70 * MIN, 90 * MIN, 71 * MIN); x.response.investigate(x.input()); }, code('INVALID'));
  // The window is still open, and an entry dated later than now is not evidence.
  const x = setup(scenario('bad release'), { changes: [event(80)] }), i = x.response.investigate(x.input()); assert.doesNotMatch(JSON.stringify(i), /later-80/); assert.equal(x.response.propose(i.id).packet.reproduction.to, x.now());
  // The alert is young enough and the newest value is not.
  const y = age(40 * MIN + MAX_EVIDENCE_AGE + MIN, day), j = y.response.investigate(y.input()), { plan } = y.response.propose(j.id); assert.equal(plan.action, 'none'); assert.match(plan.escalation!.reason, /too old to act on/);
});

test('good values count only from after the repair was seen, and only while they are recent', () => {
  const { x, i, plan } = proposed(); x.wait(10); const early = x.values(0, 0, 0); x.wait(5);
  // The person says that it was done earlier than anybody could see it.
  x.response.executed(i.id, x.carry(plan, { at: x.now() - 6 * MIN }));
  const verify = (observations: Observation[]) => [x.response.verify(i.id, { observations, unavailable: [] }).state, x.response.log.at(-1)!.why];
  assert.deepEqual(verify(early), ['unresolved', 'too few values after the repair']);
  const good = x.values(0, 0, 0); x.wait(3 + MAX_PROOF_AGE / MIN + 1); const n = x.response.log.length; assert.equal(verify(good)[0], 'unresolved'); assert.equal(x.response.log.length, n);
  x.wait(-1); assert.equal(verify(good)[0], 'resolved');
  const old = proposed(); old.x.response.executed(old.i.id, old.x.carry(old.plan)); const month = old.x.values(0, 0, 0); old.x.wait(30 * 24 * 60);
  assert.equal(old.x.response.verify(old.i.id, { observations: month, unavailable: [] }).state, 'unresolved'); assert.equal(old.x.response.log.at(-1)!.why, 'the newest value is too old');
});

test('evidence about other resources, such as those of another tenant, is counted and used for nothing', () => {
  const foreign = {
    observations: [{ ...API, ref: 'foreign-value', resourceRef: 'tenant-b-worker', metric: 'error-rate' as const, at: T0 + 31 * MIN, value: 900, baseline: 1 }, { ...API, ref: 'foreign-jobs', resourceRef: 'worker-jobs', metric: 'cost' as const, at: T0 + 31 * MIN, value: 900, baseline: 1 }],
    logs: [{ ...API, ref: 'foreign-log', resourceRef: 'tenant-b-db', at: T0 + 30 * MIN, text: 'no such table: tenant_b_secret' }], changes: [event(28, { ref: 'foreign-change', resourceRef: 'tenant-b-worker' }), event(29, { ref: 'foreign-later', resourceRef: 'tenant-b-worker' })],
  };
  const plain = proposed(), mixed = proposed(undefined, undefined, foreign);
  assert.deepEqual([mixed.i.leftOut, plain.i.leftOut], [{ observations: 2, logs: 1, changes: 2 }, { observations: 0, logs: 0, changes: 0 }]);
  for (const k of ['timeline', 'logCodes', 'deltas', 'hypotheses', 'impacted', 'missing'] as const) assert.deepEqual(mixed.i[k], plain.i[k], k);
  assert.doesNotMatch(JSON.stringify([mixed.i, mixed.plan, mixed.packet]), /foreign|tenant/); assert.match(mixed.packet.issue.body, /about other resources: 2 values, 1 log lines, 2 changes/); assert.doesNotMatch(plain.packet.issue.body, /other resources/);
  // What the resource uses, and what uses it, still belongs to it.
  const near = proposed(undefined, undefined, { logs: [{ ...API, ref: 'near-1', resourceRef: 'queue-tasks', at: T0 + 26 * MIN, text: 'consumer failed' }, { ...API, ref: 'near-2', resourceRef: 'pages-site', at: T0 + 26 * MIN, text: 'x' }] });
  assert.deepEqual([near.i.logCodes, near.i.leftOut.logs], [{ 'worker-exception': 1, 'queue-consumer': 1, other: 1 }, 0]);
  // An alert about a resource that the project does not have looks like no alert at all.
  const x = setup(scenario('bad release')); x.alerts.set('alert-b', { ...x.alerts.get('alert-1')!, ref: 'alert-b', resourceRef: 'tenant-b-worker' }); assert.throws(() => x.response.investigate(x.input('alert-b')), code('NOT_FOUND'));
});

test('good values between a change and the fault speak against it', () => {
  const at = (minute: number, value: number, baseline: number | null = null): Observation => ({ ...API, ref: `between-${minute}`, metric: 'error-rate', at: T0 + minute * MIN, value, baseline }), top = (observations: Observation[]) => { const { i, plan } = proposed(undefined, undefined, { observations }), h = i.hypotheses.find((x) => x.cause === 'bad-release')!; return [h.confidence, h.contrary, plan.action]; };
  assert.deepEqual(top([at(23, 1)]), ['low', ['between-23'], 'none']);
  // On its way to the limit of 5, from a usual 1: more than half of the way is not good any more.
  assert.deepEqual(top([at(24, 3.1)]), ['high', [], 'return-to-previous-release']); assert.deepEqual(top([at(24, 3)])[0], 'low');
  const s = scenario('queue buildup after a configuration change'), q = proposed(undefined, s, { observations: [{ ...at(27, 10), resourceRef: 'queue-tasks', metric: 'queue-backlog' }] }); assert.deepEqual([q.i.hypotheses[0]!.confidence, q.plan.action], ['low', 'none']);
});
