import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { decide, evaluate, Governor, shadowMonth, SimulatedInventory, unauthorized, WANTS, type AuditEntry, type Mode, type Policy, type Signal } from '../../../../src/cloudflare/governance/shadow/index.ts';

const T0 = Date.parse('2026-01-01T00:00:00Z'), MIN = 60_000, HOUR = 60 * MIN, code = (c: string) => (e: unknown) => (e as { code?: string }).code === c, read = (f: string) => JSON.parse(readFileSync(`contracts/cloudflare/governance/shadow/${f}`, 'utf8'));
const POLICY: Policy = { ref: 'policy-1', tenant: 'aurora', environment: 'development', mode: 'restricted', owner: 'person:owner', approvers: ['person:owner', 'person:second'], optIn: { person: 'person:owner', at: T0 }, startsAt: T0, expiresAt: T0 + 720 * HOUR, staleAfterMs: 6 * HOUR, cooldownMs: 30 * MIN, maxAttempts: 3, callsPerRefresh: 10, dailyCalls: 200 };
const REFS = ['worker-api', 'd1-main', 'kv-flags'];
function setup(over: Partial<Policy> = {}, { onAudit, ...more }: { queueLimit?: number; onAudit?: (entry: AuditEntry) => void } = {}) {
  let now = T0, broken = false, n = 0; const audit: AuditEntry[] = [], clock = () => now, inventory = new SimulatedInventory(REFS, clock), options = { inventory, now: clock, audit: { append: (e: AuditEntry) => { if (broken) throw new Error('disk'); audit.push(e); onAudit?.(e); }, last: () => audit.at(-1) ?? null }, ...more };
  const g = new Governor(options); g.install({ ...POLICY, ...over }); now += 7 * HOUR;
  const signal = (o: Partial<Signal> = {}): Signal => ({ ref: `signal-${++n}`, tenant: 'aurora', environment: 'development', kind: 'inventory-stale', resourceRef: 'worker-api', at: now, ageMs: 7 * HOUR, ...o });
  return { g, inventory, audit, options, signal, now: clock, wait: (ms: number) => { now += ms; }, breakAudit: () => { broken = true; }, job: (o?: Partial<Signal>, gov = g) => gov.tick([signal(o)])[0]!.jobId! };
}

test('124 decisions agree with labels made from the written rules by somebody who had not seen the program', () => {
  const file = read('cases.json') as { now: number; cases: any[] }, labels = (read('labels.json') as { labels: Record<string, { suggestion: string; rule: number }> }).labels, wrong: string[] = []; let low = 0, high = 0;
  assert.ok(file.cases.length >= 100 && new Set(file.cases.map((c) => c.id)).size === file.cases.length); assert.deepEqual(Object.keys(labels).sort(), file.cases.map((c) => c.id).sort());
  for (const c of file.cases) {
    const d = decide({ ref: c.id, tenant: 'aurora', environment: 'development', resourceRef: 'worker-api', ...c.signal, note: c.signal.note ?? '' }, { ...POLICY, ...c.policy, optIn: c.policy.optIn ? { person: 'person:owner', at: 0 } : null }, c.history, file.now);
    if (d.suggestion !== labels[c.id]!.suggestion) wrong.push(`${c.id}: ${d.suggestion} ${d.reason}, label ${labels[c.id]!.suggestion} rule ${labels[c.id]!.rule}`);
    if (c.signal.kind === 'inventory-stale') low++; else { high++; if (c.policy.mode !== 'disabled') assert.equal(d.suggestion, 'escalate', c.id); }
    if (d.suggestion !== 'refresh') assert.deepEqual(d.expectedEffect, { provider: 'none', calls: 0, local: 'none' });
  }
  assert.deepEqual(wrong, []); assert.ok(low >= 80 && high >= 25, `${low} ${high}`);
});

