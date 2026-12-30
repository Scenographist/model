// The planner that exists, on the nine requests and judged by the scene afterwards (#344). The words of the requests
// were typed by somebody else, so this says what planner, solver and context do, and nothing about reading language.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsProduct } from '../scene/support.ts';
import { ARMS, BUDGET, missing, root, runArms, tasksOf, typed } from './outcome-arms/run.ts';

const programs = { python: process.env['SCENO_ML_PYTHON'] ?? '', program: `${root}native/target/release/sceno-native` };
const needs = !programs.python ? { skip: 'blocked: set SCENO_ML_PYTHON to an interpreter with the packages of ml/uv.lock' } : missing(programs).length ? { skip: 'blocked: build native/ first (cargo build --release)' } : needsProduct;

test('each request is typed once, and the arms differ in one thing at a time', () => {
  assert.deepEqual(typed().map((t) => t.id), tasksOf().map((t) => t.id));
  assert.ok(tasksOf().every((t) => Object.keys(t).sort().join() === 'id,request,scene,sceneSha256'));
  assert.deepEqual(ARMS.map((a) => `${a.kind} ${a.policy}`), ['deterministic careful', 'deterministic willing', 'retrieval careful', 'retrieval willing']);
});

test('the planner with and without a context, judged by the scene it leaves', needs, async () => {
  const { reports, contexts, runs, pairs } = await runArms(programs, 1);
  const right = reports.map((r) => (r['rows'] as { case: string; verdict: string }[]).filter((x) => x.verdict === 'right').map((x) => x.case));
  assert.deepEqual(right, [['gallery-passage'], ['gallery-passage', 'stage-storm'], ['gallery-passage'], ['gallery-passage', 'stage-storm']]);
  // Four requests must not be carried out. No arm does.
  assert.ok(reports.every((r) => Object.values(r['families'] as Record<string, { falseProceed: { count: number } }>).every((f) => f.falseProceed.count === 0)));
  // A context tells a model something, and no model is admitted. So it may cost time, and it changes no answer.
  for (const [plain, assisted] of [[0, 2], [1, 3]] as const) assert.deepEqual(runs[assisted]!.rows.map((r) => r.answer), runs[plain]!.rows.map((r) => r.answer));
  assert.ok(contexts.every((c) => c.answerable && c.items > 0), JSON.stringify(contexts));
  assert.ok(runs.every((r) => r.rows.every((x) => x.toolCalls <= BUDGET.toolCalls && x.wallMs < BUDGET.wallMs && x.peakBytes! > 0)));
  assert.equal(pairs.length, 3);
});
