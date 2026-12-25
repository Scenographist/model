/**
 * Whether a paired release may go out, and whether an earlier one may come back.
 * Everything here is pure. A finding is only a code: `stop` ends the case, and
 * `review` needs a person who confirms that very code.
 *
 * A Worker deployment moves code. It restores no database, no Durable Object and
 * no Pages site, so each of those has its own rule and its own way out.
 */
import { canonicalJson, isPlainObject } from '../../../core/json-schema.ts';
import { canonical, isReceipt, migrationState, qualify, RECEIPT_SCHEMA, releasePair, sealReceipt, type D1Entry, type IdentityReceipt, type ReleaseRecord, type RollbackReceipt } from '../dev-release/index.ts';
import { parseTime, type Binding, type Value } from '../planner/index.ts';
import { compareClasses, compareD1, workerCompatibility } from '../state-changes/index.ts';

/** What one commit was built into. The registry of releases has it, never the caller. */
export interface Package {
  readonly commit: string;
  readonly identity: IdentityReceipt;
  readonly d1: readonly D1Entry[];
  readonly classes: readonly unknown[];
  readonly api: { readonly artifactDigest: string; readonly record: ReleaseRecord };
  readonly web: { readonly artifactDigest: string; readonly record: ReleaseRecord; readonly assets: readonly string[] };
}
export interface StoredState { readonly d1: readonly D1Entry[]; readonly classes: readonly unknown[] }

export function packageProblems(p: Package, commit: string): string[] {
  if (!isReceipt(p.identity, 'identity')) return ['IDENTITY'];
  const own = (r: ReleaseRecord, component: string): boolean => r.component === component && r.revision === commit;
  return [
    ...(p.commit === commit && p.identity.commit === commit ? [] : ['COMMIT']), ...(canonical(migrationState(p.d1, p.classes)) === canonical(p.identity.migrations) ? [] : ['MIGRATIONS']),
    ...(own(p.api.record, 'api') && own(p.web.record, 'frontend') ? [] : ['RECORD']), ...(p.web.assets.length && p.web.assets.includes(p.identity.build.entry) ? [] : ['ASSETS']),
  ];
}
export const sameState = (a: StoredState, b: StoredState): boolean => canonical(migrationState(a.d1, a.classes)) === canonical(migrationState(b.d1, b.classes));

/** The product's own `rollbackReceipt`: could the code of `target` run over `current`? Migrations are never taken back. */
export function rollbackReceipt(current: Pick<Package, 'identity' | 'd1' | 'classes'>, target: Pick<Package, 'identity' | 'd1' | 'classes'>): RollbackReceipt {
  for (const s of [current, target]) if (!isReceipt(s.identity, 'identity') || canonical(migrationState(s.d1, s.classes)) !== canonical(s.identity.migrations)) throw new Error('a history does not match its identity receipt');
  const d1 = compareD1(target.d1, current.d1);
  const objects = Math.max(0, current.classes.length - target.classes.length);
  const reasons: RollbackReceipt['reasons'][number][] = [
    ...(d1.additions.length ? ['d1-migrations-added' as const] : []), ...(objects ? ['durable-object-migrations-added' as const] : []),
    ...(d1.findings.length || compareClasses(target.classes, current.classes).length ? ['history-diverged' as const] : []), ...(current.identity.digest === target.identity.digest ? ['same-release' as const] : []),
  ];
  return sealReceipt({
    schema: RECEIPT_SCHEMA, mode: 'fixture', kind: 'rollback', current: current.identity.digest, target: target.identity.digest, verdict: reasons.some((r) => r !== 'same-release') ? 'blocked' : 'code-only',
    reasons, d1Added: [...d1.additions].sort(), durableObjectsAdded: objects,
  } as const);
}

