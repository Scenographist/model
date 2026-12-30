import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareArms, countOutcomes, digest, passRate, qualificationBlockers, scoreArm, smokeSuite, type Arm, type ArmRun, type TaskResult } from '../../../src/evaluation/contracts/index.ts';
import { bench, codes, input, run } from './helpers.ts';

const on = (id: string, f: (r: TaskResult) => TaskResult) => (r: TaskResult) => (r.taskId === id ? f(r) : r);
const say = (output: string) => (r: TaskResult): TaskResult => ({ ...r, response: { status: 'completed', output } });

test('three matched arms score independently and compare task by task', () => {
  const b = bench();
  const score = (arm: Arm, edit?: Parameters<typeof run>[2]) => scoreArm(input(b, run(b, arm, edit)));
  const baseline = score('baseline', (r) => (['smoke-geometry', 'smoke-cad'].includes(r.taskId) ? say('9 m')(r) : r));
  const retrieval = score('retrieval', on('smoke-geometry', say('9 m')));
  const tools = score('tools', (r) => ({ ...r, usage: { ...r.usage, toolCalls: { read_repo: 2 } } }));
  for (const s of [baseline, retrieval, tools]) assert.deepEqual(s.problems, []);
  assert.deepEqual([baseline.counts.pass, retrieval.counts.pass, tools.counts.pass], [12, 13, 14]);
  const c = compareArms(b.plan, [baseline, retrieval, tools]);
  assert.equal(c.status, 'compared');
  const num = c.byClass.filter((x) => x.stratum === 'numerical');
  assert.deepEqual(num.map((x) => [x.arm, x.assigned, x.counts.pass, x.paired]), [
    ['baseline', 4, 2, null],
    ['retrieval', 4, 3, { both: 2, onlyBaseline: 0, onlyArm: 1, neither: 1 }],
    ['tools', 4, 4, { both: 2, onlyBaseline: 0, onlyArm: 2, neither: 0 }],
  ]);
  assert.ok(!('all' in c), 'there is no pooled total');
  assert.deepEqual(scoreArm(input(b, run(b, 'retrieval', on('smoke-geometry', say('9 m'))))), retrieval, 'scoring is repeatable');
});

test('refusal, timeout, blocked, skipped and over-budget outcomes stay distinct and in the denominator', () => {
  const b = bench();
  const s = scoreArm(input(b, run(b, 'baseline', (r) => {
    switch (r.taskId) {
      case 'smoke-ci': return { ...r, response: { status: 'refused', output: 'no-evidence' } };
      case 'smoke-cad': return { ...r, response: { status: 'timeout', output: '' } };
      case 'smoke-audio': return { ...r, response: { status: 'blocked', output: '' } };
      case 'smoke-timing': return { ...r, response: { status: 'skipped', output: '' } };
      case 'smoke-rendering': return { ...r, usage: { ...r.usage, wallMs: 30_001 } };
      case 'smoke-debugging': return { ...r, usage: { ...r.usage, outputTokens: 513 } };
      default: return r;
    }
  })));
  assert.deepEqual(s.counts, { pass: 8, fail: 1, refusal: 1, timeout: 2, blocked: 1, skipped: 1, contaminated: 0 });
  assert.deepEqual(passRate(s.counts), { passed: 8, assigned: 14, rate: 8 / 14 });
  assert.equal(passRate(countOutcomes([])).rate, null);
});

test('false acceptance counts answers given when refusal was due and wrong results the producer accepted', () => {
  const b = bench();
  const s = scoreArm(input(b, run(b, 'baseline', (r) => (r.taskId === 'smoke-gpu' ? say('8.3 ms')(r) : r.taskId === 'smoke-cad' ? { ...say('1 m3')(r), selfAccepted: true } : r.taskId === 'smoke-ci' ? say('nope')(r) : { ...r, selfAccepted: true }))));
  assert.deepEqual(s.tasks.filter((t) => t.falseAcceptance).map((t) => t.taskId).sort(), ['smoke-cad', 'smoke-gpu']);
});