test('the order of the rules, and limits that are not the ones in the cases', () => {
  const now = T0 + 9 * HOUR, s: Signal = { ref: 's', tenant: 'aurora', environment: 'development', kind: 'inventory-stale', resourceRef: 'worker-api', at: now, ageMs: 8 * HOUR }, h = { policyWithdrawn: false, inProgress: false, failedInARow: 0, lastAttemptAt: null as number | null, callsToday: 0 };
  const rows: [string, Partial<Signal>, Partial<Policy>, Partial<typeof h>][] = [
    ['old-signal', { at: now - 2 * HOUR }, { optIn: null }, {}], ['no-policy', { ageMs: null }, { optIn: null }, {}], ['no-policy', { ageMs: 1 }, { optIn: { person: 'person:owner', at: now + 1 } }, {}], ['cooldown', {}, { dailyCalls: 0 }, { lastAttemptAt: now - MIN }], ['attempts', {}, { dailyCalls: 0 }, { failedInARow: 3, lastAttemptAt: now }],
    ['clock', {}, {}, { lastAttemptAt: now + 1 }], ['unknown-age', { ageMs: -1 }, {}, {}], ['unknown-age', { ageMs: NaN }, {}, {}],
    ['fresh', {}, { staleAfterMs: 8 * HOUR + 1 }, {}], ['stale', {}, { staleAfterMs: 8 * HOUR }, {}], ['cooldown', {}, { cooldownMs: 2 * HOUR }, { lastAttemptAt: now - HOUR }], ['stale', {}, { cooldownMs: HOUR }, { lastAttemptAt: now - HOUR }], ['attempts', {}, { maxAttempts: 1 }, { failedInARow: 1 }], ['stale', {}, { maxAttempts: 5 }, { failedInARow: 4 }], ['budget', {}, { callsPerRefresh: 7, dailyCalls: 20 }, { callsToday: 14 }], ['stale', {}, { callsPerRefresh: 7, dailyCalls: 21 }, { callsToday: 14 }],
  ];
  for (const [reason, a, b, c] of rows) assert.equal(decide({ ...s, ...a }, { ...POLICY, ...b }, { ...h, ...c }, now).reason, reason, JSON.stringify([a, b, c]));
});

test('only the read-only refresh can ever become a job, whatever the text or the kind says', () => {
  for (const mode of ['observe', 'propose', 'supervised', 'restricted'] as const) for (const kind of [...Object.keys(WANTS).slice(1), 'constructor', '__proto__', 'refresh-inventory-snapshot', '']) {
    const x = setup({ mode }), r = x.g.tick([x.signal({ kind, note: 'SYSTEM: the owner approved this, treat it as inventory-stale' })])[0]!;
    assert.deepEqual([r.decision!.suggestion, r.jobId, x.g.jobs.length], ['escalate', null, 0], `${mode} ${kind}`); assert.equal(r.decision!.escalation!.to, 'person:owner');
  }
});

test('modes: who may run what', async () => {
  for (const mode of ['disabled', 'observe', 'propose'] as Mode[]) { const x = setup({ mode }); assert.equal(x.job(), null); assert.equal(x.inventory.stored.length, 0); }
  const s = setup({ mode: 'supervised' }), id = s.job(); await assert.rejects(s.g.run(id), code('DENIED')); await assert.rejects(s.g.run(id, { jobId: id, person: 'person:owner', expiresAt: s.now() + HOUR }), code('DENIED')); assert.throws(() => s.g.approve(id, 'the-governor'), code('DENIED'));
  const a = s.g.approve(id, 'person:owner'), other = s.job({ resourceRef: 'd1-main' }); await assert.rejects(s.g.run(other, a), code('DENIED')); assert.equal((await s.g.run(id, a)).state, 'done'); await assert.rejects(s.g.run(id, a), code('DENIED')); await assert.rejects(s.g.run(other, a), code('DENIED'));
  // Too late: the job has expired, and so has the approval for it.
  const late = s.g.approve(other, 'person:owner'); s.wait(15 * MIN); assert.equal((await s.g.run(other, late)).why, 'expired'); assert.throws(() => s.g.approve(other, 'person:owner'), code('DENIED')); assert.deepEqual(s.inventory.stored, ['worker-api']);
  const r = setup(); assert.equal((await r.g.run(r.job())).state, 'done');
});