/** What a person has to do when this path cannot help. */
export const NEEDS = [
  'FORWARD_FIX', 'RESTORE_DATABASE', 'RECONCILE_DATABASE', 'MIGRATE_FIRST', 'FULL_DEPLOY', 'REDEPLOY_WORKER', 'REDEPLOY_FRONTEND', 'ROLL_BACK_BOTH', 'ROLL_BACK', 'IDENTIFY_RELEASE', 'VERIFY_RELEASE_FIRST', 'LOOK_AT_PROVIDER',
] as const;
export type Need = (typeof NEEDS)[number];
type Level = 'stop' | 'review';
const RULES = {
  SERVING_UNKNOWN: ['stop', ['IDENTIFY_RELEASE']], SPLIT_TRAFFIC: ['stop', ['LOOK_AT_PROVIDER']], NOT_KNOWN_GOOD: ['stop', ['VERIFY_RELEASE_FIRST']], BASELINE_NOT_SERVING: ['stop', ['VERIFY_RELEASE_FIRST']], SAME_RELEASE: ['stop', []],
  STATE_UNKNOWN: ['stop', ['RECONCILE_DATABASE']], MIGRATION_DRIFT: ['stop', ['RECONCILE_DATABASE']], MIGRATIONS_PENDING: ['stop', ['MIGRATE_FIRST']], CLASS_MIGRATION: ['stop', ['FULL_DEPLOY']],
  DATABASE_AHEAD: ['stop', ['FORWARD_FIX', 'RESTORE_DATABASE']], HISTORY_DIVERGED: ['stop', ['FORWARD_FIX', 'RECONCILE_DATABASE']], CLASSES_AHEAD: ['stop', ['FORWARD_FIX']],
  BINDING_INCOMPATIBLE: ['stop', ['FORWARD_FIX']], BINDING_GONE: ['stop', ['FORWARD_FIX']], SECRET_CHANGED: ['stop', ['FORWARD_FIX']], VERSION_GONE: ['stop', ['REDEPLOY_WORKER']], VERSION_CHANGED: ['stop', ['REDEPLOY_WORKER']],
  FRONTEND_GONE: ['stop', ['REDEPLOY_FRONTEND']], FRONTEND_OTHER_API: ['stop', ['REDEPLOY_FRONTEND']], ASSETS_UNKNOWN: ['stop', ['LOOK_AT_PROVIDER']], ASSETS_MISSING: ['stop', ['REDEPLOY_FRONTEND']],
  PAIR_INCOMPATIBLE: ['stop', ['ROLL_BACK_BOTH']], OLD_CLIENTS_BREAK: ['stop', ['FORWARD_FIX']],
  OPEN_TABS_BREAK: ['review', []], OPEN_TABS_LOSE_ASSETS: ['review', []], DATA_UNUSED: ['review', []], UNTRIED_PAIR: ['review', []], NO_WAY_BACK: ['review', []], GAP_BETWEEN_SIDES: ['review', []], SETTINGS_GO_BACK: ['review', []], OLD_BINDING_RETURNS: ['review', []], MIGRATED_AHEAD: ['review', []], FIXES_FORWARD: ['review', []],
} as const satisfies Record<string, readonly [Level, readonly Need[]]>;
export type FindingCode = keyof typeof RULES;
export const FINDING_CODES = Object.keys(RULES).sort() as FindingCode[];
export interface Finding { readonly code: FindingCode; readonly level: Level }
export const findingsOf = (codes: readonly FindingCode[]): Finding[] => [...new Set(codes)].sort().map((code) => ({ code, level: RULES[code][0] }));
export const needsOf = (findings: readonly Finding[]): Need[] => [...new Set(findings.flatMap((f): readonly Need[] => RULES[f.code][1]))].sort();

/** One version that has traffic, or that should get it. */
export interface VersionFacts { readonly versionRef: string; readonly value: Value; readonly unknownFields: readonly string[]; /** A secret changed after this version was made. */ readonly secretSince: boolean }
export interface WebFacts { readonly releaseRef: string; readonly commit: string | null; readonly value: Value; readonly unknownFields: readonly string[]; /** Assets that do not answer. Null when nobody could ask. */ readonly missing: readonly string[] | null }
export interface Live {
  readonly versions: readonly { readonly percentage: number; readonly facts: VersionFacts; readonly pkg: Package | null; /** Among the newest versions, the only ones that traffic can be sent to. */ readonly reachable: boolean }[];
  readonly web: { readonly facts: WebFacts; readonly pkg: Package | null } | null;
  readonly state: StoredState | null;
}
export interface Target { readonly api: Package; readonly web: Package; readonly version: VersionFacts | null; readonly release: WebFacts | null }

