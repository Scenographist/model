// The published contracts, as text. The TypeScript sources are the origin.
import { canonicalJson, type Schema } from '../../../core/json-schema.ts';
import { DIGEST, ENVIRONMENTS, list, object, oneOf, REF, text, UTC } from '../../architecture/catalog/index.ts';
import { EVIDENCE_SCHEMA, RECEIPT_SCHEMA, ROLLBACK_REASONS } from '../dev-release/index.ts';
import { publish } from '../planner/contracts.ts';
import { allOperations, KINDS } from '../planner/index.ts';
import { READS } from './adapter.ts';
import { CASE_SCHEMA_ID, KNOWN_GOOD_ID, LIMITS_SCHEMA, PURPOSES, RECEIPT_ID } from './cases.ts';
import fragment, { TEMPLATES } from './fragment.ts';
import { FINDING_CODES, NEEDS } from './rules.ts';

const CODE = text('^[A-Z][A-Z0-9_]{0,63}$', 64);
const COMMIT = text('^[0-9a-f]{40}$', 40);
const nullable = (s: Schema): Schema => ({ anyOf: [s, { type: 'null' }] });
const count = (maximum: number): Schema => ({ type: 'integer', minimum: 0, maximum });
const PAIR = object({ api: COMMIT, web: COMMIT });
/** The formats are the product's. A test holds them against real receipts. */
const receipt = (kind: string, rest: Readonly<Record<string, Schema>>): Schema => object({ schema: { const: RECEIPT_SCHEMA }, mode: { const: 'fixture' }, kind: { const: kind }, ...rest, digest: DIGEST });
const yes: Schema = { type: 'boolean' };
const NAME = text('^\\S+$', 200);
const IDENTITY = receipt('identity', { commit: COMMIT, build: object({ buildId: text('^[A-Za-z0-9._-]+$', 64), entry: text('^/[^/?#][^?#]*$', 300), entrySha256: DIGEST }), migrations: object({ d1Count: count(10_000), d1Digest: DIGEST, durableObjectCount: count(10_000), durableObjectDigest: DIGEST }) });
const HEALTH = receipt('health', {
  release: DIGEST, environment: oneOf(...ENVIRONMENTS), origin: { const: 'loopback' }, outcome: { const: 'passed' }, code: { type: 'null' }, releasePair: { const: 'compatible' },
  checks: object({ health: yes, unauthorized: yes, spa: yes, buildId: yes, asset: yes, deepLink: yes, hydration: { const: 'passed' } }),
});
const ROLLBACK = receipt('rollback', { current: DIGEST, target: DIGEST, verdict: oneOf('code-only', 'blocked'), reasons: list(oneOf(...ROLLBACK_REASONS), ROLLBACK_REASONS.length, { uniqueItems: true }), d1Added: list(NAME, 1_000), durableObjectsAdded: count(10_000) });
const EVIDENCE: Schema = object({ schema: { const: EVIDENCE_SCHEMA }, evidence: { const: 'simulated' }, qualification: { const: 'fixture-only' }, kind: oneOf('identity', 'health', 'rollback'), sourceReceipt: DIGEST, digest: DIGEST });
const IDENTITIES = object({ api: IDENTITY, web: IDENTITY });
const VALUE: Schema = { anyOf: [KINDS['worker.deployment'].schema, KINDS['pages.deployment'].schema] };
const NEED = list(oneOf(...NEEDS), NEEDS.length, { uniqueItems: true });