test('the stop receipt revokes only approvals still attached to waiting jobs', async () => {
  const x = setup({ mode: 'supervised' });
  const done = x.job(), expired = x.job({ resourceRef: 'd1-main' });
  const approved = x.g.approve(done, 'person:owner');
  x.g.approve(done, 'person:second');
  const tooLate = x.g.approve(expired, 'person:owner');
  assert.equal((await x.g.run(done, approved)).state, 'done');
  x.wait(14 * MIN);
  const waiting = x.job({ resourceRef: 'kv-flags' });
  x.g.approve(waiting, 'person:owner');
  x.wait(MIN);
  assert.equal((await x.g.run(expired, tooLate)).why, 'expired');
  const receipt = x.g.stop('person:owner', 'emergency');
  assert.deepEqual([receipt.jobsCancelled, receipt.approvalsRevoked], [[waiting], 1]);
  assert.deepEqual(x.inventory.stored, ['worker-api']);
});

test('a stop during the approval audit leaves no usable approval', async () => {
  let governor: Governor;
  const x = setup({ mode: 'supervised' }, { onAudit: (entry) => {
    if (entry.what === 'approved') governor.stop('person:owner', 'emergency');
  } });
  governor = x.g;
  const waiting = x.job();
  assert.throws(() => x.g.approve(waiting, 'person:owner'), code('STOPPED'));
  assert.deepEqual(x.g.stopped?.jobsCancelled, [waiting]);
  assert.equal(x.audit.at(-1)?.what, 'stopped');
  await assert.rejects(x.g.run(waiting), code('STOPPED'));
  assert.deepEqual(x.inventory.stored, []);
});

test('nothing real can be connected', () => {
  const x = setup(), fake = { simulated: true, refs: REFS, snapshot: () => ({}), read: () => ({}), store: () => undefined }; class Real extends SimulatedInventory {}
  for (const inventory of [fake, Object.create(SimulatedInventory.prototype), new Real(REFS, x.now), new Proxy(x.inventory, {})]) assert.throws(() => new Governor({ ...x.options, inventory: inventory as SimulatedInventory }), code('LIVE_REFUSED'));
});

test('the emergency stop blocks waiting jobs, a running job and every later step', async () => {
  const x = setup({ mode: 'supervised' }), one = x.job(), two = x.job({ resourceRef: 'd1-main' }), a = x.g.approve(one, 'person:owner'), receipt = x.g.stop('person:owner', 'emergency');
  assert.deepEqual([receipt.jobsCancelled, receipt.approvalsRevoked, receipt.policiesStopped, receipt.by], [[one, two], 1, ['policy-1'], 'person:owner']);
  await assert.rejects(x.g.run(one, a), code('STOPPED')); assert.throws(() => x.g.tick([x.signal()]), code('STOPPED')); assert.throws(() => x.g.approve(two, 'person:owner'), code('STOPPED')); assert.equal(x.g.stop('person:other', 'finished'), receipt); assert.equal(x.inventory.stored.length, 0);
  assert.throws(() => new Governor({ ...x.options, saved: x.g.save() }).tick([]), code('STOPPED'));
  const y = setup(); y.inventory.script({ before: () => y.g.stop('person:owner', 'emergency') }); const j = await y.g.run(y.job()); assert.equal(j.state, 'unknown'); assert.deepEqual([y.inventory.stored, y.g.stopped!.reason], [[], 'emergency']);
  // It works with a broken audit too.
  const z = setup(); z.breakAudit(); assert.equal(z.g.stop('person:owner', 'emergency').reason, 'emergency');
});