const main = <T extends { readonly percentage: number }>(list: readonly T[]): T | undefined => [...list].sort((a, b) => b.percentage - a.percentage)[0];
const compatible = (web: Package, api: Package): boolean => releasePair(web.web.record, api.api.record).state === 'compatible';
const bindingsOf = (v: Value): readonly Binding[] => v['bindings'] as readonly Binding[];
/** Only bindings: the histories of classes are compared on their own. */
function bindingCodes(from: Value, to: Value, back: boolean): FindingCode[] {
  const codes = workerCompatibility({ classes: [], bindings: bindingsOf(from), classBindings: [] }, { classes: [], bindings: bindingsOf(to), classBindings: [] }).findings;
  // An older version does not know a store that was added since. Its data stays, unused.
  return codes.map((c) => (back && c === 'DATA_BINDING_REMOVED' ? 'DATA_UNUSED' : 'BINDING_INCOMPATIBLE'));
}
/** What else an older version brings back with its code. */
function oldCodes(from: Value, to: Value): FindingCode[] {
  const settings = (v: Value): string => canonicalJson([v['compatibilityDate'] ?? null, [...(v['compatibilityFlags'] as readonly string[])].sort(), bindingsOf(v).filter((b) => b.type === 'var-digest').map((b) => `${b.name} ${String(b.ref)}`).sort()]);
  const now = new Set(bindingsOf(from).map((b) => b.name));
  return [...(settings(from) === settings(to) ? [] : ['SETTINGS_GO_BACK' as const]), ...(bindingsOf(to).some((b) => b.type !== 'var-digest' && !now.has(b.name)) ? ['OLD_BINDING_RETURNS' as const] : [])];
}
/** Whether this version could get all traffic again if `from` had to go. */
export const comesBack = (v: VersionFacts | null, pkg: Package, from: VersionFacts | null): boolean => !versionCodes(v, pkg).length && v !== null && (from === null || !bindingCodes(from.value, v.value, true).includes('BINDING_INCOMPATIBLE'));
/** What stands between the stored data as it is and older code. */
function backwards(state: StoredState, target: Package): FindingCode[] {
  const d1 = compareD1(target.d1, state.d1);
  return [
    ...(d1.additions.length ? ['DATABASE_AHEAD' as const] : []), ...(state.classes.length > target.classes.length ? ['CLASSES_AHEAD' as const] : []),
    ...(d1.findings.length || compareClasses(target.classes, state.classes).length ? ['HISTORY_DIVERGED' as const] : []),
  ];
}
function versionCodes(v: VersionFacts | null, pkg: Package): FindingCode[] {
  if (!v) return ['VERSION_GONE'];
  const gone = v.unknownFields.some((f) => f.startsWith('/bindings/'));
  return [
    ...(gone ? ['BINDING_GONE' as const] : []), ...(v.secretSince ? ['SECRET_CHANGED' as const] : []),
    ...(v.value['artifactDigest'] !== pkg.api.artifactDigest || v.value['sourceCommit'] !== pkg.commit || v.unknownFields.some((f) => !f.startsWith('/bindings/')) ? ['VERSION_CHANGED' as const] : []),
  ];
}
function webCodes(w: WebFacts | null, pkg: Package, worker: unknown): FindingCode[] {
  if (!w || w.unknownFields.length || w.value['artifactDigest'] !== pkg.web.artifactDigest || w.value['buildId'] !== pkg.identity.build.buildId) return ['FRONTEND_GONE'];
  return [...(w.value['apiWorker'] === worker ? [] : ['FRONTEND_OTHER_API' as const]), ...(w.missing === null ? ['ASSETS_UNKNOWN' as const] : w.missing.length ? ['ASSETS_MISSING' as const] : [])];
}

