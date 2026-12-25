// The published contracts, as text. The TypeScript sources are the origin.
import { canonicalJson, type Schema } from '../../../core/json-schema.ts';
import { DIGEST, list, object, oneOf, REF, text, UTC, ENVIRONMENTS } from '../../architecture/catalog/index.ts';
import { publish } from '../planner/contracts.ts';
import { KINDS } from '../planner/index.ts';
import { READS, STATE_KINDS, variantProblems } from './adapter.ts';
import { SET_RECEIPT_ID } from './changes.ts';
import { TEMPLATES } from './fragment.ts';
import { MAX_BACKUP_AGE_MS, MIGRATION_PACKET_ID } from './history.ts';

const CODE = text('^[A-Z][A-Z0-9_]{0,63}$', 64);
const FILE = text('^[0-9]{1,9}_[A-Za-z0-9_.-]{1,200}\\.sql$', 215);
export const SET_RECEIPT_SCHEMA: Schema = object({
  schema: { const: SET_RECEIPT_ID }, evidence: { const: 'simulated' }, setRef: REF, status: oneOf('complete', 'partial', 'open', 'failed', 'not-started'),
  members: list(object({ planRef: REF, targetRef: REF, kind: oneOf(...STATE_KINDS), outcome: oneOf('done', 'failed', 'open', 'not-started'), code: CODE, entryRef: { anyOf: [REF, { type: 'null' }] } }), 100), at: UTC, digest: DIGEST,
});
export const MIGRATION_PACKET_SCHEMA: Schema = object({
  schema: { const: MIGRATION_PACKET_ID }, ref: REF, databaseRef: REF, environment: oneOf(...ENVIRONMENTS), sourceCommit: text('^[0-9a-f]{40}$', 40), applied: list(FILE, 1000), appliedDigest: DIGEST, setDigest: DIGEST,
  steps: list(object({ step: { type: 'integer', minimum: 1, maximum: 1000 }, name: FILE, sha256: DIGEST }), 1000, { minItems: 1 }), backupRef: REF, restoreRef: REF, planRef: REF, planDigest: DIGEST, humans: { const: 1 }, script: { const: 'db:migrate:remote' }, expiresAt: UTC,
});

const operations = STATE_KINDS.flatMap((kind) => Object.entries(KINDS[kind].operations).map(([action, o]) => ({
  id: o.id, kind, action, method: o.method, path: o.path, permission: o.permission, available: o.id in TEMPLATES ? 'yes' : action === 'delete' && !variantProblems(kind, 'delete', null).length ? 'simulator' : 'no', body: (TEMPLATES as Record<string, unknown>)[o.id] ?? null,
})));
export const contracts = (): Record<string, string> => ({
  'set-receipt.schema.json': publish(SET_RECEIPT_SCHEMA), 'migration-packet.schema.json': publish(MIGRATION_PACKET_SCHEMA),
  'recipes.json': `${canonicalJson({ operations, reads: READS, maxBackupAgeMs: MAX_BACKUP_AGE_MS } as never, 1)}\n`,
});