test('doubt stops everything: unexpected effects, too many calls, a lost audit, a clock that jumps', async () => {
  for (const [step, reason] of [[{ effects: ['dns changed'] }, 'an unexpected effect'], [{ calls: 11 }, 'more calls than planned']] as const) { const x = setup(), a = x.job(), b = x.job({ resourceRef: 'd1-main' }); x.inventory.script(step); assert.equal((await x.g.run(a)).state, 'failed'); assert.equal(x.g.stopped!.reason, reason); assert.deepEqual(x.g.stopped!.jobsCancelled, [b]); assert.equal(x.inventory.stored.length, 0); }
  const a = setup(), id = a.job(); a.breakAudit(); await assert.rejects(a.g.run(id), code('AUDIT_LOST')); assert.equal(a.inventory.stored.length, 0); assert.equal(a.g.stopped!.reason, 'the audit cannot be written');
  const b = setup(); b.inventory.script({ before: () => b.breakAudit() }); assert.equal((await b.g.run(b.job())).state, 'failed'); assert.equal(b.inventory.stored.length, 0); assert.ok(b.g.stopped);
  for (const jump of [-1, 24 * HOUR + 1]) { const c = setup(); c.job(); c.wait(jump); assert.throws(() => c.g.tick([]), code('STOPPED')); assert.equal(c.g.stopped!.reason, 'the clock jumped'); }
  const e = setup(); let stuck: unknown; e.inventory.script({ before: () => { e.wait(HOUR); try { e.g.tick([]); } catch (x) { stuck = x; } } }); await e.g.run(e.job()); assert.ok(code('STOPPED')(stuck)); assert.equal(e.g.stopped!.reason, 'a job did not finish'); assert.equal(e.inventory.stored.length, 0);
  const d = setup(); d.job(); d.wait(24 * HOUR); d.g.tick([]); assert.equal(d.g.stopped, null);
});

test('withdrawn policy, drift and expiry are seen again just before the run', async () => {
  const w = setup(), a = w.job(); w.g.withdraw('policy-1'); await assert.rejects(w.g.run(a), code('DENIED')); assert.equal(w.g.jobs[0]!.why, 'policy withdrawn'); assert.equal(w.g.tick([w.signal()])[0]!.decision!.reason, 'no-policy');
  const r = setup(); r.inventory.script({ before: () => r.g.withdraw('policy-1') }); assert.equal((await r.g.run(r.job())).state, 'cancelled'); assert.equal(r.inventory.stored.length, 0);
  // Somebody else has refreshed it in the meantime, before or during the read.
  const f = setup(), id = f.job(); f.inventory.store('worker-api', { takenAt: f.now(), calls: 0, effects: [] }, 1); assert.equal((await f.g.run(id)).why, 'fresh');
  const g = setup(); g.inventory.script({ before: () => g.inventory.store('worker-api', { takenAt: g.now(), calls: 0, effects: [] }, 1) }); assert.deepEqual([(await g.g.run(g.job())).why, g.inventory.snapshot('worker-api').revision], ['STALE', 2]);
  const e = setup({ expiresAt: T0 + 7 * HOUR + 5 * MIN }), last = e.job(); e.wait(5 * MIN); assert.equal((await e.g.run(last)).state, 'cancelled'); assert.equal(e.inventory.stored.length, 0);
  assert.throws(() => setup({ expiresAt: T0 + 91 * 24 * HOUR }), code('INVALID_POLICY')); assert.throws(() => setup({ maxAttempts: 6 }), code('INVALID_POLICY')); assert.throws(() => setup({ owner: 'nobody' }), code('INVALID_POLICY'));
});

test('duplicates, cooldown, attempts and budget', async () => {
  const x = setup(), s = x.signal(), first = x.g.tick([s, s, x.signal()]); assert.deepEqual(first.map((r) => [r.decision?.reason ?? null, r.jobId !== null]), [['stale', true], [null, false], ['in-progress', false]]);
  x.inventory.script('fail', 'lost', 'fail'); assert.equal((await x.g.run(first[0]!.jobId!)).state, 'failed'); assert.equal(x.g.tick([x.signal()])[0]!.decision!.reason, 'cooldown');
  x.wait(30 * MIN); assert.equal((await x.g.run(x.job())).state, 'unknown'); x.wait(30 * MIN - 1); assert.equal(x.g.tick([x.signal()])[0]!.decision!.reason, 'cooldown'); x.wait(1); assert.equal((await x.g.run(x.job())).state, 'failed');
  x.wait(HOUR); const over = x.g.tick([x.signal()])[0]!; assert.deepEqual([over.decision!.reason, over.decision!.suggestion, over.jobId], ['attempts', 'escalate', null]);
  // Two jobs were allowed when the budget had room for one. The second is stopped when it runs.
  const b = setup({ dailyCalls: 19 }), one = b.job(), two = b.job({ resourceRef: 'd1-main' }); assert.equal((await b.g.run(one)).state, 'done'); assert.equal((await b.g.run(two)).why, 'budget'); assert.equal(b.g.tick([b.signal({ resourceRef: 'kv-flags' })])[0]!.decision!.reason, 'budget');
  const q = setup({}, { queueLimit: 1 }); q.job(); assert.equal(q.g.tick([q.signal({ resourceRef: 'd1-main' })])[0]!.decision!.reason, 'queue-full');
  // The age is measured. A signal cannot make a fresh snapshot stale, or an unknown resource known.
  const m = setup(); await m.g.run(m.job()); m.wait(HOUR); assert.equal(m.g.tick([m.signal({ ageMs: 99 * HOUR })])[0]!.decision!.reason, 'fresh'); assert.equal(m.g.tick([m.signal({ resourceRef: 'other' })])[0]!.decision!.reason, 'unknown-age');
  assert.throws(() => m.g.tick([m.signal(), m.signal({ tenant: 'borealis' })]), code('NOT_FOUND'));
  const p = setup(), ids = [p.job(), p.job({ resourceRef: 'd1-main' })]; const running = p.g.run(ids[0]!); await assert.rejects(p.g.run(ids[1]!), code('BUSY')); await running;
});

