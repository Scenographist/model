import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256, TASK_CLASSES } from '../../../src/evaluation/contracts/index.ts';
import { NOT_ASSESSED, PRODUCT_POLICY, thresholdProblems, wilson } from '../../../src/evaluation/trials/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { productSkip, productTree } from '../product-tree.ts';

test('the thresholds and every decision match the pinned product', { skip: productSkip() }, async (t) => {
  const product = productTree();
  t.after(product.dispose);
  const load = (f: string) => import(pathToFileURL(join(product.dir, 'scripts/intelligence', f)).href);
  const s = await load('specialists.mjs'), cards = await load('scorecards.mjs');
  assert.deepEqual(PRODUCT_POLICY, s.DEFAULT_POLICY);
  assert.deepEqual([...NOT_ASSESSED], cards.NOT_ASSESSED);
  const policy = { ...PRODUCT_POLICY, maxInterventionRate: 0.1 };
  let checked = 0, met = 0;
  for (const taskClass of TASK_CLASSES) for (const trials of [1, 19, 20, 21, 40, 100]) for (let passes = 0; passes <= trials; passes++) for (const interventions of [0, Math.floor(trials / 10), Math.min(trials, Math.floor(trials / 10) + 1)]) {
    const result = { roleId: 'role', roleVersion: 1, taskClass, suiteId: 'suite', suiteDigest: sha256('a'), planDigest: sha256('b'), runDigest: sha256('c'), oracleDigest: sha256('d'), startingSha: PRODUCT_SHA, model: { id: 'm', digest: sha256('m'), generation: 'g' }, runtime: { name: 'r', version: '1' }, seed: 1, budget: { maxOutputTokens: 1, maxWallMs: 1, maxToolCalls: 1 }, trials, passes, interventions, producedBy: 'runner', scorerId: 'scorer', contamination: 'clean' };
    const theirs = s.measure({ id: 'role', version: 1 }, taskClass, { results: [result] }, policy).ok, ours = thresholdProblems(taskClass, passes, trials, interventions, policy).length === 0;
    assert.equal(ours, theirs, `${taskClass} ${passes}/${trials} with ${interventions}`);
    assert.ok(Math.abs(wilson(passes, trials).lower - s.wilsonLower(passes, trials)) < 1e-12);
    checked++; met += Number(ours);
  }
  assert.ok(checked > 4000 && met > 100 && met < checked);
  t.diagnostic(`${checked} decisions agree, ${met} of them meet the thresholds`);
});
