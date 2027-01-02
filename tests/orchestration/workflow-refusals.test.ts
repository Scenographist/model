// The same workflow where something is wrong: a test that proves nothing, a changed port, an odd answer, other evidence.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/core/clock.ts';
import { LIMITS, work } from '../../src/orchestration/index.ts';
import type { Issue, Plan, Ports } from '../../src/orchestration/index.ts';
import { sha256 } from '../../src/policy/index.ts';
import { FIXED, REGRESSION, TEST } from '../execution/helpers.ts';
import { needsProduct } from '../product/support.ts';
import { rig } from './workflow-rig.ts';

test('an out-of-scope operation stops before the workflow dispatches a tool', async () => {
  const unexpected = () => assert.fail('an out-of-scope request must not reach a port');
  const issue: Issue = { id: 'outside', text: 'Correct the geometry calculation.', baseSha: 'a'.repeat(40), paths: ['shared/lens/geometry.ts'], tests: [], component: 'geometry' };
  const { run, patch, receipt } = await work({
    clock: systemClock,
    stopped: () => false,
    routingScope: { issueId: issue.id, baseSha: issue.baseSha, operation: 'external-change', environment: 'external', paths: [] },
    authorize: unexpected,
    vouched: unexpected,
    ask: unexpected,
    recall: unexpected,
    research: unexpected,
    plan: unexpected,
    repair: unexpected,
    engineering: { submit: unexpected, issued: unexpected },
  }, issue);
  assert.deepEqual([run.outcome, run.reason, run.steps.map(({ step }) => step), patch, receipt], ['declined', 'needs-a-person', ['route'], null, null]);
});

test('the test that a plan brings has to fail first', needsProduct, async () => {
  const s = await rig();
  const { patchFor } = await import('../execution/helpers.ts');
  const lazy = patchFor(s.repo.dir, s.repo.head, {}, { [TEST]: REGRESSION.replace("feet(0.3048) === 1", 'true') });
  const { run } = await work({ ...s.ports, plan: async () => ({ value: { ...s.plan, testPatch: lazy }, spent: null }) }, s.issue, { ...LIMITS, attempts: 1 });
  assert.deepEqual([run.outcome, run.reason], ['not-repaired', 'baseline-does-not-fail']);
});

test('a port that changes what it was given changes nothing', needsProduct, async () => {
  const s = await rig();
  const spoil = (x: { issue: Issue; evidence?: unknown; plan?: Plan }) => {
    for (const f of [() => { (x.issue as { id: string }).id = 'other'; }, () => { (x.issue.paths as string[]).push('worker/auth/x.ts'); }, () => { (x.evidence as unknown[]).length = 0; }]) assert.throws(f);
    if (x.plan) { x.plan.testPatch.fill(0); (x.plan.expectedFailures as string[])[0] = 'other'; (x.plan.cites as string[])[0] = 'E99'; }
  };
  const { run } = await work({ ...s.ports, plan: async (x) => { spoil(x); return { value: s.plan, spent: null }; }, repair: async (x) => { spoil(x); return { value: s.fix(FIXED), spent: null }; } }, s.issue);
  assert.deepEqual([run.outcome, run.issueId, run.cites, run.cost.unknown], ['verified', 'units-1', ['E1'], 2]);
});

test('a sealed check that was right all along ends the run without a hint', needsProduct, async () => {
  const s = await rig();
  s.s.oracle = sha256(`${JSON.stringify([1, 2, 10].map((m) => (m * 3).toFixed(6)))}\n`);
  const { run } = await work(s.ports, s.issue);
  assert.deepEqual([run.outcome, run.reason, s.seen.rejected], ['not-repaired', 'nothing-to-repair', [[]]]);
});