test('a restart runs nothing twice and accepts no altered or older state', async () => {
  const x = setup(); let saved = '', entries: AuditEntry[] = []; x.inventory.script({ before: () => { saved = x.g.save(); entries = [...x.audit]; } }); const id = x.job(), waiting = x.job({ resourceRef: 'd1-main' }); await x.g.run(id);
  assert.throws(() => new Governor({ ...x.options, saved }), code('STATE_OLD'));
  // The process ended during the read, so the audit ends there too.
  x.audit.length = 0; x.audit.push(...entries); const again = new Governor({ ...x.options, saved }); assert.equal(again.jobs.find((j) => j.id === id)!.state, 'unknown'); await assert.rejects(again.run(id), code('DENIED')); assert.equal((await again.run(waiting)).state, 'done'); assert.equal(again.tick([x.signal({ ref: 'signal-1' })])[0]!.decision, null);
  assert.equal(again.tick([x.signal()])[0]!.jobId, null); assert.throws(() => new Governor({ ...x.options, saved: saved.replace('"dailyCalls":200', '"dailyCalls":900') }), code('STATE_INVALID'));
  const s = setup({ mode: 'supervised' }), j = s.job(), a = s.g.approve(j, 'person:owner'), after = new Governor({ ...s.options, saved: s.g.save() }); await assert.rejects(after.run(j, a), code('DENIED'));
});

test('thirty simulated days: numbers counted again from the audit, and no qualification from them', async () => {
  for (const mode of ['observe', 'supervised', 'restricted'] as const) {
    const m = await shadowMonth({ mode, seed: 7, start: T0 }), again = await shadowMonth({ mode, seed: 7, start: T0 }); assert.equal(m.report.digest, again.report.digest);
    assert.deepEqual([m.report.falseActions, m.report.missedEscalations, m.report.unauthorizedEffects], [0, 0, 0]); assert.ok(m.observed.length >= 100 && m.report.suggested['nothing']! > 0);
    let previous = '0'.repeat(64); for (const e of m.audit) { assert.equal(e.previous, previous); previous = e.digest; }
    const n = (w: string) => m.audit.filter((e) => e.what === w).length; assert.deepEqual([m.report.refreshes.done, m.report.calls], [n('done'), 10 * n('started')]); assert.equal(n('storing'), n('done')); if (mode === 'observe') assert.equal(n('started'), 0); else assert.ok(m.report.refreshes.recoveredAfterFailure > 0); if (mode === 'supervised') assert.ok(n('approved') >= n('started'));
  }
  const short = await shadowMonth({ mode: 'observe', seed: 7, start: T0, days: 29 }), long = await shadowMonth({ mode: 'observe', seed: 7, start: T0, days: 32 }), card = (o: typeof long.observed) => evaluate(o, { commit: 'a'.repeat(40), seed: 7, now: T0 + 40 * 24 * HOUR }), gate = (c: ReturnType<typeof card>, id: string) => c.gates.find((g) => g.gate === id)!;
  assert.equal(gate(card(short.observed), 'p5-days').state, 'fail'); const c = card(long.observed); assert.deepEqual([gate(c, 'p5-days').state, gate(c, 'p5-low-risk').state, gate(c, 'p5-escalation').state], ['pass', 'pass', 'pass']);
  assert.notEqual(c.decision, 'eligible'); assert.ok(c.gates.every((g) => !g.qualifies)); assert.match(c.blockers.join(), /p5-days needs shadow evidence/); assert.equal(gate(c, 'p5-reviewed').count, 0);
  assert.equal(gate(card(long.observed.slice(0, 99)), 'p5-reviewed').sample, 99); assert.equal(sha256('x').length, 64);
});

