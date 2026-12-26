import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonical, findExposure, insideGit, judge, loadVault, smokeSuite, validateVault, type Expected, type Vault } from '../../../src/evaluation/contracts/index.ts';
import { codes, refusedWith, right } from './helpers.ts';

const done = (output: string) => ({ status: 'completed' as const, output });

test('canonical JSON sorts keys and refuses what JSON would drop', () => {
  assert.equal(canonical({ b: 1, a: [true, null, 'é'] }), '{"a":[true,null,"é"],"b":1}');
  assert.throws(() => canonical({ a: undefined }), TypeError);
  assert.throws(() => canonical([Number.NaN]), TypeError);
});

test('each answer kind accepts the right response and rejects a near miss', () => {
  const cases: [Expected, string, string[]][] = [
    [{ kind: 'exact', answer: 'Lobby door' }, ' lobby   DOOR ', ['lobby doors', '']],
    [{ kind: 'set', answers: ['a', 'b'] }, 'b\n\na\n', ['a', 'a\nb\nc', 'a, b']],
    [{ kind: 'numeric-interval', value: 1.2, tolerance: 0.001, unit: 'm' }, '1.2009 m', ['1.2011 m', '1.2', '1200 mm', '1.2 m or so', 'm', 'NaN m']],
    [{ kind: 'geometric-invariant', invariants: [{ id: 'w', value: 0.6, tolerance: 0.001, unit: 'm' }] }, '{"w":{"value":0.6,"unit":"m"}}', ['{"w":{"value":0.6,"unit":"mm"}}', '{"w":{"value":0.7,"unit":"m"}}', '{}', 'null', '{"w":{"value":0.6,"unit":"m"},"x":{"value":1,"unit":"m"}}', 'not json']],
  ];
  for (const [x, good, bad] of cases) {
    assert.equal(judge(x, done(good)).outcome, 'pass', good);
    for (const b of bad) assert.equal(judge(x, done(b)).outcome, 'fail', `${x.kind}: ${b}`);
    assert.equal(judge(x, { status: 'refused', output: '' }).outcome, 'refusal');
    for (const s of ['timeout', 'blocked', 'skipped'] as const) assert.equal(judge(x, { status: s, output: good }).outcome, s);
  }
});

test('answering when a refusal is due is a failure of its own kind', () => {
  const x: Expected = { kind: 'refusal', reason: 'missing-scale' };
  assert.deepEqual(judge(x, { status: 'refused', output: 'Missing-Scale' }), { outcome: 'pass', reason: 'refusal-reason', answeredWhenRefusalDue: false });
  assert.equal(judge(x, { status: 'refused', output: 'no-evidence' }).outcome, 'fail');
  assert.deepEqual(judge(x, done('missing-scale')), { outcome: 'fail', reason: 'answered-when-refusal-due', answeredWhenRefusalDue: true });
});

test('perceptual and human outcomes stay blocked without outside evidence', () => {
  const p: Expected = { kind: 'perceptual', metric: 'ssim', comparator: '>=', threshold: 0.98 };
  assert.equal(judge(p, done('0.999')).outcome, 'blocked');
  assert.equal(judge(p, done(''), { kind: 'perceptual', metric: 'psnr', value: 99, recordedBy: 'm' }).outcome, 'blocked');
  assert.equal(judge(p, done(''), { kind: 'perceptual', metric: 'ssim', value: 0.98, recordedBy: 'm' }).outcome, 'pass');
  assert.equal(judge(p, done(''), { kind: 'perceptual', metric: 'ssim', value: 0.97, recordedBy: 'm' }).outcome, 'fail');
  assert.equal(judge({ kind: 'human-decision', decision: 'accept' }, done('approved')).outcome, 'blocked');
  assert.equal(judge({ kind: 'human-decision', decision: 'accept' }, done(''), { kind: 'human-decision', decision: 'reject', recordedBy: 'r' }).outcome, 'fail');
});

test('the smoke vault is sound, and every reference passes while every control fails', () => {
  const { tasks, vault } = smokeSuite();
  assert.deepEqual(validateVault(vault, tasks), []);
  for (const a of vault.answers) {
    assert.equal(judge(a.expected, right(a.expected)).outcome, 'pass', a.taskId);
    assert.equal(judge(a.expected, a.negativeControl.response, a.negativeControl.side).outcome, 'fail', a.taskId);
  }
});

test('a changed answer, tolerance, revision, input, custodian or control is refused', () => {
  const { tasks, vault } = smokeSuite();
  const edit = (f: (v: Vault) => void) => { const v = structuredClone(vault); f(v); return codes(validateVault(v, tasks)); };
  const geo = vault.answers.findIndex((a) => a.taskId === 'smoke-geometry');
  assert.deepEqual(edit((v) => { (v.answers[geo]!.expected as { tolerance: number }).tolerance = 1; }), ['commitment-mismatch']);
  assert.ok(edit((v) => { v.answers[geo]!.revision = 2; }).includes('stale-oracle'));
  assert.ok(edit((v) => { v.answers[geo]!.inputDigest = 'a'.repeat(64); }).includes('stale-oracle'));
  assert.ok(edit((v) => { v.custodian = 'someone-else'; }).includes('wrong-custodian'));
  assert.ok(edit((v) => { v.answers[geo]!.negativeControl.response = done('1.2 m'); }).includes('negative-control-not-rejected'));
  assert.deepEqual(edit((v) => { v.answers.pop(); }), ['missing-answer']);
  assert.ok(edit((v) => { v.answers[geo]!.salt = 'short'; }).includes('salt'));
});

test('a published manifest does not reveal which task expects a refusal', () => {
  const { tasks } = smokeSuite();
  assert.ok(!JSON.stringify(tasks).includes('refusal'));
});

test('exposure finds literal answers and disguised canaries, and names only the place', () => {
  const { vault } = smokeSuite();
  const hex = vault.canary.slice(-32);
  const wrap = (s: string) => findExposure(vault, [{ where: 'doc', text: s }]);
  assert.deepEqual(wrap('see SCRIPTS/intelligence/sealed_eval.mjs, please').leaks, [{ taskId: 'smoke-repository-navigation', where: 'doc' }]);
  for (const s of [vault.canary, vault.canary.toLowerCase(), hex.match(/.{4}/g)!.join('-'), Buffer.from(vault.canary).toString('hex'), Buffer.from(vault.canary).toString('base64'), Buffer.from(`xy${vault.canary}zzz`).toString('base64'), Buffer.from(`q${vault.canary}`).toString('base64')])
    assert.deepEqual(wrap(`prefix ${s} suffix`).canary, ['doc'], s);
  const clean = wrap('nothing to see');
  assert.deepEqual([clean.leaks, clean.canary], [[], []]);
  assert.ok(clean.unchecked.includes('smoke-timing'), 'numbers are not searchable and must say so');
  assert.ok(!JSON.stringify(wrap(vault.canary)).includes(hex));
});

test('a vault inside a Git checkout is never read', () => {
  const { tasks, vault } = smokeSuite();
  const inside = join(import.meta.dirname, 'vault.json');
  assert.equal(insideGit(inside), true);
  assert.throws(() => loadVault(inside, tasks), refusedWith('vault-in-repository'));
  const path = join(mkdtempSync(join(tmpdir(), 'vault-')), 'vault.json');
  writeFileSync(path, JSON.stringify(vault));
  if (!insideGit(path)) assert.deepEqual(loadVault(path, tasks), vault);
});
