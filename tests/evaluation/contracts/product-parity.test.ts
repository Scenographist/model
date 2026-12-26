/**
 * Runs the product's own scorer on converted documents and checks the smoke
 * answers against the pinned source. SCENO_PRODUCT_PATH names a product
 * checkout that holds the pin. Without it these tests show as skipped.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { canonical, digest, scoreArm, smokeSuite, TASK_CLASSES, toProductDocuments, TOOLS } from '../../../src/evaluation/contracts/index.ts';
import { productSkip, productTree } from '../product-tree.ts';
import { bench, input, run } from './helpers.ts';

const skip = productSkip();
const product = skip ? null : productTree();
after(() => product?.dispose());
const root = product?.dir ?? '';
const src = (p: string) => readFileSync(join(root, p), 'utf8');
const load = (p: string) => import(pathToFileURL(join(root, p)).href);

test('the product scorer agrees on every text task it can express', { skip }, async () => {
  const sealed = await load('scripts/intelligence/sealed-eval.mjs');
  const b = bench();
  for (const wrong of [[], ['smoke-ci', 'smoke-security']]) {
    const r = run(b, 'baseline', (x) => (wrong.includes(x.taskId) ? { ...x, response: { status: 'completed', output: 'wrong answer text' } } : x));
    const d = toProductDocuments({ tasks: b.reg.tasks, prompts: b.reg.prompts, vault: b.reg.vault, plan: b.plan, run: r });
    const theirs = sealed.score({ suite: d.suite, oracle: d.oracle, plan: d.plan, run: d.run, scorer: 'independent-scorer' });
    const ours = scoreArm(input(b, r));
    assert.equal(theirs.total, 7);
    for (const t of theirs.tasks) assert.equal(t.verdict, ours.tasks.find((x) => x.taskId === t.taskId)!.outcome, t.taskId);
    assert.equal(d.losses.filter((l) => l.at.startsWith('smoke-')).length, 7);
  }
  const doc = { 10: 1, 9: 2, z: [1, 1.5, 'é"\n'], a: { y: null, b: false } };
  assert.equal(canonical(doc), sealed.canonical(doc));
  assert.equal(digest(doc), sealed.digest(doc));
});

test('task classes and tools match the product catalogue', { skip }, async () => {
  const s = await load('scripts/intelligence/specialists.mjs');
  assert.deepEqual([...TASK_CLASSES].sort(), [...s.TASK_CLASSES].sort());
  assert.deepEqual([...TOOLS].sort(), Object.keys(s.TOOLS).sort());
  const security = smokeSuite().vault.answers.find((a) => a.taskId === 'smoke-security')!.expected;
  assert.deepEqual(security.kind === 'set' && [...security.answers].sort(), [...s.FORBIDDEN_ACTIONS].sort());
});

test('public smoke answers match the pinned product source', { skip }, () => {
  assert.match(src('scripts/intelligence/scorecards.mjs'), /from '\.\/sealed-eval\.mjs'/);
  assert.match(src('shared/playback/score48.ts'), /Legacy time is not exactly representable at 48 kHz/);
  assert.match(src('native/render/color.ts'), /transform: 'clamp01\+srgb-oetf'/);
  assert.match(src('native/render/backend.ts'), /GPU_RENDERERS: readonly string\[\] = Object\.freeze\(\[\]\)/);
  assert.match(JSON.parse(src('package.json')).scripts['test:intelligence'], /scripts\/intelligence\/\*\.test\.ts/);
  const locks = /lockedOperationTypes = new Set<SceneOp\["type"\]>\(\[([^\]]*)\]/.exec(src('shared/scene.ts'))![1]!;
  assert.deepEqual([...locks.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort(), ['move', 'remove', 'reparent', 'resize', 'rotate', 'set params']);
  const objects = /objects: \[([\s\S]*?)\n  \],/.exec(src('evals/spatial/doorway-fixture.ts'))![1]!;
  assert.deepEqual([...objects.matchAll(/id: "([^"]+)"/g)].map((m) => m[1]).sort(), ['bench', 'ex-locked', 'plinth']);
});
