// Values for made-up examples. None of them comes from a real account.
import type { JsonObject } from '../../../core/json-schema.ts';

export const AT = '2026-01-01T00:00:00.000Z';
export const exampleRef = (name: string): string => `ref_${`example-${name}`.padEnd(20, '0')}`;
export const exampleCursor = (name: string): string => `cur_${`example-${name}`.padEnd(20, '0')}`;
export const REQUEST = '00000000-0000-4000-8000-000000000001';

const result = (more: JsonObject): JsonObject => ({ v: 1, requestId: REQUEST, evidenceRefs: [], observedAt: AT, warnings: [], auditId: exampleRef('audit'), ...more });
export const request = (target: string, more: JsonObject = {}): JsonObject => ({ v: 1, requestId: REQUEST, target: exampleRef(target), ...more });
/** The pair that every offline operation needs. The refusal does not say whether the target exists. */
export const pair = (asked: JsonObject, data: JsonObject, more: JsonObject = {}) => [
  { name: 'success' as const, request: asked, result: result({ status: 'ok', data, evidenceRefs: [exampleRef('evidence')], ...more }) },
  { name: 'refusal' as const, request: asked, result: result({ status: 'denied', error: { code: 'DENIED', retryable: false } }) },
];
