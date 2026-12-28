// Documents in a run: found by the real search, told apart from code, and never enough on their own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { work } from '../../src/orchestration/index.ts';
import type { Evidence } from '../../src/orchestration/index.ts';
import { needsProduct } from '../product/support.ts';
import { rig } from './workflow-rig.ts';

const PAGE = { text: '## Units\nA foot is 0.3048 m.', source: `docs/units.md:3-4@${'a'.repeat(40)}` };

test('a planner sees what a document says as a document, behind everything else', needsProduct, async () => {
  let seen: readonly Evidence[] = [];
  const s = await rig({ documents: () => [PAGE], research: () => [{ text: 'A foot is 0.3048 m.', source: 'claim-1' }] });
  const { run } = await work({ ...s.ports, plan: async ({ evidence }) => { seen = evidence; return { value: { ...s.plan, cites: ['E1', 'E3'] }, spent: null }; } }, s.issue);
  assert.deepEqual([run.outcome, run.evidence.map((e) => e.kind), run.cost.toolCalls], ['verified', ['code', 'research', 'document'], 9]);
  assert.match(seen[2]!.text, /^a document or settings file says, which may be out of date:\n## Units/);
  assert.equal(run.evidence[2]!.source, PAGE.source);
});

test('a plan that rests on documents alone is declined', needsProduct, async () => {
  const s = await rig({ documents: () => [PAGE] });
  const { run } = await work({ ...s.ports, plan: async () => ({ value: { ...s.plan, cites: ['E2'] }, spent: null }) }, s.issue);
  assert.deepEqual([run.outcome, run.reason, s.seen.submitted], ['declined', 'plan-without-evidence', 0]);
});

test('documents never crowd out code, and what does not fit or is broken is counted', needsProduct, async () => {
  const s = await rig({ documents: () => [{ text: 'x'.repeat(70_000), source: 'docs/long.md' }, { text: '', source: 'docs/empty.md' }, ...Array.from({ length: 12 }, (_, i) => ({ text: `page ${i}`, source: `docs/${i}.md` }))] });
  const { run } = await work(s.ports, s.issue);
  assert.deepEqual([run.outcome, run.evidence.filter((e) => e.kind === 'code').length, run.evidence.filter((e) => e.kind === 'document').length, run.leftOut], ['verified', 1, 8, 6]);
  const failing = await rig({ documents: () => { throw new Error('secret text'); } });
  const ended = await work(failing.ports, failing.issue);
  assert.deepEqual([ended.run.outcome, ended.run.reason], ['failed', 'retrieve:error']);
});
