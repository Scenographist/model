/**
 * Reads the release documents of the Scenographist product: deployment receipts,
 * release evidence, the preflight report and the release pair.
 *
 * The product owns these formats (scripts/deployment/ and shared/release.ts).
 * Nothing new is defined here. The rules are repeated because this repository
 * has no runtime dependency on the product, and `product-conformance.test.ts`
 * compares them with the product's own code at the pinned commit.
 */
import { sha256 } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';

export const RECEIPT_SCHEMA = 'sceno.intelligence.deployment-receipt/v1';
export const EVIDENCE_SCHEMA = 'sceno.intelligence.release-evidence/v1';
export const API_CONTRACT = 'scenographist.api/v1';
export const CAPABILITY_VERSION = 'scenographist.capabilities/v1';
export const HEALTH_CODES = [
  'SMOKE_HEALTH', 'SMOKE_ENVIRONMENT', 'SMOKE_ANONYMOUS_API', 'SMOKE_SHELL', 'SMOKE_BUILD_ID', 'SMOKE_RELEASE_PAIR', 'SMOKE_STALE_BUNDLE', 'SMOKE_BROKEN_SCRIPT', 'SMOKE_DEEP_LINK',
  'SMOKE_NOT_HYDRATED', 'SMOKE_HYDRATION_UNAVAILABLE', 'SMOKE_EXPECTED_BUILD', 'SMOKE_EXPECTED_PAIR', 'SMOKE',
] as const;
export const ROLLBACK_REASONS = ['d1-migrations-added', 'durable-object-migrations-added', 'history-diverged', 'same-release'] as const;
const STATIC_CHECKS = ['health', 'unauthorized', 'spa', 'buildId', 'asset', 'deepLink'] as const;

export interface Migrations { readonly d1Count: number; readonly d1Digest: string; readonly durableObjectCount: number; readonly durableObjectDigest: string }
export interface Build { readonly buildId: string; readonly entry: string; readonly entrySha256: string }
export interface IdentityReceipt { readonly schema: typeof RECEIPT_SCHEMA; readonly mode: 'fixture'; readonly kind: 'identity'; readonly commit: string; readonly build: Build; readonly migrations: Migrations; readonly digest: string }
export interface Health {
  readonly outcome: 'passed' | 'failed'; readonly code: (typeof HEALTH_CODES)[number] | null; readonly releasePair: 'compatible' | 'incompatible' | 'unknown' | null;
  readonly checks: Readonly<Record<(typeof STATIC_CHECKS)[number], boolean>> & { readonly hydration: 'passed' | 'not-run' };
}
export interface HealthReceipt extends Health { readonly schema: typeof RECEIPT_SCHEMA; readonly mode: 'fixture'; readonly kind: 'health'; readonly release: string; readonly environment: string; readonly origin: 'loopback'; readonly digest: string }
export interface RollbackReceipt {
  readonly schema: typeof RECEIPT_SCHEMA; readonly mode: 'fixture'; readonly kind: 'rollback'; readonly current: string; readonly target: string; readonly verdict: 'code-only' | 'blocked';
  readonly reasons: readonly (typeof ROLLBACK_REASONS)[number][]; readonly d1Added: readonly string[]; readonly durableObjectsAdded: number; readonly digest: string;
}
export type Receipt = IdentityReceipt | HealthReceipt | RollbackReceipt;
export interface D1Entry { readonly name: string; readonly sha256: string }

