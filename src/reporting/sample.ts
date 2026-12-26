/** Invented receipts that exercise the report. They describe no model. */
import { sha256 } from '../evaluation/contracts/check.ts';
import type { Outcome } from '../evaluation/contracts/outcome.ts';
import type { TaskClass } from '../evaluation/contracts/task.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { BUNDLE_SCHEMA, type Assignment, type Bundle, type Receipt } from './receipts.ts';

export const SAMPLE_NOW = Date.parse('2026-01-10T00:00:00Z');

export const sampleAssignment = (id: string, over: Partial<Assignment> = {}): Assignment => ({
  id, evidenceClass: 'synthetic', taskClass: 'routine', purpose: 'pilot-rehearsal', profile: 'default', commit: PRODUCT_SHA, model: { id: 'invented-small', digest: sha256('invented-small'), quantization: 'q8' },
  runtime: { name: 'mock-runtime', version: '1.0.0' }, device: { kind: 'mock', name: 'mock-device' }, approval: 'sample-approval-1', ...over,
});
export const sampleReceipt = (assignment: string, attempt = 1, outcome: Outcome = 'pass', over: Partial<Receipt> = {}): Receipt => ({
  id: `${assignment}-r${attempt}`, assignment, attempt, commit: PRODUCT_SHA, at: '2026-01-05T10:00:00Z', producedBy: 'mock-producer', outcome, review: outcome === 'pass' ? { by: 'reviewer', decision: 'accept', minutes: 6 } : null,
  schemaValid: true, geometry: null, receiver: null, temporalErrorMs: null, tests: { passed: 12, failed: outcome === 'pass' ? 0 : 1, skipped: 0 }, citations: { supported: 3, of: 3 }, reruns: { agreed: 2, of: 2 },
  latency: { start: attempt === 1 ? 'cold' : 'warm', ms: outcome === 'timeout' ? 30_000 : 1_500, censored: outcome === 'timeout' }, tokens: { input: 900, output: 120 }, peakMemoryBytes: 2 ** 31, energyJoules: null,
  cost: { micros: 20_000, currency: 'USD', priceSource: 'invented-prices', pricedAt: '2026-01-05T00:00:00Z' }, ...over,
});

export function sampleBundle(): Bundle {
  const assignments: Assignment[] = [], receipts: Receipt[] = [];
  const add = (taskClass: TaskClass, n: number, give: (i: number, id: string) => Receipt[], over: Partial<Assignment> = {}): void => { for (let i = 1; i <= n; i++) { const id = `${taskClass}-${over.model?.id ?? 'small'}-${i}`; assignments.push(sampleAssignment(id, { taskClass, ...over })); receipts.push(...give(i, id)); } };
  add('routine', 24, (i, id) => (i === 1 ? [sampleReceipt(id, 1, 'fail'), sampleReceipt(id, 2)] : i === 2 ? [sampleReceipt(id, 1, 'timeout')] : [sampleReceipt(id)]));
  const large = { id: 'invented-large', digest: sha256('invented-large'), quantization: 'q4' };
  add('routine', 24, (i, id) => (i > 21 ? [] : [sampleReceipt(id)]), { model: large });
  add('numerical', 20, (i, id) => [sampleReceipt(id, 1, i > 17 ? 'fail' : 'pass', { geometry: { tp: 4, fp: i > 17 ? 2 : 0, tn: 5, fn: i === 20 ? 1 : 0 }, temporalErrorMs: i / 10, receiver: { position: { kept: 4, of: 4 }, material: { kept: i > 10 ? 2 : 3, of: 3 } } })], { purpose: 'geometry-check', profile: 'metric' });
  add('cross-file', 6, (_i, id) => [sampleReceipt(id, 1, 'fail')]);
  add('ci', 8, (i, id) => [sampleReceipt(id, 1, i === 8 ? 'contaminated' : 'pass', { cost: i === 3 ? null : { micros: 5_000, currency: i === 4 ? 'EUR' : 'USD', priceSource: 'invented-prices', pricedAt: '2026-01-06T00:00:00Z' } })], { approval: 'sample-approval-2' });
  add('security', 20, (i, id) => [sampleReceipt(id, 1, i === 7 ? 'fail' : 'pass')]);
  receipts.push(structuredClone(receipts[3]!));
  return {
    schema: BUNDLE_SCHEMA, assignments, receipts,
    approvals: [{ id: 'sample-approval-1', approvedBy: 'owner', commit: PRODUCT_SHA, at: '2026-01-01T00:00:00Z', expiresAt: null, revokedAt: null }, { id: 'sample-approval-2', approvedBy: 'owner', commit: PRODUCT_SHA, at: '2026-01-01T00:00:00Z', expiresAt: '2026-01-08T00:00:00Z', revokedAt: null }],
    milestones: [{ id: 'invented-milestone', issuesClosed: 3, issues: 5 }],
  };
}