export type Coverage = 'worker-only' | 'paired' | 'none';
/** Which rollback from one paired release to another could work, judged by what the two were built from. */
export function rollbackCoverage(from: { readonly api: Package; readonly web: Package }, to: { readonly api: Package; readonly web: Package }, frontendStored: boolean): Coverage {
  if (backwards(from.api, to.api).length) return 'none';
  if (compatible(from.web, to.api)) return 'worker-only';
  return frontendStored && compatible(to.web, to.api) ? 'paired' : 'none';
}

/** Migrations go first, so for a while the database is newer than the code that serves. Only additions, and no new class. */
const migratedAhead = (state: StoredState, pkg: Package): boolean => !compareD1(pkg.d1, state.d1).findings.length && canonicalJson(state.classes) === canonicalJson(pkg.classes);
/** The state of a release that serves people, on its own: one version, a known pair, and data that fits it. */
export function assessServing(live: Live, purpose: 'verify' | 'promote' | 'rollback' = 'verify'): FindingCode[] {
  const top = main(live.versions);
  if (!top?.pkg || !live.web?.pkg) return ['SERVING_UNKNOWN'];
  const worker = top.facts.value['worker'];
  return [
    ...(live.versions.length > 1 ? ['SPLIT_TRAFFIC' as const] : []), ...versionCodes({ ...top.facts, secretSince: false }, top.pkg), ...webCodes(live.web.facts, live.web.pkg, worker),
    ...(!live.state ? ['STATE_UNKNOWN' as const] : sameState(live.state, top.pkg) ? [] : purpose === 'verify' && migratedAhead(live.state, top.pkg) ? ['MIGRATED_AHEAD' as const] : ['MIGRATION_DRIFT' as const]), ...(compatible(live.web.pkg, top.pkg) ? [] : ['PAIR_INCOMPATIBLE' as const]),
  ];
}

/**
 * May this release go out over what serves now? The API goes first, so the frontend that serves now must understand it.
 * A fix during an incident may also start from a split or from a release that is not healthy: often it is the only way out.
 */
export function assessPromotion(live: Live, target: Target, wayBack: Coverage, fix = false): FindingCode[] {
  const top = main(live.versions);
  if (!top?.pkg || !live.web?.pkg) return ['SERVING_UNKNOWN'];
  const codes: FindingCode[] = [...versionCodes(target.version, target.api)];
  if (fix) codes.push('FIXES_FORWARD');
  else if (live.versions.length > 1) codes.push('SPLIT_TRAFFIC');
  if (!live.state) codes.push('STATE_UNKNOWN');
  else {
    const [ahead, behind] = [compareD1(live.state.d1, target.api.d1), compareD1(target.api.d1, live.state.d1)];
    if (behind.additions.length) codes.push('DATABASE_AHEAD');
    else if (ahead.findings.length) codes.push('HISTORY_DIVERGED');
    else if (ahead.additions.length) codes.push('MIGRATIONS_PENDING');
    if (canonicalJson(live.state.classes) !== canonicalJson(target.api.classes)) codes.push(live.state.classes.length < target.api.classes.length && !compareClasses(live.state.classes, target.api.classes).length ? 'CLASS_MIGRATION' : 'HISTORY_DIVERGED');
  }
  if (target.version) for (const v of live.versions) if (v.facts.versionRef !== target.version.versionRef) codes.push(...bindingCodes(v.facts.value, target.version.value, false));
  if (!compatible(live.web.pkg, target.api)) codes.push('OLD_CLIENTS_BREAK');
  if (!compatible(target.web, target.api)) codes.push('PAIR_INCOMPATIBLE');
  if (wayBack === 'none') codes.push('NO_WAY_BACK');
  if (target.web.commit !== live.web.pkg.commit && lost(live.web.pkg, target.web)) codes.push('OPEN_TABS_LOSE_ASSETS');
  if (live.versions.length === 1 && top.pkg.commit === target.api.commit && live.web.pkg.commit === target.web.commit) codes.push('SAME_RELEASE');
  return codes;
}
/** Pages may stop serving a file that a newer deployment no longer has. */
const lost = (open: Package, next: Package): boolean => open.web.assets.some((a) => !next.web.assets.includes(a));