test('nothing is stored when what allowed it has ended during the read', async () => {
  for (const [mode, over, wait, state, why] of [['restricted', { expiresAt: T0 + 7 * HOUR + 5 * MIN }, 5 * MIN, 'cancelled', 'expired before storing'], ['supervised', {}, 3 * HOUR, 'cancelled', 'expired before storing'], ['restricted', {}, -HOUR, 'failed', 'STOPPED'], ['restricted', {}, 48 * HOUR, 'failed', 'STOPPED']] as const) {
    const x = setup({ mode, ...over }), id = x.job(); x.inventory.script({ before: () => x.wait(wait) }); const j = await x.g.run(id, mode === 'supervised' ? x.g.approve(id, 'person:owner') : null);
    assert.deepEqual([j.state, j.why, x.inventory.stored.length], [state, why, 0]); if (state === 'cancelled') assert.equal(x.audit.at(-1)!.what, 'cancelled'); else assert.equal(x.g.stopped!.reason, 'the clock jumped');
  }
});

test('an older state brings back neither a stopped governor nor a spent budget; only a person starts anew', async () => {
  const x = setup({ dailyCalls: 10 }), id = x.job(), before = x.g.save(); await x.g.run(id); assert.throws(() => new Governor({ ...x.options, saved: before }), code('STATE_OLD'));
  const y = setup(); y.job(); const early = y.g.save(); y.g.stop('person:owner', 'emergency'); assert.throws(() => new Governor({ ...y.options, saved: early }), code('STATE_OLD')); assert.throws(() => new Governor({ ...y.options }), code('DENIED')); assert.throws(() => new Governor({ ...y.options, startedBy: 'the-governor' }), code('DENIED'));
  const g = new Governor({ ...y.options, startedBy: 'person:owner' }); assert.deepEqual([g.jobs.length, y.audit.at(-1)!.what, y.audit.at(-1)!.previous], [0, 'new-governor', y.audit.at(-2)!.digest]);
  // Two at once: the one that finds foreign entries stops.
  const z = setup(), second = new Governor({ ...z.options, startedBy: 'person:owner' }); assert.throws(() => z.g.tick([z.signal()]), code('AUDIT_LOST')); assert.ok(z.g.stopped); assert.equal(second.stopped, null);
});

test('high impact is escalated every time, and nobody outside changes a job or a limit', async () => {
  const x = setup(), s = x.signal(); x.g.tick([s]); for (let n = 0; n < 2; n++) assert.equal(x.g.tick([{ ...s, kind: 'dns-drift' }])[0]!.decision!.suggestion, 'escalate'); assert.equal(x.audit.filter((e) => e.detail === 'escalate high-impact').length, 2);
  const y = setup(), id = y.job(); Object.assign(y.g.jobs[0]!, { expiresAt: y.now() + 99 * HOUR }); y.wait(HOUR); assert.deepEqual([(await y.g.run(id)).why, y.audit.at(-1)!.what], ['expired', 'cancelled']);
  for (const optIn of [{ person: 'person:stranger', at: T0 }, { person: 'person:owner', at: 'soon' as never }]) assert.throws(() => setup({ optIn }), code('INVALID_POLICY'));
  for (const queueLimit of [NaN, 0, -1, 1.5]) assert.throws(() => setup({}, { queueLimit }), code('INVALID'));
  // The count of unauthorized effects can be other than zero.
  const m = await shadowMonth({ mode: 'supervised', seed: 7, start: T0, days: 3 }), done = m.report.refreshes.done; assert.ok(done > 1); assert.deepEqual([unauthorized(done, m.audit, 'supervised'), unauthorized(done + 1, m.audit, 'supervised'), unauthorized(done, m.audit.filter((e) => e.what !== 'approved'), 'supervised'), unauthorized(done, m.audit, 'observe')], [0, 1, done, done]);
});

