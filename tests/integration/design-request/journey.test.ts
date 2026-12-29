import assert from 'node:assert/strict';
import test from 'node:test';
import { completeJourney, DEATHS, missingFor } from './journey.ts';

test('the journey through the product says what it lacks, and makes nothing up instead', () => {
  const gone = missingFor({}, undefined);
  assert.ok(['SCENO_ML_PYTHON', 'SCENO_NATIVE', 'SCENO_PRODUCT_'].every((what) => gone.some((g) => g.includes(what))), gone.join('; '));
  assert.equal(new Set(DEATHS).size, DEATHS.length);
});

test('a Worker report must contain all 26 passing cases exactly once', () => {
  const steps = Array.from({ length: 26 }, (_, index) => ({ name: `case ${index}`, status: 'passed', why: null }));
  assert.equal(completeJourney(0, steps), true);
  assert.equal(completeJourney(0, steps.slice(1)), false);
  assert.equal(completeJourney(0, [steps[1]!, ...steps.slice(1)]), false);
  assert.equal(completeJourney(0, [{ ...steps[0]!, status: 'skipped' }, ...steps.slice(1)]), false);
  assert.equal(completeJourney(null, steps), false);
});
