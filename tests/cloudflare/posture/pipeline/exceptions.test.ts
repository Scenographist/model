// Exceptions on the whole way from the provider's answer to the report.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { markdown } from '../../../../src/cloudflare/posture/pipeline/index.ts';
import { lines, ok, REVIEW, sound } from './support.ts';

const GOOD: JsonObject = { id: 'tls-move', conditions: ['mode-flexible'], reason: 'migration', requestedBy: 'person:asks', approvedBy: 'person:decides', approvedAt: '2025-12-20T00:00:00.000Z', expiresAt: '2026-02-20T00:00:00.000Z' };
/** The sound project with one deviation of TLS, and one exception for it. */
async function given(entry: JsonObject, document: JsonObject = {}) {
  const s = await sound((q) => (q.path.endsWith('/settings/ssl') ? ok({ id: 'ssl', value: 'flexible', editable: true, modified_on: '2025-12-01T00:00:00.000Z' }) : null));
  const plain = await s.run(), found = plain.assessment.findings.find((f) => f.ruleId === 'tls-mode')!, exceptionsRef = s.w.session.refOf('exceptions');
  assert.deepEqual([plain.outcome, lines(plain), plain.assessment.exceptions], ['deviations-found', ['tls-mode deviation - mode-flexible'], { state: 'none', rejected: [] }]);
  s.w.documents.set(exceptionsRef, { schema: 'sceno.cloudflare.posture-exceptions/v1', ref: exceptionsRef, revision: 'exceptions-1', project: 'aurora', environment: 'production', reviewedIn: REVIEW, entries: [{ ruleRef: found.ruleRef, targetRef: found.targetRef, subject: null, ...entry }], ...document });
  return s.run({ exceptionsRef });
}

test('a valid exception accepts its deviation, and the report still says that there is one', async () => {
  const r = await given(GOOD);
  assert.deepEqual([r.outcome, r.open, lines(r), r.assessment.exceptions], ['not-enough-evidence', ['accepted-deviations'], ['tls-mode accepted - mode-flexible'], { state: 'used', rejected: [] }]);
});

test('an exception that is not valid hides nothing, and the report says which one and why', async () => {
  const r = await given({ ...GOOD, approvedBy: 'person:asks' }), page = markdown(r);
  assert.deepEqual([r.outcome, r.open.includes('exception-rejected'), lines(r)], ['deviations-found', true, ['tls-mode deviation - mode-flexible']]);
  assert.deepEqual(r.assessment.exceptions, { state: 'used', rejected: [{ position: 1, id: 'tls-move', problems: ['self-approved'] }] });
  assert.match(page, /\| 1 \| tls-move \| self-approved \|/);
});

test('one that ran out leaves the deviation', async () => {
  const r = await given({ ...GOOD, expiresAt: '2025-12-31T00:00:00.000Z' });
  assert.deepEqual([r.outcome, lines(r), r.assessment.findings[0]!.exception?.state], ['deviations-found', ['tls-mode deviation - mode-flexible'], 'expired']);
});

test('a document that does not fit counts for nothing, and one of another project ends the assessment without a pass', async () => {
  const torn = await given(GOOD, { entries: 'none' });
  assert.deepEqual([torn.outcome, lines(torn), torn.assessment.exceptions?.state], ['deviations-found', ['tls-mode deviation - mode-flexible'], 'not-usable']);
  assert.match(markdown(torn), /none of it counts/);
  const foreign = await given(GOOD, { project: 'borealis' });
  assert.deepEqual([foreign.outcome, foreign.open.includes('not-assessed'), foreign.assessment.findings, foreign.assessment.exceptions], ['not-enough-evidence', true, [], undefined]);
  assert.match(markdown(foreign), /Not looked at/);
  assert.doesNotMatch(JSON.stringify(foreign), /borealis/);
});
