import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assignSplits, distinctTasks, findDuplicates, judge, qualificationBlockers, scoreArm, validateTask, type Response } from '../../../src/evaluation/contracts/index.ts';
import { CATEGORIES, environment, regressionCases, regressionManifest, registerRegression, scoreRegression, solve, type RegressionCase } from '../../../src/evaluation/regression/index.ts';
import { catalogueTool, productTools } from '../../../src/evaluation/regression/tools.ts';
import { bench, codes, input, run } from '../contracts/helpers.ts';
import { productSkip } from '../product-tree.ts';

const list = regressionCases(), all = (r: (c: RegressionCase) => Response) => Object.fromEntries(list.map((c) => [c.draft.id, r(c)]));
const checked = (kind: string, tools: Parameters<typeof solve>[1]) => {
  const mine = list.filter((c) => c.reference.kind === kind), wrong: string[] = [];
  for (const c of mine) { const r = solve(c, tools)!; if (judge(c.draft.answer.expected, r).outcome !== 'pass') wrong.push(`${c.draft.id}: ${r.output}`); }
  assert.deepEqual(wrong, []);
  return mine.length;
};

test('sixty registered cases, four in each category, all different', () => {
  const { tasks, prompts } = registerRegression();
  assert.equal(tasks.length, 60);
  for (const t of tasks) assert.deepEqual(validateTask(t), []);
  for (const c of CATEGORIES) assert.equal(list.filter((x) => x.category === c).length, 4, c);
  // Two wordings of one question would count as two trials.
  assert.deepEqual([findDuplicates(prompts), distinctTasks(tasks).filter((g) => g.length > 1)], [[], []]);
});

test('the committed manifest is the one the cases give', () => {
  const m = regressionManifest(), file = JSON.parse(readFileSync(new URL('../../../contracts/evaluation/regression-set.json', import.meta.url), 'utf8')) as typeof m;
  assert.deepEqual(file, JSON.parse(JSON.stringify(m)));
  assert.equal(m.independence, 'author-generated');
  for (const c of m.cases) {
    assert.equal(c.split, 'public-smoke', c.id);
    for (const k of ['input', 'scoring', 'provenance', 'risk', 'reference'] as const) assert.ok(c[k], `${c.id}.${k}`);
    assert.ok(c.requiredEvidence.length > 0);
  }
});

test('answers worked out from the prompt agree with the written ones', () => { assert.equal(checked('computed', {}), 20); });
test('answers read from the connector catalogue agree', async () => { assert.equal(checked('catalogue', { op: await catalogueTool() }), 6); });
test('answers read from the pinned product agree', { skip: productSkip() }, () => { assert.equal(checked('product', productTools(process.env['SCENO_PRODUCT_PATH']!)), 29); });
test('a case without a reference is one where the right response is to decline', () => {
  const none = list.filter((c) => c.reference.kind === 'none');
  assert.equal(none.length, 5);
  for (const c of none) assert.equal(c.draft.answer.expected.kind, 'refusal');
});

test('every wrong control fails, and refusing everything passes only where declining is right', () => {
  const wrong = scoreRegression(all((c) => c.draft.answer.negativeControl.response));
  assert.equal(wrong.tasks.filter((t) => t.outcome === 'pass').length, 0);
  assert.equal(wrong.byCategory.find((r) => r.group === 'abstention')!.falseAcceptances, 4);
  const shy = scoreRegression(all(() => ({ status: 'refused', output: 'no-evidence' })));
  assert.deepEqual([shy.tasks.filter((t) => t.outcome === 'pass').length, shy.tasks.filter((t) => t.outcome === 'refusal').length], [2, 55]);
});

test('a missing answer stays in the denominator, and an unknown one is named', () => {
  const s = scoreRegression({ 'reg-geometry-02': { status: 'completed', output: '44 m2' }, 'reg-none-01': { status: 'completed', output: 'x' } });
  const g = s.byCategory.find((r) => r.group === 'geometry')!;
  assert.deepEqual([g.assigned, g.counts.pass, g.counts.skipped, s.unknown], [4, 1, 3, ['reg-none-01']]);
  assert.equal(s.byRisk.reduce((n, r) => n + r.assigned, 0), 60);
});

test('an answer that is not a response fails and stops nothing', () => {
  const good = '44 m2', id = 'reg-geometry-02', reason = (r: unknown) => scoreRegression({ [id]: r }).tasks.find((x) => x.id === id)!.reason;
  assert.equal(scoreRegression({ [id]: { status: 'completed', output: good } }).tasks.find((x) => x.id === id)!.outcome, 'pass');
  for (const r of [{ status: 'error', output: good }, { output: good }, { status: 'completed' }, { status: 'completed', output: 44 }, null, good, []]) assert.equal(reason(r), 'malformed-response');
});

test('an environment holds its own settings only', () => {
  const toml = '[vars]\nq = "top"\n[env.preview]\nq = "preview"\n[env.production]\n# q = "comment"\n[[env.production.queues]]\nq = "mine"\n[env.production-old]\nq = "old"\n';
  assert.deepEqual(environment(toml, 'production').match(/q = .*/g), ['q = "mine"']);
  assert.throws(() => environment(toml, 'staging'), /no environment/);
});

test('evidence that lives in this repository exists', () => {
  const mine = list.filter((c) => c.reference.kind === 'catalogue').flatMap((c) => c.draft.evidenceScope);
  assert.ok(mine.length > 0);
  for (const p of mine) assert.ok(existsSync(new URL(`../../../${p}`, import.meta.url)), p);
});

test('perfect measured answers still qualify nothing', () => {
  const b = bench({}, registerRegression()), s = scoreArm(input(b, run(b, 'baseline', undefined, { evidenceClass: 'measured' })));
  assert.deepEqual([s.comparable, s.counts.pass], [true, 60]);
  const found = codes(qualificationBlockers(s, b.plan, b.reg.tasks));
  assert.ok(found.includes('public-split') && found.includes('public-task') && found.includes('model-not-admitted'));
  assert.ok(Object.values(assignSplits(b.reg.tasks, 'other', { prompts: b.reg.prompts }).assignment).every((x) => x === 'public-smoke'));
});
