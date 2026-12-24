// The published contracts, as text. The TypeScript sources are the origin.
import { canonicalJson, type Schema } from '../../../core/json-schema.ts';
import { DIGEST, object, oneOf, list, REF, text, UTC } from '../../architecture/catalog/index.ts';
import { publish } from '../planner/contracts.ts';
import { PINNED_BUILD_COMMAND, READS, STAGE_ONLY_COMMAND } from './adapter.ts';
import { TEMPLATES } from './fragment.ts';
import { EVIDENCE_SCHEMA } from './product.ts';
import { LIMITS, PHASES, PROTECTED_WORKERS, RECEIPT_SCHEMA_ID, RECIPES } from './release.ts';

const evidence = (kind: string): Schema => object({ schema: { const: EVIDENCE_SCHEMA }, evidence: { const: 'simulated' }, qualification: { const: 'fixture-only' }, kind: { const: kind }, sourceReceipt: DIGEST, digest: DIGEST });
export const RELEASE_RECEIPT_SCHEMA: Schema = object({
  schema: { const: RECEIPT_SCHEMA_ID }, evidence: { const: 'simulated' }, releaseRef: REF, packetDigest: DIGEST, recipe: oneOf(...RECIPES), environment: { const: 'development' }, worker: text('^[a-z0-9][a-z0-9_-]*$', 63),
  sourceCommit: text('^[0-9a-f]{40}$', 40), artifactDigest: DIGEST, versionRef: REF, deploymentDigest: DIGEST, identityDigest: DIGEST, healthDigest: DIGEST,
  productEvidence: object({ identity: evidence('identity'), health: evidence('health') }), entries: list(REF, 3, { minItems: 1 }), preparedAt: UTC, healthyAt: UTC, digest: DIGEST,
});

export const contracts = (): Record<string, string> => ({
  'release-receipt.schema.json': publish(RELEASE_RECEIPT_SCHEMA),
  'release.json': `${canonicalJson({ phases: PHASES, recipes: RECIPES, limits: LIMITS, protectedWorkers: PROTECTED_WORKERS, buildCommand: PINNED_BUILD_COMMAND, deployCommand: STAGE_ONLY_COMMAND, reads: READS, bodies: TEMPLATES }, 1)}\n`,
});