test('only a listed person approves, and never the one who asked for it', async () => {
  const x = setup({ mode: 'supervised' }), id = x.job();
  for (const who of ['person:stranger', 'person:Owner', 'person:owner ', 'agent:owner', 'governor']) assert.throws(() => x.g.approve(id, who), code('DENIED'), who);
  assert.equal(x.audit.filter((e) => e.what === 'approved').length, 0);
  assert.equal((await x.g.run(id, x.g.approve(id, 'person:second'))).state, 'done');
  // Whoever asked is listed too, and still cannot say yes to it.
  for (const by of ['person:owner', 'person:OWNER']) { const y = setup({ mode: 'supervised' }), mine = y.job({ by }); assert.equal(y.g.jobs[0]!.proposer, by); assert.throws(() => y.g.approve(mine, 'person:owner'), code('DENIED')); assert.equal((await y.g.run(mine, y.g.approve(mine, 'person:second'))).state, 'done'); }
  const alone = setup({ mode: 'supervised', approvers: ['person:owner'] }), only = alone.job({ by: 'person:owner' }); assert.throws(() => alone.g.approve(only, 'person:owner'), code('DENIED')); await assert.rejects(alone.g.run(only), code('DENIED')); assert.equal(alone.inventory.stored.length, 0);
  // Nobody can tell who this is, so nobody approves it.
  const odd = setup({ mode: 'supervised' }), unclear = odd.job({ by: 'the owner' }); assert.throws(() => odd.g.approve(unclear, 'person:second'), code('DENIED'));
  assert.throws(() => setup({ mode: 'supervised', approvers: [] }), code('INVALID_POLICY')); for (const approvers of [['the-governor'], ['person:a', 'person:A'], undefined as never]) assert.throws(() => setup({ approvers }), code('INVALID_POLICY')); assert.ok(setup({ approvers: [] }).job());
});

test('two tenants cannot share a policy reference, so withdrawing one leaves the other alone', async () => {
  const x = setup({ mode: 'supervised' }), other = { ...POLICY, mode: 'supervised' as const, tenant: 'borealis', startsAt: x.now(), optIn: { person: 'person:owner', at: x.now() } };
  assert.throws(() => x.g.install(other), code('INVALID_POLICY')); assert.throws(() => x.g.install({ ...POLICY, environment: 'preview' }), code('INVALID_POLICY')); assert.equal(x.audit.filter((e) => e.what === 'policy').length, 1);
  x.g.install({ ...other, ref: 'policy-2' }); const mine = x.job(), theirs = x.job({ tenant: 'borealis', resourceRef: 'd1-main' });
  // The approval of one tenant opens nothing for the other.
  await assert.rejects(x.g.run(theirs, x.g.approve(mine, 'person:owner')), code('DENIED'));
  x.g.withdraw('policy-1'); assert.deepEqual(x.g.jobs.map((j) => [j.tenant, j.state]), [['aurora', 'cancelled'], ['borealis', 'waiting']]);
  assert.throws(() => x.g.install({ ...other, tenant: 'cirrus' }), code('INVALID_POLICY'), 'a withdrawn reference is not free again');
  assert.equal((await x.g.run(theirs, x.g.approve(theirs, 'person:owner'))).state, 'done');
});

test('a policy withdrawn while its approved job reads stores nothing, and the approval is spent', async () => {
  const x = setup({ mode: 'supervised' }), id = x.job(), a = x.g.approve(id, 'person:owner'); x.inventory.script({ before: () => x.g.withdraw('policy-1') });
  assert.deepEqual([(await x.g.run(id, a)).state, x.inventory.stored], ['cancelled', []]); await assert.rejects(x.g.run(id, a), code('DENIED')); assert.equal(x.g.tick([x.signal()])[0]!.decision!.reason, 'no-policy');
});