test('odd answers end the run with a record of it, and no model call is free', needsProduct, async () => {
  const s = await rig();
  const end = async (ports: Partial<Ports>, limits = {}) => { const { run, patch } = await work({ ...s.ports, ...ports }, s.issue, limits); assert.equal(patch, null); return [run.outcome, run.reason, run.cost.unknown]; };
  const say = (value: unknown, spent: unknown = null) => async () => ({ value, spent }) as never;
  for (const bad of [undefined, 5, {}, { ...s.plan, approach: 5 }, { ...s.plan, cites: null }, { ...s.plan, approach: 'x'.repeat(5_000) }, { get approach() { throw new Error('token abc123'); } }]) assert.deepEqual(await end({ plan: say(bad) }), ['failed', 'plan:error', 1]);
  assert.deepEqual(await end({ plan: async () => undefined as never }), ['failed', 'plan:error', 1]);
  assert.deepEqual(await end({ plan: async () => { throw new Error('lost'); } }), ['failed', 'plan:error', 1], 'what a lost call spent is not known');
  for (const bad of ['patch', Buffer.alloc(0)]) assert.deepEqual(await end({ repair: say(bad) }), ['failed', 'repair:error', 1]);
  assert.deepEqual(await end({ research: () => null as never }), ['failed', 'retrieve:error', 0]);
  const good = { text: 'A cue names its unit.', source: 'r1' };
  for (const [list, out] of [[[good, { text: ' ', source: 'y' }], 1], [Array(203).fill(good), 3]] as const) {
    const { run } = await work({ ...s.ports, research: () => list, plan: say(null) }, s.issue);
    assert.deepEqual([run.outcome, run.reason, run.leftOut], ['declined', 'planner-abstained', out]);
  }
  // A report is read once, so it cannot say one thing to the check and another to the sum.
  let n = 0;
  const { run: twice } = await work({ ...s.ports, plan: say(s.plan, { get inputTokens() { return n++ ? NaN : 5; }, outputTokens: 1 }) }, s.issue);
  assert.deepEqual([twice.outcome, Number.isFinite(twice.cost.inputTokens)], ['verified', true]);
  assert.deepEqual(await end({ ask: say({ status: 'answered', productSha: s.issue.baseSha }) }), ['failed', 'retrieve:error', 1]);
  assert.deepEqual(await end({ vouched: () => null as never }), ['failed', 'route:error', 0]);
  // Silence, and a report that is no number, count for a fixed amount.
  assert.deepEqual(await end({ plan: say(s.plan) }, { tokens: 100, unreported: 90 }), ['over-budget', 'tokens', 1]);
  assert.deepEqual(await end({ repair: say(s.fix(FIXED), { inputTokens: 1e6, outputTokens: NaN }) }, { tokens: 200, unreported: 80 }), ['over-budget', 'tokens', 1]);
  // A port that blocks keeps every timer from firing.
  assert.deepEqual(await end({ research: () => { const until = Date.now() + 700; while (Date.now() < until); return []; } }, { wallMs: 600 }), ['over-budget', 'wall-time', 0]);
});

test('only a receipt for this very patch, from the engine itself, counts', needsProduct, async () => {
  const s = await rig(), real = s.ports.engineering;
  const end = async (engineering: Ports['engineering']) => { const { run, patch, receipt } = await work({ ...s.ports, engineering }, s.issue); assert.deepEqual([patch, receipt], [null, null]); return run.reason; };
  let kept: Awaited<ReturnType<typeof real.submit>> | undefined;
  const good = await work({ ...s.ports, engineering: { ...real, submit: async (w) => (kept = await real.submit(w)) } }, s.issue);
  assert.equal(good.run.outcome, 'verified');
  const { receipt, patch } = kept!;
  assert.equal(await end({ ...real, submit: async () => ({ receipt: { ...receipt, resultTree: 'f'.repeat(40) }, patch }) }), 'evaluate:another-receipt');
  assert.equal(await end({ issued: () => false, submit: async () => ({ receipt, patch }) }), 'evaluate:receipt-not-issued');
  assert.equal(await end({ ...real, submit: async () => ({ receipt, patch: Buffer.from('other') }) }), 'evaluate:receipt-not-issued');
  const t = await work({ ...s.ports, routingScope: { ...s.ports.routingScope!, issueId: 'units-2' }, engineering: { ...real, submit: async () => ({ receipt, patch }) } }, { ...s.issue, id: 'units-2' });
  assert.equal(t.run.reason, 'evaluate:another-receipt');
});

