// The published contracts, as text. The TypeScript sources are the origin.
import { canonicalJson, type Schema } from '../../../core/json-schema.ts';
import { DIGEST, ENVIRONMENTS, list, object, oneOf, REF, text, UTC } from '../../architecture/catalog/index.ts';
import { publish } from '../planner/contracts.ts';
import { KINDS } from '../planner/index.ts';
import { EDGE_KINDS, READS } from './adapter.ts';
import { REVIEW_ID } from './changes.ts';
import { TEMPLATES } from './fragment.ts';

const CODE = text('^[A-Z][A-Z0-9_]{0,63}$', 64);
const nullable = (s: Schema): Schema => ({ anyOf: [s, { type: 'null' }] });
const VALUE: Schema = { anyOf: EDGE_KINDS.map((k) => KINDS[k].schema) };
export const FINDING_SCHEMA: Schema = object({ code: CODE, level: oneOf('stop', 'review'), refs: list({ anyOf: [REF, { enum: ['unknown', 'none'] }] }, 1000) });
export const REVIEW_SCHEMA: Schema = object({
  schema: { const: REVIEW_ID }, evidence: { const: 'simulated' }, ref: REF, planRef: REF, planDigest: DIGEST, targetRef: REF, kind: oneOf(...EDGE_KINDS), action: oneOf('create', 'update', 'configure'), environment: oneOf(...ENVIRONMENTS),
  scope: object({ permission: nullable(text('^[A-Za-z0-9 :-]{3,80}$', 80)), boundaryRef: REF }), before: nullable(VALUE), after: VALUE,
  changes: list(object({ path: { type: 'string', maxLength: 500 }, change: oneOf('add', 'remove', 'replace'), before: nullable({ type: 'string' }), after: nullable({ type: 'string' }) }), 5000), findings: list(FINDING_SCHEMA, 50), aroundDigest: DIGEST,
  lagSeconds: { type: 'integer', minimum: 0, maximum: 86_400 }, recovery: object({ method: oneOf('new-plan', 'person'), needs: list(CODE, 10) }), expiresAt: UTC, digest: DIGEST,
});
export const CONFIRMATION_SCHEMA: Schema = object({ planRef: REF, reviewRef: REF, codes: list(CODE, 50), principalRef: REF, principalKind: { const: 'human' }, at: UTC });

const operations = EDGE_KINDS.flatMap((kind) => Object.entries(KINDS[kind].operations).map(([action, o]) => ({ id: o.id, kind, action, method: o.method, path: o.path, permission: o.permission, scope: o.scope, risk: 'H', body: (TEMPLATES as Record<string, unknown>)[o.id] ?? null })));
export const contracts = (): Record<string, string> => ({
  'edge-review.schema.json': publish(REVIEW_SCHEMA), 'confirmation.schema.json': publish(CONFIRMATION_SCHEMA), 'recipes.json': `${canonicalJson({ operations, reads: READS } as never, 1)}\n`,
});