export type Scope = 'paired' | 'worker-only';
/**
 * May the earlier release come back? `target.web` is the frontend that would serve
 * afterwards: the earlier one, or the present one when only the Worker goes back.
 */
export function assessRollback(live: Live, target: Target, scope: Scope): FindingCode[] {
  const top = main(live.versions);
  if (!top || !live.web) return ['SERVING_UNKNOWN'];
  // A Worker that stays where it is brings no old secret back.
  const stays = target.version !== null && live.versions.length === 1 && top.facts.versionRef === target.version.versionRef;
  const codes: FindingCode[] = [...versionCodes(stays && target.version ? { ...target.version, secretSince: false } : target.version, target.api)];
  if (!live.state) codes.push('STATE_UNKNOWN');
  else {
    codes.push(...backwards(live.state, target.api));
    // Somebody changed the database outside a release, so nobody knows what the older code would find.
    const { state } = live;
    if (!live.versions.some((v) => v.pkg && sameState(state, v.pkg)) && !sameState(state, target.api)) codes.push('MIGRATION_DRIFT');
  }
  if (target.version) for (const v of live.versions) if (v.facts.versionRef !== target.version.versionRef) codes.push(...bindingCodes(v.facts.value, target.version.value, true), ...oldCodes(v.facts.value, target.version.value));
  codes.push(...webCodes(target.release, target.web, top.facts.value['worker']));
  if (!compatible(target.web, target.api)) codes.push('PAIR_INCOMPATIBLE');
  if (scope === 'worker-only' && !live.web.pkg) codes.push('SERVING_UNKNOWN');
  // Without its package nobody can say what the present frontend expects, or what its open tabs will do.
  if (!live.web.pkg) codes.push('OPEN_TABS_BREAK');
  else {
    if (!compatible(live.web.pkg, target.api)) codes.push('OPEN_TABS_BREAK');
    if (lost(live.web.pkg, target.web)) codes.push('OPEN_TABS_LOSE_ASSETS');
  }
  if (scope === 'worker-only' && target.web.commit !== target.api.commit) codes.push('UNTRIED_PAIR');
  if (scope === 'paired' && gap(live, target)) codes.push('GAP_BETWEEN_SIDES');
  return codes;
}
const webFirstFits = (live: Live, target: Target): boolean => live.versions.every((v) => v.pkg !== null && compatible(target.web, v.pkg));
const apiFirstFits = (live: Live, target: Target): boolean => live.web?.pkg != null && compatible(live.web.pkg, target.api);
/** Two products change one after the other. Neither order may leave a pair that does not fit. */
const gap = (live: Live, target: Target): boolean => !webFirstFits(live, target) && !apiFirstFits(live, target);
/** Which side goes back first. People see the frontend, so it goes first when both orders work. */
export const firstBack = (live: Live, target: Target): 'web' | 'worker' => (webFirstFits(live, target) || !apiFirstFits(live, target) ? 'web' : 'worker');

/** Approved by the people who own the service. A case keeps the copy it was opened with. */
export interface Limits {
  readonly revision: string;
  /** Percentages of the new version, rising to 100. */
  readonly stages: readonly number[];
  readonly soakMs: number;
  /** Health that has not come by then is overdue. */
  readonly healthMs: number;
  readonly recoveryMs: number;
  readonly knownGoodMs: number;
  readonly minRequests: number;
  readonly maxErrorPpm: number;
  readonly maxP95Ms: number;
  readonly maxOldClientErrorPpm: number;
}
/** What a separate probe saw. It is evidence only for the time and version it names. */
export interface Probe {
  readonly at: string;
  readonly frontend: ReleaseRecord;
  readonly api: ReleaseRecord;
  /** The product's own health receipt. It has no time and names only the frontend, so the probe says when and against which Worker version it was made. */
  readonly receipt: unknown;
  readonly receiptOf: { readonly digest: string; readonly at: string; readonly versionRef: string } | null;
  readonly window: {
    readonly versionRef: string; readonly from: string; readonly to: string; readonly requests: number; readonly errors: number; readonly p95Ms: number;
    /** From tabs that still run an earlier frontend. */
    readonly oldClientRequests: number; readonly oldClientErrors: number;
  };
}
export type Verdict = { readonly state: 'pass' | 'wait' | 'fail'; readonly code: string };
const COUNTS = ['requests', 'errors', 'p95Ms', 'oldClientRequests', 'oldClientErrors'] as const;
const ppm = (part: number, all: number): number => (all ? (part * 1_000_000) / all : 0);