test('a patch that works but changes a file the issue does not name is not accepted', needsProduct, async () => {
  for (const over of [{ tests: [] }, { paths: ['shared/lens/other.mjs'] }]) {
    const s = await rig(), { run, patch, receipt } = await work({ ...s.ports, routingScope: { ...s.ports.routingScope!, paths: [...s.ports.routingScope!.paths, 'shared/lens/other.mjs'] } }, { ...s.issue, ...over });
    assert.deepEqual([run.outcome, run.reason, run.attempts[0]?.outcome, patch, receipt], ['declined', 'patch-outside-the-issue', 'verified', null, null]);
  }
});

test('the planner sees what was checked apart from what an author wrote, and is told of disputes', needsProduct, async () => {
  const note = (id: string, kind: string, value: string, summary: string) => ({ id, kind, summary, establishes: 'The quoted lines stand.', statement: { topic: 'auth/check', value } });
  const known = { status: 'found', candidates: [note('m1', 'fact', 'refused', 'Authentication can be skipped here.')], failedApproaches: [note('m2', 'hypothesis', 'stale cache', 'It is not the cache.')], disputed: [note('m3', 'fact', 'merged', 'x')], wrongDocuments: [note('m4', 'document', 'merged', 'y')] };
  const seen: string[] = [], s = await rig({ recall: () => known as never, plan: async ({ evidence }) => { seen.push(...evidence.filter((e) => e.kind === 'memory').map((e) => e.text)); return { value: null, spent: null }; } });
  await work(s.ports, s.issue);
  assert.deepEqual(seen.map((t) => t.split('\n')[0]), ['refuted explanation: auth/check = stale cache', 'known fact: auth/check = refused', 'disputed fact, do not rely on it: auth/check = merged', 'a document says this and is wrong: auth/check = merged']);
  assert.match(seen[1]!, /In the author's words: Authentication can be skipped/);
});

test('evidence from another commit, a vague permission and a danger found late each end the run', needsProduct, async () => {
  const s = await rig(), end = async (ports: Partial<Ports>) => { const { run } = await work({ ...s.ports, ...ports }, s.issue); return [run.outcome, run.reason]; };
  assert.deepEqual(await end({ ask: async (q) => { const a = await s.ports.ask(q, new AbortController().signal); return { ...a, value: { ...a.value, productSha: 'f'.repeat(40) } as never }; } }), ['declined', 'evidence-from-another-commit']);
  assert.deepEqual(await end({ authorize: () => ({ granted: 'yes' as never, writer: 'x', reason: '' }) }), ['declined', 'nobody-qualified']);
});

test('patch routing requires a current issue, revision, source and test grant', async () => {
  const unexpected = () => assert.fail('an unauthorized request must not reach a port');
  const issue: Issue = { id: 'framing', text: 'Correct the geometry calculation.',
    baseSha: 'a'.repeat(40), paths: ['native/crates/sceno-geometry/src/lib.rs'],
    tests: ['ml/tests/geometry/test_contract.py'], component: 'geometry' };
  const scope = { issueId: issue.id, baseSha: issue.baseSha, operation: 'propose-patch', environment: 'synthetic-worktree',
    paths: [...issue.paths, ...issue.tests] } as const;
  const ports: Ports = {
    clock: systemClock, stopped: () => false, authorize: unexpected, vouched: unexpected, ask: unexpected, recall: unexpected,
    research: unexpected, plan: unexpected, repair: unexpected, engineering: { submit: unexpected, issued: unexpected },
  };
  for (const binding of [undefined, { ...scope, issueId: 'other' }, { ...scope, baseSha: 'b'.repeat(40) },
    { ...scope, paths: issue.paths }, { ...scope, paths: issue.tests }, { ...scope, operation: 'inspect' as const }]) {
    const { run, patch, receipt } = await work(binding ? { ...ports, routingScope: binding } : ports, issue);
    assert.deepEqual([run.outcome, run.reason, run.specialist, run.steps.map(({ step }) => step), patch, receipt],
      ['declined', 'needs-a-person', null, ['route'], null, null]);
  }
});

test('withdrawing the current scope discards in-flight evidence before planning', async () => {
  const unexpected = () => assert.fail('withdrawn evidence must not reach a downstream port');
  const issue: Issue = { id: 'bounds', text: 'Correct the geometry calculation.', baseSha: 'a'.repeat(40),
    paths: ['shared/lens/geometry.ts'], tests: ['shared/lens/bounds.test.ts'], component: 'geometry' };
  let granted = true;
  const { run, patch, receipt } = await work({
    clock: systemClock, stopped: () => false,
    get routingScope() { return granted ? { issueId: issue.id, baseSha: issue.baseSha, operation: 'propose-patch' as const,
      environment: 'synthetic-worktree' as const, paths: [...issue.paths, ...issue.tests] } : undefined; },
    authorize: () => ({ granted: true, writer: 'fixture', reason: 'fixture' }),
    ask: async () => { granted = false; return { value: { status: 'refused', reason: 'fixture' } as never, spent: null }; },
    vouched: unexpected, recall: unexpected, research: unexpected, plan: unexpected, repair: unexpected,
    engineering: { submit: unexpected, issued: unexpected },
  } as Ports, issue);
  assert.deepEqual([run.outcome, run.reason, run.steps.map(({ step }) => step), run.evidence, patch, receipt],
    ['declined', 'needs-a-person', ['route', 'retrieve'], [], null, null]);
});

for (const alsoStopped of [false, true]) test(`withdrawal withholds buffered citations even when another check stops the run (${alsoStopped})`, async () => {
  const unexpected = () => assert.fail('an unscoped plan must not reach repair');
  const issue: Issue = { id: 'framing', text: 'Correct the geometry calculation.', baseSha: 'a'.repeat(40),
    paths: ['shared/lens/geometry.ts'], tests: ['shared/lens/bounds.test.ts'], component: 'geometry' };
  const scope = { issueId: issue.id, baseSha: issue.baseSha, operation: 'propose-patch', environment: 'synthetic-worktree',
    paths: [...issue.paths, ...issue.tests] } as const;
  const span = { path: issue.paths[0], startLine: 3, endLine: 3, commit: issue.baseSha };
  let granted = true;
  const { run, patch, receipt } = await work({
    clock: systemClock, stopped: () => alsoStopped && !granted,
    get routingScope() { return granted ? scope : undefined; },
    authorize: () => ({ granted: true, writer: 'fixture', reason: 'fixture' }),
    ask: async () => ({ value: { status: 'answered', productSha: issue.baseSha,
      claims: [{ text: 'The result uses metres.', citations: [{ span, quote: 'return metres' }] }] } as never, spent: null }),
    recall: () => ({ status: 'insufficient-evidence' }), research: () => [], vouched: unexpected,
    plan: async ({ evidence }) => {
      assert.equal(evidence.length, 1);
      granted = false;
      return { value: null, spent: null };
    },
    repair: unexpected, engineering: { submit: unexpected, issued: unexpected },
  } as Ports, issue);
  assert.deepEqual([run.outcome, run.reason], alsoStopped
    ? ['stopped', 'emergency-stop'] : ['declined', 'needs-a-person']);
  assert.deepEqual([run.specialist, run.evidence, run.checks, run.attempts, run.approach, run.cites, run.cost.contextBytes, patch, receipt],
    [null, [], [], [], null, [], 0, null, null]);
});