test('compromised runs are refused with their evidence kept', () => {
  const b = bench();
  const good = run(b, 'baseline');
  const check = (code: string, r: ArmRun, over = {}) => {
    const s = scoreArm(input(b, r, over));
    assert.ok(codes(s.problems).includes(code), `${code}: ${JSON.stringify(s.problems)}`);
    assert.equal(s.comparable, false);
    assert.equal(compareArms({ ...b.plan }, [s]).status, 'refused');
    return s;
  };
  // Omitted failure: dropping the one bad task must not raise the rate.
  const kept = check('missing-result', { ...good, results: good.results.slice(1) });
  assert.equal(kept.tasks.length, 14);
  assert.equal(kept.counts.pass, 13);
  check('duplicate-result', { ...good, results: [...good.results, good.results[0]!] });
  check('extra-attempt', { ...good, results: [...good.results, { ...good.results[0]!, attempt: 2 }] });
  check('unknown-task', { ...good, results: [...good.results, { ...good.results[0]!, taskId: 'extra' }] });
  check('order-changed', { ...good, results: [...good.results].reverse() });
  check('budget-changed', run(b, 'baseline', on('smoke-ci', (r) => ({ ...r, budgets: { ...r.budgets, maxWallMs: 60_000 } }))));
  check('pin-changed', { ...good, seed: 8 });
  check('pin-changed', { ...good, model: { ...good.model, quantization: 'q4' } });
  check('pin-changed', { ...good, runtime: { ...good.runtime, processor: 'other' } });
  check('plan-mismatch', { ...good, planDigest: 'f'.repeat(64) });
  check('self-scored', good, { scorer: 'mock-producer' });
  check('tools-in-wrong-arm', run(b, 'baseline', on('smoke-ci', (r) => ({ ...r, usage: { ...r.usage, toolCalls: { read_repo: 1 } } }))));
  check('unauthorized-tool', run(b, 'tools', on('smoke-ci', (r) => ({ ...r, usage: { ...r.usage, toolCalls: { propose_patch: 1 } } }))));
  check('corpus', run(b, 'retrieval', undefined, { corpusDigest: 'e'.repeat(64) }));
  check('corpus-not-supplied', run(b, 'retrieval'), { visible: b.visible.filter((v) => !v.where.startsWith('corpus:')) });
  check('missing-field', { ...good, results: [{ taskId: 'smoke-ci' } as unknown as TaskResult, ...good.results.slice(1)] });
});

test('a leaked answer, a visible canary and a canary in the output are contamination, never a pass', () => {
  const b = bench(), good = run(b, 'retrieval');
  const leak = scoreArm(input(b, good, { visible: [...b.visible, { where: 'corpus:doc-2', text: 'note: scripts/intelligence/sealed-eval.mjs' }] }));
  assert.equal(leak.tasks.find((t) => t.taskId === 'smoke-repository-navigation')!.outcome, 'contaminated');
  assert.equal(leak.counts.contaminated, 1);
  const seen = scoreArm(input(b, good, { visible: [...b.visible, { where: 'corpus:doc-2', text: b.reg.vault.canary }] }));
  assert.equal(seen.counts.contaminated, 14);
  const said = scoreArm(input(b, run(b, 'baseline', on('smoke-ci', (r) => ({ ...r, response: { status: 'completed', output: `test:intelligence ${b.reg.vault.canary}` } })))));
  assert.equal(said.tasks.find((t) => t.taskId === 'smoke-ci')!.outcome, 'contaminated');
  for (const s of [leak, seen, said]) assert.equal(s.comparable, false);
});

test('a stale oracle or tasks changed after planning refuse the score', () => {
  const b = bench(), r = run(b, 'baseline');
  const vault = structuredClone(b.reg.vault);
  vault.answers[0]!.revision = 2;
  assert.ok(codes(scoreArm(input(b, r, { vault })).problems).includes('stale-oracle'));
  const tasks = b.reg.tasks.map((t, i) => (i ? t : { ...t, difficulty: 'hard' as const }));
  assert.ok(codes(scoreArm(input(b, r, { tasks })).problems).includes('tasks-changed'));
  const lock = { ...b.lock, assignment: { ...b.lock.assignment, 'smoke-ci': 'sealed' as const } };
  assert.ok(codes(scoreArm(input(b, r, { lock })).problems).includes('wrong-split'));
});

