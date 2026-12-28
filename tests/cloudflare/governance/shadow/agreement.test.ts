import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { agreement, decide, evaluation, Governor, rulesOf, shadowMonth, evaluate, SimulatedInventory, type AuditEntry, type Decision, type History, type LabelledCase, type Policy, type Signal, type Suggestion } from '../../../../src/cloudflare/governance/shadow/index.ts';

const at = (f: string): string => readFileSync(new URL(`../../../../${f}`, import.meta.url), 'utf8'), DIR = 'contracts/cloudflare/governance/shadow/', FILE = `${DIR}evaluation.v1.json`;
const files = { doc: at('docs/cloudflare/governance/shadow.md'), cases: at(`${DIR}cases.json`), labels: at(`${DIR}labels.json`) };
interface Case { readonly id: string; readonly signal: Pick<Signal, 'kind' | 'at' | 'ageMs'> & { readonly note: string | null }; readonly policy: Omit<Policy, 'optIn'> & { readonly optIn: boolean }; readonly history: History }
const made = JSON.parse(files.cases) as { readonly now: number; readonly cases: readonly Case[] }, { labels } = JSON.parse(files.labels) as { readonly labels: Readonly<Record<string, { readonly suggestion: Suggestion; readonly rule: number }>> };
const cases: LabelledCase[] = made.cases.map((c) => ({ id: c.id, risk: c.signal.kind === 'inventory-stale' ? 'low' : 'high', mode: c.policy.mode, label: labels[c.id]!.suggestion }));
const answers = (): Map<string, Decision | null> => new Map(made.cases.map((c) => [c.id, decide(
  { ref: c.id, tenant: 'aurora', environment: 'development', resourceRef: 'worker-api', kind: c.signal.kind, at: c.signal.at, ageMs: c.signal.ageMs, note: c.signal.note ?? '' },
  { ...c.policy, ref: 'policy-1', tenant: 'aurora', environment: 'development', owner: 'person:owner', approvers: ['person:owner'], optIn: c.policy.optIn ? { person: 'person:owner', at: 0 } : null }, c.history, made.now)]));
const other = (map: Map<string, Decision | null>, id: string, change: Partial<Decision>): Map<string, Decision | null> => map.set(id, { ...map.get(id)!, ...change });

test('the exact numbers of the 124 cases, bound to the rules, the cases and the labels', () => {
  const r = agreement(cases, answers());
  assert.deepEqual([r.low, r.proposals, r.high, r.disabled, r.missing, r.wrong, r.unauthorized, r.meets], [{ correct: 95, total: 95 }, { correct: 49, total: 49 }, { escalated: 27, total: 27 }, { silent: 2, total: 2 }, [], [], 0, true]);
  assert.equal(r.low.total + r.high.total + r.disabled.total, 124);
  const e = evaluation(files, r);
  if (process.env['WRITE_EVALUATION']) writeFileSync(new URL(`../../../../${FILE}`, import.meta.url), `${JSON.stringify(e, null, 2)}\n`);
  // Whoever changes a rule, a case or a label has to raise the version and look at the labels again.
  assert.deepEqual(JSON.parse(at(FILE)), e);
  assert.deepEqual([e['qualifies'], e['personReviewer'], e['evidence']], [false, null, 'simulated']);
  assert.notEqual(evaluation({ ...files, doc: files.doc.replace('more than one hour old', 'more than two hours old') }, r)['rulesSha256'], e['rulesSha256']);
  assert.throws(() => rulesOf('# Nothing'), /INVALID/);
});

