import assert from 'node:assert/strict';
import test from 'node:test';
import { DEATHS, missingFor } from './journey.ts';

test('the journey through the product says what it lacks, and makes nothing up instead', () => {
  const gone = missingFor({}, undefined);
  assert.ok(['SCENO_ML_PYTHON', 'SCENO_NATIVE', 'SCENO_PRODUCT_'].every((what) => gone.some((g) => g.includes(what))), gone.join('; '));
  assert.equal(new Set(DEATHS).size, DEATHS.length);
});