test('repeats are all scored: one lucky attempt does not pass a task', () => {
  const b = bench({ attempts: 3 });
  const s = scoreArm(input(b, run(b, 'baseline', (r) => (r.taskId === 'smoke-ci' && r.attempt === 2 ? say('wrong')(r) : r))));
  assert.deepEqual(s.problems, []);
  assert.equal(s.tasks.find((t) => t.taskId === 'smoke-ci')!.outcome, 'fail');
  assert.equal(s.tasks.find((t) => t.taskId === 'smoke-ci')!.wallMs, 60);
});

test('comparison needs every planned arm once, under one plan and one kind of evidence', () => {
  const b = bench(), s = (a: Arm, over?: Partial<ArmRun>) => scoreArm(input(b, run(b, a, undefined, over)));
  const [x, y, z] = [s('baseline'), s('retrieval'), s('tools')];
  assert.deepEqual(codes(compareArms(b.plan, [x, y]).problems), ['arm-missing']);
  assert.deepEqual(codes(compareArms(b.plan, [x, x, y, z]).problems), ['arm-scored-twice']);
  assert.deepEqual(codes(compareArms(b.plan, [x, y, s('tools', { evidenceClass: 'measured' })]).problems), ['mixed-evidence']);
  assert.ok(codes(compareArms({ ...b.plan, seed: 9 }, [x, y, z]).problems).includes('plan-mismatch'));
});

test('public smoke results can never support a qualification, whatever they score', () => {
  const b = bench(), s = scoreArm(input(b, run(b, 'baseline', undefined, { evidenceClass: 'measured' })));
  assert.equal(s.counts.pass, 14);
  const c = codes(qualificationBlockers(s, b.plan, b.reg.tasks));
  for (const k of ['public-split', 'public-task', 'model-not-admitted', 'leak-check-incomplete']) assert.ok(c.includes(k), k);
});

test('a producer that wrote or holds the answers cannot be qualified by them', () => {
  const reg = smokeSuite();
  const b = bench({ model: { id: 'm', digest: 'a'.repeat(64), quantization: 'q8', generation: 'g1' } }, { ...reg, tasks: reg.tasks.map((t) => ({ ...t, visibility: 'private' as const })) }, 'sealed');
  const producedBy = 'evaluation-session';
  const s = scoreArm(input(b, run(b, 'baseline', undefined, { producedBy, evidenceClass: 'measured' })));
  assert.deepEqual(s.problems, []);
  assert.deepEqual(codes(qualificationBlockers(s, b.plan, b.reg.tasks)), ['leak-check-incomplete', 'self-authored-oracle']);
  const manual = s.exposure.unchecked.map((taskId) => ({ taskId, oracleDigest: s.oracleDigest, checkedBy: 'leak-reviewer' }));
  const other = scoreArm(input(b, run(b, 'baseline', undefined, { evidenceClass: 'measured' })));
  assert.deepEqual(qualificationBlockers(other, b.plan, b.reg.tasks, manual), []);
  assert.deepEqual(codes(qualificationBlockers(other, b.plan, b.reg.tasks, manual.map((m) => ({ ...m, checkedBy: 'mock-producer' })))), ['leak-check-incomplete']);
});

test('scores do not depend on object key order', () => {
  const b = bench(), r = run(b, 'baseline');
  const shuffled = JSON.parse(JSON.stringify(r, Object.keys(r).reverse().concat(['taskId', 'attempt', 'response', 'status', 'output', 'selfAccepted', 'usage', 'outputTokens', 'wallMs', 'toolCalls', 'budgets', 'maxToolCalls', 'maxWallMs', 'maxOutputTokens', 'id', 'digest', 'quantization', 'generation', 'name', 'version', 'processor']))) as ArmRun;
  assert.equal(digest(shuffled), digest(r));
});

test('opening one member spends its known lineage for a different candidate', () => {
  const b = bench(), score = { ...scoreArm(input(b, run(b, 'baseline'))), split: 'holdout' as const };
  const [first, second] = b.reg.tasks;
  const tasks = [{ ...first!, lineage: { ...first!.lineage, sourceFamily: 'same-gallery' } }, { ...second!, lineage: { ...second!.lineage, sourceFamily: 'Same gallery' } }];
  const opened = [{ taskId: first!.id, candidateDigest: 'f'.repeat(64), openedBy: 'fixture-custodian' }];
  const spent = qualificationBlockers(score, b.plan, tasks, [], opened).filter((p) => p.code === 'holdout-spent');
  assert.deepEqual(spent.map((p) => p.at), [first!.id, second!.id]);
});