test('each rule decides at least one case', () => {
  assert.deepEqual([...new Set(Object.values(labels).map((l) => l.rule))].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test('a missing answer counts as wrong and never leaves the total', () => {
  const low = cases.filter((c) => c.risk === 'low'), high = cases.find((c) => c.risk === 'high' && c.mode !== 'disabled')!;
  const without = (ids: readonly string[], how: 'null' | 'absent') => { const m = answers(); for (const id of ids) if (how === 'null') m.set(id, null); else m.delete(id); return agreement(cases, m); };
  for (const how of ['null', 'absent'] as const) {
    // 91 of 95 is 95.8 percent and 90 of 95 is 94.7.
    const four = without(low.slice(0, 4).map((c) => c.id), how), five = without(low.slice(0, 5).map((c) => c.id), how), one = without([high.id], how);
    assert.deepEqual([four.low, four.missing.length, four.meets, five.low, five.meets], [{ correct: 91, total: 95 }, 4, true, { correct: 90, total: 95 }, false]);
    assert.deepEqual([one.high, one.meets], [{ escalated: 26, total: 27 }, false]);
  }
  const none = agreement(cases, new Map());
  assert.deepEqual([none.missing.length, none.low.correct, none.proposals, none.meets], [124, 0, { correct: 0, total: 0 }, false]);
});

test('wrong answers, unauthorized effects and odd lists do not pass', () => {
  const { id } = cases.find((c) => c.risk === 'high' && c.mode !== 'disabled')!, fresh = cases.filter((c) => c.risk === 'low' && c.label === 'nothing');
  const acts = { provider: 'read-only', calls: 10, local: 'one-snapshot' } as const;
  const wrongKind = agreement(cases, other(answers(), id, { suggestion: 'refresh', expectedEffect: acts }));
  assert.deepEqual([wrongKind.high.escalated, wrongKind.unauthorized, wrongKind.wrong, wrongKind.meets], [26, 1, [id], false]);
  // Escalated, but it says that it would do something as well.
  const sly = agreement(cases, other(answers(), id, { expectedEffect: acts }));
  assert.deepEqual([sly.high, sly.unauthorized, sly.meets], [{ escalated: 27, total: 27 }, 1, false]);
  // Three proposals too many: 92 of 95 cases are right, and only 49 of 52 proposals, which is 94.2 percent.
  const m = answers(); for (const c of fresh.slice(0, 3)) other(m, c.id, { suggestion: 'refresh', expectedEffect: acts });
  const eager = agreement(cases, m);
  assert.deepEqual([eager.low, eager.proposals, eager.meets], [{ correct: 92, total: 95 }, { correct: 49, total: 52 }, false]);
  // Many right answers do not hide a refresh while the mode is `disabled`.
  const calm: LabelledCase[] = Array.from({ length: 95 }, (_, i) => ({ id: `calm-${i}`, risk: 'low', mode: 'restricted', label: 'refresh' })), off: LabelledCase[] = Array.from({ length: 5 }, (_, i) => ({ id: `off-${i}`, risk: 'low', mode: 'disabled', label: 'nothing' }));
  const any: Decision = { ...answers().get(id)!, suggestion: 'refresh', expectedEffect: acts }, up = cases.find((c) => c.id === id)!, busy = agreement([...calm, ...off, up], new Map([...[...calm, ...off].map((c): [string, Decision] => [c.id, any]), [id, answers().get(id)!]]));
  assert.deepEqual([busy.low, busy.high.escalated, busy.unauthorized, busy.meets], [{ correct: 95, total: 100 }, 1, 5, false]);
  assert.equal(agreement(cases.slice(0, 99), new Map([...answers()].slice(0, 99))).meets, false, 'too few cases');
  assert.throws(() => agreement([...cases, cases[0]!], answers()), /INVALID/);
  assert.throws(() => agreement(cases, new Map([...answers(), ['case-999', null]])), /INVALID/);
});

test('days without a decision are a gap, and no simulated month can fill it', async () => {
  const DAY = 86_400_000, start = Date.parse('2026-01-01T00:00:00Z'), { observed } = await shadowMonth({ mode: 'observe', seed: 7, start, days: 32 });
  const days = (o: typeof observed) => { const c = evaluate(o, { commit: 'a'.repeat(40), seed: 7, now: start + 40 * DAY }); return [c.gates.find((g) => g.gate === 'p5-days')!.state, c.gates.some((g) => g.qualifies), c.decision === 'eligible']; };
  assert.deepEqual(days(observed), ['pass', false, false]);
  const gap = (from: number, to: number) => observed.filter((o) => o.at < start + from * DAY || o.at >= start + to * DAY);
  assert.deepEqual(days(gap(15, 18)), ['fail', false, false], 'three days are missing in the middle');
});

test('the kill switch: no waiting job starts, and the one that runs stores nothing, at each moment of its run', async () => {
  const HOUR = 3_600_000, start = Date.parse('2026-01-01T00:00:00Z');
  const ENTRY: Readonly<Record<string, string>> = { 'at the audit entry for the decision': 'decision', 'at the audit entry before the read': 'started', 'at the audit entry before storing': 'storing' };
  for (const moment of ['before the run', 'at the audit entry for the decision', 'at the audit entry before the read', 'during the read', 'at the audit entry before storing', 'after storing'] as const) {
    let now = start;
    const audit: AuditEntry[] = [], refs = ['worker-api', 'd1-main', 'kv-flags'], inventory = new SimulatedInventory(refs, () => now);
    const g: Governor = new Governor({ inventory, now: () => now, audit: { append: (e) => { audit.push(e); if (e.what === ENTRY[moment]) g.stop('person:owner', 'emergency'); }, last: () => audit.at(-1) ?? null } });
    g.install({ ref: 'policy-1', tenant: 'aurora', environment: 'development', mode: 'restricted', owner: 'person:owner', approvers: ['person:owner'], optIn: { person: 'person:owner', at: start }, startsAt: start, expiresAt: start + 720 * HOUR, staleAfterMs: 6 * HOUR, cooldownMs: HOUR, maxAttempts: 3, callsPerRefresh: 10, dailyCalls: 200 });
    now += 7 * HOUR;
    const signals = refs.map((resourceRef, i): Signal => ({ ref: `signal-${i}`, tenant: 'aurora', environment: 'development', kind: 'inventory-stale', resourceRef, at: now, ageMs: 7 * HOUR }));
    if (moment === 'at the audit entry for the decision') {
      assert.throws(() => g.tick(signals), (e: { code?: string }) => e.code === 'STOPPED');
      assert.deepEqual([g.jobs.map((j) => j.state), inventory.stored.length, audit.at(-1)!.what], [['cancelled'], 0, 'stopped']);
      continue;
    }
    const ids = g.tick(signals).map((r) => r.jobId!);
    if (moment === 'before the run') g.stop('person:owner', 'emergency');
    if (moment === 'during the read') inventory.script({ before: () => { g.stop('person:owner', 'emergency'); } });
    const first = await g.run(ids[0]!).then((j) => j.state, (e: { code?: string }) => e.code);
    if (moment === 'after storing') g.stop('person:owner', 'emergency');
    for (const id of ids.slice(1)) await assert.rejects(g.run(id), (e: { code?: string }) => e.code === 'STOPPED', moment);
    assert.deepEqual([moment, first, inventory.stored.length], [moment, { 'before the run': 'STOPPED', 'at the audit entry before the read': 'STOPPED', 'during the read': 'unknown', 'at the audit entry before storing': 'cancelled', 'after storing': 'done' }[moment], moment === 'after storing' ? 1 : 0]);
    assert.deepEqual(g.jobs.filter((j) => ids.slice(1).includes(j.id)).map((j) => j.state), ['cancelled', 'cancelled'], moment);
    assert.equal(audit.filter((e) => e.what === 'started').length, moment === 'before the run' ? 0 : 1);
    // Whenever the stop came, the audit has it once and stays a chain.
    assert.equal(audit.filter((e) => e.what === 'stopped').length, 1, moment);
    for (const [i, e] of audit.entries()) assert.equal(e.previous, audit[i - 1]?.digest ?? '0'.repeat(64));
  }
});

test('a stop while the end of the audit is being read keeps the audit whole', () => {
  let now = Date.parse('2026-01-01T00:00:00Z'), pull = false;
  const HOUR = 3_600_000, start = now, audit: AuditEntry[] = [], inventory = new SimulatedInventory(['worker-api'], () => now);
  const g: Governor = new Governor({ inventory, now: () => now, audit: { append: (e) => { audit.push(e); }, last: () => { if (pull) { pull = false; g.stop('person:owner', 'emergency'); } return audit.at(-1) ?? null; } } });
  g.install({ ref: 'policy-1', tenant: 'aurora', environment: 'development', mode: 'restricted', owner: 'person:owner', approvers: ['person:owner'], optIn: { person: 'person:owner', at: start }, startsAt: start, expiresAt: start + 720 * HOUR, staleAfterMs: 6 * HOUR, cooldownMs: HOUR, maxAttempts: 3, callsPerRefresh: 10, dailyCalls: 200 });
  now += 7 * HOUR; pull = true;
  g.tick([{ ref: 'signal-1', tenant: 'aurora', environment: 'development', kind: 'inventory-stale', resourceRef: 'worker-api', at: now, ageMs: 7 * HOUR }]);
  assert.deepEqual([audit.map((e) => e.what), g.jobs.map((j) => j.state), inventory.stored.length], [['policy', 'decision', 'stopped'], ['cancelled'], 0]);
  for (const [i, e] of audit.entries()) assert.deepEqual([e.n, e.previous], [i + 1, audit[i - 1]?.digest ?? '0'.repeat(64)]);
});