/** Sorted keys, no white space. The product's own form, so it stays separate from `canonicalJson`. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as JsonObject)[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export const receiptDigest = (value: Readonly<Record<string, unknown>>): string => { const { digest: _digest, ...rest } = value; return sha256(canonical(rest)); };
export const sealReceipt = <T extends object>(body: T): T & { digest: string } => ({ ...body, digest: receiptDigest(body as Record<string, unknown>) });
const byName = (a: D1Entry, b: D1Entry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
export const migrationState = (d1: readonly D1Entry[], durableObjects: readonly unknown[]): Migrations => ({
  d1Count: d1.length, d1Digest: sha256(canonical([...d1].sort(byName).map((e) => [e.name, e.sha256]))), durableObjectCount: durableObjects.length, durableObjectDigest: sha256(canonical(durableObjects)),
});

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const matches = (re: RegExp, v: unknown): v is string => typeof v === 'string' && re.test(v);
const closed = (v: unknown, keys: readonly string[]): v is Record<string, unknown> => isPlainObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const HEAD = ['schema', 'mode', 'kind', 'digest'] as const;

const goodBuild = (b: unknown): boolean => closed(b, ['buildId', 'entry', 'entrySha256']) && matches(/^[A-Za-z0-9._-]{1,64}$/, b['buildId']) && matches(/^\/[^/\\?#][^\\?#]*$/, b['entry']) && matches(HEX64, b['entrySha256']);
const goodMigrations = (m: unknown): boolean => closed(m, ['d1Count', 'd1Digest', 'durableObjectCount', 'durableObjectDigest']) && count(m['d1Count']) && count(m['durableObjectCount']) && matches(HEX64, m['d1Digest']) && matches(HEX64, m['durableObjectDigest']);

function goodHealth(v: Record<string, unknown>): boolean {
  const c = v['checks'];
  if (!closed(c, [...STATIC_CHECKS, 'hydration']) || !STATIC_CHECKS.every((k) => typeof c[k] === 'boolean') || !['passed', 'not-run'].includes(c['hydration'] as string)) return false;
  if (!(v['code'] === null || (HEALTH_CODES as readonly unknown[]).includes(v['code'])) || ![null, 'compatible', 'incompatible', 'unknown'].includes(v['releasePair'] as string | null)) return false;
  return v['outcome'] === 'passed' ? v['code'] === null && STATIC_CHECKS.every((k) => c[k] === true) : v['outcome'] === 'failed' && v['code'] !== null;
}
function goodRollback(v: Record<string, unknown>): boolean {
  const { reasons, d1Added, verdict, durableObjectsAdded } = v;
  const sorted = (list: unknown, item: (x: unknown) => boolean): list is string[] => Array.isArray(list) && list.every(item) && canonical(list) === canonical([...list].sort());
  if (!matches(HEX64, v['current']) || !matches(HEX64, v['target']) || !count(durableObjectsAdded)) return false;
  if (!sorted(reasons, (r) => (ROLLBACK_REASONS as readonly unknown[]).includes(r)) || new Set(reasons).size !== reasons.length) return false;
  if (!sorted(d1Added, (n) => matches(/^\d{1,9}_[A-Za-z0-9_.-]{1,200}\.sql$/, n))) return false;
  return verdict === (reasons.some((r) => r !== 'same-release') ? 'blocked' : 'code-only') && d1Added.length > 0 === reasons.includes('d1-migrations-added')
    && durableObjectsAdded > 0 === reasons.includes('durable-object-migrations-added') && reasons.includes('same-release') === (v['current'] === v['target']);
}

/** True for a receipt that the product's `validateReceipt` accepts. */
export function isReceipt<K extends Receipt['kind']>(value: unknown, kind: K): value is Extract<Receipt, { kind: K }> {
  if (!isPlainObject(value) || value['schema'] !== RECEIPT_SCHEMA || value['mode'] !== 'fixture' || value['kind'] !== kind || !matches(HEX64, value['digest']) || receiptDigest(value) !== value['digest']) return false;
  if (kind === 'identity') return closed(value, [...HEAD, 'commit', 'build', 'migrations']) && matches(HEX40, value['commit']) && goodBuild(value['build']) && goodMigrations(value['migrations']);
  if (kind === 'health') return closed(value, [...HEAD, 'release', 'environment', 'origin', 'outcome', 'code', 'checks', 'releasePair']) && matches(HEX64, value['release']) && matches(/^[a-z][a-z0-9-]{0,31}$/, value['environment']) && value['origin'] === 'loopback' && goodHealth(value);
  return kind === 'rollback' && closed(value, [...HEAD, 'current', 'target', 'verdict', 'reasons', 'd1Added', 'durableObjectsAdded']) && goodRollback(value);
}

