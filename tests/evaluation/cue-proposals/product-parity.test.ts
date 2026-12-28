/** The product's own score code does what the reports of cue proposals say (#342). SCENO_PRODUCT_PATH names a clone that holds the pin. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GitObjectReader } from '../../../src/product/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { parity, vectors } from '../../../scripts/cue-product-parity.ts';
import { productSkip } from '../product-tree.ts';

const skip = productSkip();

test('order, timecodes, firing and saving are the product’s own', { skip }, async () => {
  const held = JSON.parse(readFileSync(new URL('../../../contracts/evaluation/cue-proposals/capability.v1.json', import.meta.url), 'utf8')) as { products: { commit: string }[] };
  const product = new GitObjectReader(process.env.SCENO_PRODUCT_PATH!, PRODUCT_SHA), { ...found } = await parity(product);
  assert.deepEqual(found.wrong, []);
  assert.deepEqual({ role: 'supported pin', ...found }, held.products.find((p) => p.commit === PRODUCT_SHA));
  // The comparison has to notice a wrong time, order or firing, and a visitor's tick.
  const v = vectors(), row = v.rows.find((r) => r.fired?.length && r.version === 2)!;
  for (const spoil of [() => { row.fired![0]![0]++; }, () => { row.order.reverse(); }, () => { row.timecodes[0]![1] = '00:00:00:01'; }, () => { row.retime[0]![1]++; }]) {
    const kept = structuredClone(row);
    spoil();
    assert.notEqual((await parity(product, v)).wrong.length, 0);
    Object.assign(row, kept);
  }
});