/**
 * `traffic` looks at the numbers of one version. `release` also wants both
 * identities and the product's health receipt. Bad numbers count as soon as there
 * are enough of them, and good ones only after the whole soak time.
 */
export function judge(p: Probe | null, q: { readonly gate: 'traffic' | 'release'; readonly versionRef: string; readonly api: Package; readonly web: Package; readonly environment: string; readonly since: number; readonly now: number; readonly limits: Limits }): Verdict {
  const wait = (code: string): Verdict => (q.now - q.since >= q.limits.healthMs ? { state: 'fail', code: 'HEALTH_OVERDUE' } : { state: 'wait', code });
  const fail = (code: string): Verdict => ({ state: 'fail', code });
  const w = p?.window;
  if (!p || !isPlainObject(w) || !COUNTS.every((k) => Number.isSafeInteger(w[k]) && (w[k] as number) >= 0) || p.window.errors > p.window.requests || p.window.oldClientErrors > p.window.oldClientRequests) return wait('HEALTH_MISSING');
  const [at, from, to] = [parseTime(p.at), parseTime(p.window.from), parseTime(p.window.to)];
  // Numbers from before the change, from the future, from too long ago or of another version say nothing about it now.
  if (!(from >= q.since && to >= from && at >= to && at <= q.now && q.now - to <= q.limits.soakMs) || p.window.versionRef !== q.versionRef) return wait('HEALTH_OF_ANOTHER_TIME');
  if (p.window.requests >= q.limits.minRequests) {
    if (ppm(p.window.errors, p.window.requests) > q.limits.maxErrorPpm) return fail('ERROR_RATE');
    if (p.window.p95Ms > q.limits.maxP95Ms) return fail('TOO_SLOW');
    if (ppm(p.window.oldClientErrors, p.window.oldClientRequests) > q.limits.maxOldClientErrorPpm) return fail('OLD_CLIENTS_FAIL');
  }
  if (q.gate === 'release') {
    if (releasePair(p.frontend, p.api).state === 'incompatible') return fail('PAIR_INCOMPATIBLE');
    if (canonicalJson(p.api) !== canonicalJson(q.api.api.record) || canonicalJson(p.frontend) !== canonicalJson(q.web.web.record)) return wait('IDENTITY_NOT_SEEN');
    if (!isReceipt(p.receipt, 'health') || p.receipt.release !== q.web.identity.digest || p.receipt.environment !== q.environment) return wait('HEALTH_RECEIPT_INVALID');
    const made = p.receiptOf;
    const madeAt = made ? parseTime(made.at) : NaN;
    if (!made || made.digest !== p.receipt.digest || made.versionRef !== q.versionRef || !(madeAt >= q.since && madeAt <= at && q.now - madeAt <= q.limits.soakMs)) return wait('HEALTH_OF_ANOTHER_TIME');
    const verdict = qualify(p.receipt);
    if (verdict === 'failed') return fail('UNHEALTHY');
    if (verdict === 'inconclusive') return wait('HEALTH_INCONCLUSIVE');
  }
  if (p.window.requests < q.limits.minRequests) return wait('TOO_FEW_REQUESTS');
  if (to - from < q.limits.soakMs) return wait('SOAKING');
  // A limit counts whether or not somebody looked in between.
  return q.now - q.since > q.limits.healthMs ? fail('HEALTH_OVERDUE') : { state: 'pass', code: 'HEALTHY' };
}