/** The product's verdict on a health result. Only "verified" is good enough to call a release healthy. */
export const qualify = (h: Health): 'verified' | 'failed' | 'inconclusive' =>
  (h.outcome === 'failed' || h.releasePair === 'incompatible' ? 'failed' : h.releasePair === 'compatible' && h.checks.hydration === 'passed' ? 'verified' : 'inconclusive');

export interface SimulatedEvidence { readonly schema: typeof EVIDENCE_SCHEMA; readonly evidence: 'simulated'; readonly qualification: 'fixture-only'; readonly kind: Receipt['kind']; readonly sourceReceipt: string; readonly digest: string }
/** The product's evidence document for a local receipt. It can never say that something was observed. */
export const simulatedEvidence = (r: Receipt): SimulatedEvidence => sealReceipt({ schema: EVIDENCE_SCHEMA, evidence: 'simulated', qualification: 'fixture-only', kind: r.kind, sourceReceipt: r.digest } as const);

export interface PreflightReport {
  readonly target: 'local' | 'preview' | 'production'; readonly ok: boolean; readonly remote: 'not-checked' | 'verified' | 'incomplete';
  readonly findings: readonly { readonly code: string; readonly level: 'error' | 'warning' | 'info'; readonly field: string; readonly message: string }[]; readonly migrationDigest?: string;
}
export function isPreflight(v: unknown): v is PreflightReport {
  if (!isPlainObject(v)) return false;
  const { migrationDigest, ...rest } = v;
  return closed(rest, ['target', 'ok', 'remote', 'findings']) && (migrationDigest === undefined || matches(HEX64, migrationDigest)) && ['local', 'preview', 'production'].includes(rest['target'] as string) && typeof rest['ok'] === 'boolean'
    && ['not-checked', 'verified', 'incomplete'].includes(rest['remote'] as string) && Array.isArray(rest['findings']) && rest['findings'].length <= 1000
    && rest['findings'].every((f) => closed(f, ['code', 'level', 'field', 'message']) && ['error', 'warning', 'info'].includes(f['level'] as string) && ['code', 'field', 'message'].every((k) => typeof f[k] === 'string'))
    // The product sets `ok` from its findings.
    && rest['ok'] === !rest['findings'].some((f) => (f as { level: string }).level === 'error');
}
/** The exit code of the product's preflight: 0 only when a remote target was really compared. */
export const preflightExit = (r: PreflightReport): 0 | 1 | 2 => (!r.ok ? 1 : r.target !== 'local' && r.remote !== 'verified' ? 2 : 0);

export interface ReleaseRecord { readonly component: 'frontend' | 'api'; readonly artifactId: string | null; readonly revision: string | null; readonly builtAt: string | null; readonly apiContract: string | null; readonly capabilityContract: string | null }
export interface Pair { readonly state: 'compatible' | 'incompatible' | 'unknown'; readonly reason: string }
/** Whether a frontend and an API that say this about themselves belong together. */
export function releasePair(frontend: ReleaseRecord, api: ReleaseRecord): Pair {
  // Like the product, an empty or absent field is an unknown one.
  const differ = (k: 'apiContract' | 'capabilityContract'): boolean => Boolean(frontend[k] && api[k]) && frontend[k] !== api[k];
  const mismatch = differ('apiContract') ? 'api_contract_mismatch' : differ('capabilityContract') ? 'capability_contract_mismatch'
    : api.apiContract && api.apiContract !== API_CONTRACT ? 'api_contract_unsupported' : api.capabilityContract && api.capabilityContract !== CAPABILITY_VERSION ? 'capability_contract_unsupported' : null;
  if (mismatch) return { state: 'incompatible', reason: mismatch };
  const known = [frontend, api].every((r) => [r.artifactId, r.revision, r.builtAt, r.apiContract, r.capabilityContract].every(Boolean));
  return known ? { state: 'compatible', reason: 'contracts_match' } : { state: 'unknown', reason: 'attribution_unknown' };
}