export const KNOWN_GOOD_SCHEMA: Schema = object({
  schema: { const: KNOWN_GOOD_ID }, evidence: { const: 'simulated' }, ref: REF, environment: oneOf(...ENVIRONMENTS), workerTarget: REF, webTarget: REF, commits: PAIR, versionRef: REF, apiArtifact: DIGEST, versionDigest: DIGEST, releaseRef: REF, webArtifact: DIGEST, healthDigest: DIGEST,
  caseRef: REF, verifiedAt: UTC, expiresAt: UTC, digest: DIGEST,
});
export const RECOVERY_RECEIPT_SCHEMA: Schema = object({
  schema: { const: RECEIPT_ID }, evidence: { const: 'simulated' }, caseRef: REF, packetDigest: DIGEST, purpose: oneOf(...PURPOSES), scope: oneOf('paired', 'worker-only'), environment: oneOf(...ENVIRONMENTS), identity: IDENTITIES, health: HEALTH, rollback: nullable(ROLLBACK),
  productEvidence: list(EVIDENCE, 4), entries: list(REF, 50), knownGood: KNOWN_GOOD_SCHEMA,
  recovery: nullable(object({ startedAt: UTC, tookMs: count(1e12), limitMs: count(1e12), inTime: { type: 'boolean' } })), verifiedAt: UTC, digest: DIGEST,
});
const PACKET: Schema = object({
  purpose: oneOf(...PURPOSES), scope: oneOf('paired', 'worker-only'), environment: oneOf(...ENVIRONMENTS), workerTarget: REF, webTarget: REF, from: nullable(PAIR), to: nullable(PAIR), versionRef: nullable(REF), knownGoodRef: nullable(REF), start: object({ worker: DIGEST, web: DIGEST }),
  steps: list(object({ side: oneOf('worker', 'web'), by: oneOf('tool', 'person'), action: oneOf('deploy', 'rollback'), value: VALUE, digest: DIGEST, gate: oneOf('none', 'traffic', 'release') }), 10), findings: list(object({ code: oneOf(...FINDING_CODES), level: oneOf('stop', 'review') }), 50), needs: NEED,
  coverage: nullable(oneOf('worker-only', 'paired', 'none')), rollback: nullable(ROLLBACK), identities: nullable(IDENTITIES), limits: LIMITS_SCHEMA, incident: nullable(object({ ref: REF, startedAt: UTC })),
});
const STATUS = oneOf('open', 'halted', 'failed', 'verified');
export const CASE_SCHEMA: Schema = object({
  schema: { const: CASE_SCHEMA_ID }, ref: REF, revision: count(1e9), packet: PACKET, packetDigest: DIGEST, status: STATUS, code: CODE, done: count(10), passed: count(10), since: UTC, deployment: REF, readyAt: UTC, oddSince: nullable(UTC), running: nullable(REF), tries: list(object({ step: count(10), planRef: REF, entryRef: REF, code: CODE, at: UTC }), 50), entries: list(REF, 50),
  needs: NEED, history: list(object({ code: CODE, status: STATUS, at: UTC }), 200), receipt: nullable(RECOVERY_RECEIPT_SCHEMA),
});
export const CONFIRMATION_SCHEMA: Schema = object({ planRef: REF, caseRef: REF, codes: list(oneOf(...FINDING_CODES), 50), principalRef: REF, principalKind: { const: 'human' }, at: UTC });

export const SETTLEMENT_SCHEMA: Schema = object({ planRef: REF, caseRef: REF, live: object({ worker: DIGEST, web: DIGEST }), principalRef: REF, principalKind: { const: 'human' }, at: UTC });

const operations = fragment.operations.map((o) => { const id = `${o.tool}/${o.variant}`; const own = allOperations().find((x) => x.id === id); return { id, method: own?.method, path: own?.path, permission: own?.permission, scope: own?.scope, risk: 'H', body: (TEMPLATES as Record<string, unknown>)[id] }; });
export const contracts = (): Record<string, string> => ({
  'recovery-case.schema.json': publish(CASE_SCHEMA), 'known-good.schema.json': publish(KNOWN_GOOD_SCHEMA), 'recovery-receipt.schema.json': publish(RECOVERY_RECEIPT_SCHEMA), 'confirmation.schema.json': publish(CONFIRMATION_SCHEMA), 'settlement.schema.json': publish(SETTLEMENT_SCHEMA), 'limits.schema.json': publish(LIMITS_SCHEMA),
  'recipes.json': `${canonicalJson({ operations, reads: READS, person: [{ step: 'frontend deploy', command: 'cloudflare-pages/README.md of the product' }] } as never, 1)}\n`,
});
