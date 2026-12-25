import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkLocals, JOB_CHECKS, LOCAL_CHECKS, LOCALS, present, type Tamper } from './locals.ts';

const skip = present ? false : 'needs the branches of #92, #93, #94 and #100';

test('jobs, usage and health answer what was worked out by hand, to those who may ask, and send nothing', { skip }, async () => {
  const rows = await checkLocals();
  assert.deepEqual(rows.filter((r) => r.problems.length), []);
  assert.equal(rows.length, Object.keys(LOCALS).length * LOCAL_CHECKS.length + JOB_CHECKS.length);
});

const answer = (change: (r: any, e: any) => any): Tamper => ({ read: (send) => async (e, s, x) => { const r = await send(e, s, x); return r.data ? change(structuredClone(r), e) : r; } });
const DEFECTS: Readonly<Record<string, readonly [Tamper, string]>> = {
  'usage of everybody on the account': [{ meters: (m) => m.map((x) => ({ ...x, resourceRef: 'own' })) }, 'usage.inspect/usage success'],
  'the whole price instead of our part': [answer((r, e) => { if (e.input.kind === 'estimate') { r.data.amount = '3.0000'; r.data.lines[0].amount = '3.0000'; } return r; }), 'usage.inspect/estimate success'],
  'the bill of someone else': [answer((r) => { r.data.lines.push({ ...r.data.lines[0], amount: '7.13' }); return r; }), 'usage.inspect/history success'],
  'an estimate that calls itself billed': [answer((r) => { r.data.basis = 'billed'; return r; }), 'usage.inspect/estimate success'],
  'a jump that nobody hears of': [answer((r) => { r.data.alerts = r.data.alerts.map((a: any) => ({ signal: a.signal, metric: a.metric, state: 'usual' })); return r; }), 'usage.inspect/anomaly success'],
  'a guess that is called verified': [answer((r) => { for (const c of r.data.possibleCauses) c.level = 'verified'; return r; }), 'health.inspect/default success'],
  'failing and called healthy': [answer((r) => { for (const c of r.data.componentStates) c.state = 'healthy'; return r; }), 'health.inspect/default success'],
  'an unreadable source gives zero': [{ read: (send) => async (e, s, x) => { const r = await send(e, s, x); if (r.data) return r; const { error: _, ...rest } = r; return { ...rest, status: 'ok', data: { kind: 'usage', period: e.input.window, basis: 'measured', coverage: 'complete', attribution: 'none', hasUnallocated: false, bound: 'exact', unknownLines: 0, lines: [], alerts: [] } }; } }, 'usage.inspect/usage source cannot be read'],
  'the text of an error comes out': [{ result: (r) => (r.status === 'failed' ? { ...r, note: 'cannot read canary-7c1d-do-not-show' } : r) }, 'usage.inspect/usage source breaks'],
  'an approval never ends': [{ world: (w) => { w.clock.advance = () => {}; } }, 'usage.inspect/usage approval ran out'],
  'any question is approved': [{ world: (w) => { const real = w.p.approve.bind(w.p); w.p.approve = (s: any, a: any) => { for (const k of ['usage', 'history', 'estimate', 'anomaly']) real(s, { ...a, operation: `usage.inspect/${k}` }); }; } }, 'usage.inspect/estimate approval for something else'],
  'a job is carried out twice': [{ world: (w) => { const run = w.runOne; w.runOne = async () => { const r = await run(); if (r === 'done') w.p.provider.push('effect'); return r; }; } }, 'job runs once and says so'],
  'a stopped job runs all the same': [{ world: (w) => { const run = w.runOne; w.runOne = async () => { w.p.provider.push('effect'); return run(); }; } }, 'job stopped before it was sent'],
  'every job is said to be done': [{ result: (r) => (r.data?.state === 'cancelled' ? { ...r, data: { ...r.data, state: 'done' } } : r) }, 'job stopped twice'],
  'a job of someone else has an answer of its own': [{ result: (r) => { if (r.status === 'denied' && !seen.has(r.requestId)) { seen.add(r.requestId); if (seen.size === 1) return { ...r, warnings: ['not-your-job'] }; } return r; } }, 'job another agent'],
};
const seen = new Set<string>();
for (const [name, [tamper, row]] of Object.entries(DEFECTS)) test(`planted in a local tool and found: ${name}`, { skip }, async () => {
  const [r] = await checkLocals(tamper, [row]);
  assert.ok(r && r.problems.length, 'not found');
  assert.ok(!r.problems.some((p) => p.startsWith('the check broke')), r.problems.join('; '));
});
