// The shape of a report. One that does not fit is not given out, so nothing of
// a provider's answer can slip into it as text.
import type { Schema } from '../../../core/json-schema.ts';
import { ALIAS, CODE, DIGEST, ENVIRONMENTS, int, list, object, oneOf, REF, RESOURCE_KINDS, STATUSES, text, UTC } from '../../architecture/catalog/index.ts';
import { EDGE_KINDS, EDGE_STATES, NODE_STATES } from '../../inventory/graph/index.ts';
import { EXCEPTIONS_USE, FINDING, SUMMARY } from '../findings/index.ts';
import { UNITS } from '../../signals/analytics/index.ts';

const CODES = list(CODE, 200, { uniqueItems: true }), COUNT = int(0, 100_000), KIND = oneOf(...RESOURCE_KINDS);
const TOOL = text('^[a-z]+\\.[a-z]+$', 40), VARIANT = text('^[a-zA-Z][a-zA-Z0-9-]*$', 40);
/** A name that is not a plain alias, such as a class, is shown by its graph label. */
const NAME = text('^[A-Za-z0-9_$-][A-Za-z0-9._ $/-]*$', 255);
const RELATION = object({ kind: oneOf(...EDGE_KINDS), fromRef: REF, from: NAME, toRef: REF, to: NAME, label: NAME, state: oneOf(...EDGE_STATES) }, ['label']);
export const REPORT_SCHEMA = 'sceno.cloudflare.posture-report/v1';
export const REPORT: Schema = object({
  schema: { const: REPORT_SCHEMA }, ref: REF, project: ALIAS, projectRef: REF, environment: oneOf(...ENVIRONMENTS), startedAt: UTC, finishedAt: UTC, graphDigest: DIGEST, outcome: oneOf('deviations-found', 'no-deviation-seen', 'not-enough-evidence'), open: CODES,
  readings: list(object({ stage: oneOf('discovery', 'configuration', 'telemetry'), tool: TOOL, variant: VARIANT, on: KIND, targetRef: REF, alias: NAME, status: oneOf(...STATUSES, 'not-offered', 'not-asked'), reasons: CODES, reported: CODES, items: COUNT, observedAt: UTC, auditId: REF }, ['reported', 'items', 'observedAt', 'auditId']), 5_000),
  capabilities: list(object({ tool: TOOL, variant: VARIANT, on: KIND, state: oneOf('answered', 'partly', 'not-answered', 'disabled', 'not-offered', 'not-asked', 'none-assigned'), reasons: CODES }), 200),
  resources: list(object({ ref: REF, alias: NAME, kind: KIND, state: oneOf(...NODE_STATES), reasons: CODES }), 5_000),
  relationships: object({ counts: object(Object.fromEntries(EDGE_KINDS.filter((k) => k !== 'owns').map((k) => [k, object(Object.fromEntries(EDGE_STATES.map((s) => [s, COUNT])), EDGE_STATES)]))), unresolved: list(RELATION, 5_000) }),
  measurements: list(object({ series: VARIANT, targetRef: REF, alias: NAME, state: oneOf('measured', 'no-rows', 'unknown', 'not-read'), value: { type: 'number', minimum: 0 }, unit: oneOf(...UNITS), complete: { type: 'boolean' } }, ['value', 'unit']), 5_000),
  assessment: object({ status: oneOf(...STATUSES), reasons: CODES, baselineRef: REF, assessmentRef: REF, rules: list(SUMMARY, 50), findings: list(FINDING, 500), exceptions: EXCEPTIONS_USE }, ['assessmentRef', 'exceptions']), limits: list(text('^[^\\u0000-\\u001f]+$', 200), 10),
});
