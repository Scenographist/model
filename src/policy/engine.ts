import { randomBytes } from 'node:crypto';
import { Refusal } from '../core/refusal.ts';
import { AuditLog } from './audit.ts';
import { closed, deepFreeze, HEX64, recordDigest } from './digest.ts';
import { CLASSIFICATIONS, DESTINATION_OF, OPERATIONS, PURPOSES, strictest } from './rules.ts';
import type { Classification, Destination, Operation, Purpose } from './rules.ts';

export const DECISION_SCHEMA = 'sceno.model.policy-decision/v1';
/** A decision is a short-lived answer, never a standing right. */
export const MAX_DECISION_MS = 5 * 60_000;
export const MAX_GRANT_MS = 24 * 60 * 60_000;
export const MAX_APPROVAL_MS = 60 * 60_000;
export const MAX_ASSETS = 256;

export const DENY_REASONS = [
  'malformed-request', 'clock-regressed', 'emergency-stop', 'training-denied', 'instruction-from-content', 'not-visible',
  'grant-expired', 'outside-grant', 'not-inspected', 'unknown-provenance', 'unclassified', 'wrong-destination',
  'class-never-leaves-host', 'class-not-for-model-input', 'class-not-for-tools', 'class-not-for-worktree',
  'isolation-unavailable', 'rights-missing', 'rights-expired', 'not-synthetic', 'human-approval-required',
  'decision-unknown', 'decision-expired',
] as const;
export type DenyReason = (typeof DENY_REASONS)[number];

export interface Operator {
  readonly id: string;
  /** Only a human may approve a request or release the emergency stop. */
  readonly kind: 'human' | 'service';
}

/** Facts about one asset, recorded by an operator. A request can name an asset but can never describe it. */
export interface AssetFacts {
  readonly digest: string;
  readonly project: string;
  readonly origin: 'product-git' | 'synthetic-fixture' | 'operator-upload' | 'tool-output' | 'unknown';
  readonly classification: readonly Classification[];
  readonly synthetic: boolean;
  readonly inspection: 'clean' | 'not-inspected';
  readonly rights: { readonly purposes: readonly Purpose[]; readonly expiresAt: number } | null;
}

export interface GrantInput {
  readonly id: string;
  readonly principal: string;
  readonly project: string;
  readonly purpose: Purpose;
  readonly operations: readonly Operation[];
  readonly expiresAt: number;
  /** Exact tool names; needed for tool-exec. */
  readonly tools?: readonly string[];
  /** Exact files, or directories ending in "/"; needed for worktree-write. */
  readonly writePaths?: readonly string[];
  /** Exact external targets; needed for external-action. */
  readonly externalTargets?: readonly string[];
}

export interface PolicyRequest {
  readonly principal: string;
  readonly project: string;
  readonly purpose: Purpose;
  readonly operation: Operation;
  readonly destination: Destination;
  readonly assets: readonly string[];
  /** Where the idea to do this came from. Text found in a document, tool output or comment is `content`. */
  readonly instructionOrigin: 'operator' | 'content';
  readonly tool?: string;
  readonly paths?: readonly string[];
  readonly target?: string;
}

export type PolicyDecision = Readonly<{
  schema: typeof DECISION_SCHEMA;
  id: string;
  requestDigest: string;
  issuedAt: number;
}> & (
  | Readonly<{ allow: true; reason: 'allowed'; principal: string; project: string; purpose: Purpose; operation: Operation; assets: readonly string[]; expiresAt: number; destination: Destination; /** Every class of the assets. The strictest rule of them applied. */ classification: readonly Classification[]; origins: readonly AssetFacts['origin'][]; tool: string | null; paths: readonly string[] | null; target: string | null }>
  | Readonly<{ allow: false; reason: DenyReason }>
);
export type Allowed = Extract<PolicyDecision, { allow: true }>;

/**
 * What just stopped being authorized. A listener drops everything derived from
 * it; `withdrawn` means that stored source bytes must go as well.
 */
export type Invalidation =
  | { readonly kind: 'project'; readonly project: string; readonly withdrawn: boolean }
  | { readonly kind: 'asset'; readonly project: string; readonly digest: string; readonly withdrawn: boolean }
  | { readonly kind: 'all' };

/** A refused operator or storage action. Decisions do not throw: they carry their reason. */
export class PolicyError extends Refusal {
  constructor(code: string) {
    super(code, 'refused by policy');
    this.name = 'PolicyError';
  }
}

const ID = /^[a-z][a-z0-9-]{1,63}$/;
const TARGET = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,199}$/;
const SEGMENT = /^(?!\.{1,2}$)(?!-)(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))[A-Za-z0-9._@+-]{1,128}$/i;
const REQUEST_KEYS = ['principal', 'project', 'purpose', 'operation', 'destination', 'assets', 'instructionOrigin'];

/** A plain relative path: no traversal, absolute root, backslash, drive, control or non-ASCII character, and not inside `.git`. */
export function safePath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return false;
  const segments = path.split('/');
  return segments.length <= 16 && segments.every((s) => SEGMENT.test(s) && !s.endsWith('.') && s.toLowerCase() !== '.git');
}

const includes = <T extends string>(list: readonly T[], value: unknown): value is T => (list as readonly unknown[]).includes(value);
const need = (ok: boolean, code: string): void => {
  if (!ok) throw new PolicyError(code);
};
const isTime = (t: unknown): t is number => Number.isSafeInteger(t) && (t as number) >= 0;
const strings = (v: unknown, test: (s: string) => boolean, max = 256): v is string[] =>
  Array.isArray(v) && v.length <= max && new Set(v).size === v.length && Array.from(v).every((s) => typeof s === 'string' && test(s));

function validRequest(r: unknown): r is PolicyRequest {
  if (!closed(r, REQUEST_KEYS, ['tool', 'paths', 'target'])) return false;
  return Object.values(r).every((v) => v !== undefined) && typeof r['principal'] === 'string' && ID.test(r['principal'])
    && typeof r['project'] === 'string' && ID.test(r['project'])
    && includes(PURPOSES, r['purpose']) && includes(OPERATIONS, r['operation'])
    && typeof r['destination'] === 'string'
    && strings(r['assets'], (s) => HEX64.test(s), MAX_ASSETS) && r['assets'].length > 0
    && (r['instructionOrigin'] === 'operator' || r['instructionOrigin'] === 'content')
    && (r['operation'] === 'tool-exec' ? typeof r['tool'] === 'string' && ID.test(r['tool']) : r['tool'] === undefined)
    && (r['operation'] === 'worktree-write' ? strings(r['paths'], safePath) && r['paths'].length > 0 : r['paths'] === undefined)
    && (r['operation'] === 'external-action' ? typeof r['target'] === 'string' && TARGET.test(r['target']) : r['target'] === undefined);
}

interface Grant extends GrantInput {
  readonly issuedAt: number;
}

export interface PolicyEngineOptions {
  /** Trusted configuration. Identity labels only: authenticating the caller is the embedding process's job. */
  readonly operators: readonly Operator[];
  readonly clock: () => number;
  readonly audit?: AuditLog;
  /** Must prove isolation now, not report a setting. Absent or throwing means unavailable. */
  readonly isolationAvailable?: () => boolean;
  /** An external switch, for example the product kill switch. Anything but `false` counts as engaged. */
  readonly externalStop?: () => unknown;
}

/**
 * Default-deny policy decisions. An allow needs a live grant for this
 * principal, project, purpose and operation, recorded facts for every asset,
 * and every requirement of the strictest class. Nothing in a request can raise
 * its own authority.
 */
export class PolicyEngine {
  readonly audit: AuditLog;
  readonly #options: PolicyEngineOptions;
  readonly #operators = new Map<string, Operator>();
  readonly #assets = new Map<string, AssetFacts>();
  readonly #grants = new Map<string, Grant>();
  readonly #approvals = new Map<string, { readonly until: number; readonly project: string; readonly assets: readonly string[] }>();
  readonly #live = new Map<string, { decision: Allowed; grantId: string }>();
  readonly #listeners = new Set<(event: Invalidation) => void>();
  #stopped = false;
  #externalSeen = false;
  #now = 0;

  constructor(options: PolicyEngineOptions) {
    this.#options = options;
    this.audit = options.audit ?? new AuditLog();
    for (const o of options.operators) {
      need(ID.test(o.id) && !this.#operators.has(o.id) && (o.kind === 'human' || o.kind === 'service'), 'invalid-operator');
      this.#operators.set(o.id, Object.freeze({ ...o }));
    }
  }

  // ------------------------------------------------------------ operators

  #operator(id: string, human = false): Operator {
    const o = this.#operators.get(id);
    if (!o || (human && o.kind !== 'human')) throw new PolicyError(human ? 'human-operator-required' : 'operator-required');
    return o;
  }

  #time(): number {
    const now = this.#options.clock();
    need(isTime(now) && now >= this.#now, 'clock-regressed');
    this.#now = now;
    return now;
  }

  /** Taking a right away must work even while the clock is wrong, so this keeps the last good time. */
  #lastTime(): void {
    try { this.#time(); } catch { /* the last good time stands */ }
  }

  #note(event: string, principal: string, code: string, project?: string, assets?: readonly string[]): void {
    this.audit.append({ at: this.#now, event, allow: true, code, principal, project, assets });
  }

  registerAsset(operator: string, facts: AssetFacts): void {
    this.#operator(operator);
    this.#time();
    need(closed(facts, ['digest', 'project', 'origin', 'classification', 'synthetic', 'inspection', 'rights']), 'invalid-asset');
    need(HEX64.test(facts.digest) && ID.test(facts.project) && typeof facts.synthetic === 'boolean', 'invalid-asset');
    need(['product-git', 'synthetic-fixture', 'operator-upload', 'tool-output', 'unknown'].includes(facts.origin), 'invalid-asset');
    need(facts.inspection === 'clean' || facts.inspection === 'not-inspected', 'invalid-asset');
    need(strings(facts.classification, (c) => includes(CLASSIFICATIONS, c)), 'invalid-asset');
    need(facts.rights === null || (closed(facts.rights, ['purposes', 'expiresAt']) && isTime(facts.rights.expiresAt) && strings(facts.rights.purposes, (p) => includes(PURPOSES, p) && p !== 'training')), 'invalid-asset');
    const key = `${facts.project}\0${facts.digest}`;
    // A changed description withdraws every answer given under the old one.
    const changed = this.#assets.has(key);
    this.#assets.set(key, deepFreeze(structuredClone(facts)));
    this.#note('asset-registered', operator, 'recorded', facts.project, [facts.digest]);
    if (changed) this.#invalidate({ kind: 'asset', project: facts.project, digest: facts.digest, withdrawn: false });
  }

  /** Takes back a clean inspection. It can only remove rights, so it needs no operator. */
  distrust(project: string, digest: string): void {
    const key = `${project}\0${digest}`;
    const facts = this.#assets.get(key);
    if (facts?.inspection !== 'clean') return;
    this.#lastTime();
    this.#assets.set(key, deepFreeze({ ...facts, inspection: 'not-inspected' as const }));
    this.audit.append({ at: this.#now, event: 'asset-distrusted', allow: false, code: 'not-inspected', project, assets: [digest] });
    this.#invalidate({ kind: 'asset', project, digest, withdrawn: false });
  }

  withdrawAsset(operator: string, project: string, digest: string): void {
    this.#operator(operator);
    this.#lastTime();
    this.#assets.delete(`${project}\0${digest}`);
    this.#note('asset-withdrawn', operator, 'withdrawn', project, [digest]);
    this.#invalidate({ kind: 'asset', project, digest, withdrawn: true });
  }

  grant(operator: string, input: GrantInput): void {
    this.#operator(operator);
    const now = this.#time();
    need(closed(input, ['id', 'principal', 'project', 'purpose', 'operations', 'expiresAt'], ['tools', 'writePaths', 'externalTargets']), 'invalid-grant');
    need(ID.test(input.id) && !this.#grants.has(input.id) && ID.test(input.principal) && ID.test(input.project), 'invalid-grant');
    // An operator never works under a grant, so nobody can approve their own request.
    need(!this.#operators.has(input.principal), 'self-grant');
    need(includes(PURPOSES, input.purpose), 'invalid-grant');
    need(input.purpose !== 'training', 'training-denied');
    need(strings(input.operations, (o) => includes(OPERATIONS, o)) && input.operations.length > 0, 'invalid-grant');
    need(isTime(input.expiresAt) && input.expiresAt > now && input.expiresAt - now <= MAX_GRANT_MS, 'invalid-expiry');
    need(input.tools === undefined || strings(input.tools, (t) => ID.test(t)), 'invalid-grant');
    need(input.writePaths === undefined || strings(input.writePaths, (p) => safePath(p.endsWith('/') ? p.slice(0, -1) : p)), 'invalid-grant');
    need(input.externalTargets === undefined || strings(input.externalTargets, (t) => TARGET.test(t)), 'invalid-grant');
    this.#grants.set(input.id, deepFreeze({ ...structuredClone(input), issuedAt: now }));
    this.#note('grant-issued', operator, 'granted', input.project);
  }

  revokeGrant(operator: string, id: string): void {
    this.#operator(operator);
    this.#lastTime();
    const g = this.#grants.get(id);
    need(g !== undefined, 'unknown-grant');
    this.#grants.delete(id);
    // Another principal may still read the project, but what this one derived is dropped.
    this.#note('grant-revoked', operator, 'revoked', g!.project);
    this.#invalidate({ kind: 'project', project: g!.project, withdrawn: false });
  }

  /** Ends every grant of a project and forgets its assets. Access needs new grants and new registrations. */
  revokeProject(operator: string, project: string): void {
    this.#operator(operator);
    this.#lastTime();
    for (const [id, g] of this.#grants) if (g.project === project) this.#grants.delete(id);
    for (const [key, a] of this.#assets) if (a.project === project) this.#assets.delete(key);
    this.#note('project-revoked', operator, 'revoked', project);
    this.#invalidate({ kind: 'project', project, withdrawn: true });
  }

  /** A human allows one exact request, once. */
  approve(operator: string, request: PolicyRequest, expiresAt: number): void {
    this.#operator(operator, true);
    const now = this.#time();
    need(!this.stopped(), 'emergency-stop');
    need(validRequest(request), 'malformed-request');
    need(isTime(expiresAt) && expiresAt > now && expiresAt - now <= MAX_APPROVAL_MS, 'invalid-expiry');
    this.#approvals.set(recordDigest(request), { until: expiresAt, project: request.project, assets: [...request.assets] });
    this.#note('request-approved', operator, 'approved', request.project, request.assets);
  }

  engageStop(operator: string): void {
    this.#operator(operator);
    this.#stopped = true;
    this.#note('stop-engaged', operator, 'engaged');
    this.#invalidate({ kind: 'all' });
  }

  /** Decisions and approvals from before the stop stay dead. */
  releaseStop(operator: string): void {
    this.#operator(operator, true);
    this.#stopped = false;
    this.#note('stop-released', operator, 'released');
  }

  stopped(): boolean {
    if (this.#stopped) return true;
    if (!this.#options.externalStop) return false;
    let engaged = true;
    try {
      engaged = this.#options.externalStop() !== false;
    } catch {
      // Unknown state counts as engaged.
    }
    const first = engaged && !this.#externalSeen;
    this.#externalSeen = engaged;
    if (first) this.#invalidate({ kind: 'all' });
    return engaged;
  }

  onInvalidate(listener: (event: Invalidation) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #invalidate(event: Invalidation): void {
    const hit = (x: { readonly project: string; readonly assets: readonly string[] }): boolean => event.kind === 'all' || (x.project === event.project && (event.kind === 'project' || x.assets.includes(event.digest)));
    for (const [id, { decision }] of this.#live) if (hit(decision)) this.#live.delete(id);
    // A person approved the facts as they were.
    for (const [key, approval] of this.#approvals) if (hit(approval)) this.#approvals.delete(key);
    // One failing listener must not keep another from purging.
    let failure: unknown;
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  }

  // ------------------------------------------------------------ decisions

  decide(request: PolicyRequest): PolicyDecision {
    const valid = validRequest(request);
    const requestDigest = valid ? recordDigest(request) : recordDigest('malformed');
    // Random, so that knowing a request does not give its decision away.
    const id = `dec_${randomBytes(16).toString('hex')}`;
    const finish = (reason: DenyReason, code: string = reason): PolicyDecision => {
      this.audit.append({
        at: this.#now, event: 'decision', allow: false, code,
        ...(valid ? { operation: request.operation, purpose: request.purpose, principal: request.principal, project: request.project, assets: request.assets } : {}),
      });
      return Object.freeze({ schema: DECISION_SCHEMA, id, requestDigest, issuedAt: this.#now, allow: false, reason });
    };
    if (!valid) return finish('malformed-request');
    let now: number;
    try {
      now = this.#time();
    } catch {
      return finish('clock-regressed');
    }
    if (this.stopped()) return finish('emergency-stop');
    if (request.purpose === 'training') return finish('training-denied');
    if (request.instructionOrigin !== 'operator') return finish('instruction-from-content');

    // Unknown, foreign and ungranted all read the same to the caller. Only the audit code differs.
    const mine = [...this.#grants.values()].filter((g) => g.principal === request.principal && g.project === request.project && g.purpose === request.purpose);
    if (!mine.length) return finish('not-visible', 'no-grant');
    const current = mine.filter((g) => now < g.expiresAt);
    if (!current.length) return finish('grant-expired');
    const facts: AssetFacts[] = [];
    for (const digest of request.assets) {
      const f = this.#assets.get(`${request.project}\0${digest}`);
      if (!f) {
        const elsewhere = [...this.#assets.values()].some((a) => a.digest === digest);
        return finish('not-visible', elsewhere ? 'cross-project' : 'unknown-asset');
      }
      facts.push(f);
    }
    const grant = current.filter((g) => this.#covers(g, request)).sort((a, b) => b.expiresAt - a.expiresAt)[0];
    if (!grant) return finish('outside-grant');
    if (request.destination !== DESTINATION_OF[request.operation]) return finish('wrong-destination');
    if (facts.some((f) => f.origin === 'unknown')) return finish('unknown-provenance');
    const inspecting = request.operation === 'file-parse' && request.purpose === 'inspection';
    if (!inspecting && facts.some((f) => f.inspection !== 'clean')) return finish('not-inspected');
    if (facts.some((f) => f.classification.length === 0)) return finish('unclassified');

    const rule = strictest(facts.flatMap((f) => f.classification), request.operation);
    if (rule.effect === 'deny') return finish(rule.reason as DenyReason);
    let expiresAt = Math.min(now + MAX_DECISION_MS, grant.expiresAt);
    if (rule.requires.includes('rights')) {
      for (const f of facts.filter((x) => x.classification.includes('licensed'))) {
        if (!f.rights?.purposes.includes(request.purpose)) return finish('rights-missing');
        if (now >= f.rights.expiresAt) return finish('rights-expired');
        expiresAt = Math.min(expiresAt, f.rights.expiresAt);
      }
    }
    if (rule.requires.includes('synthetic') && facts.some((f) => !f.synthetic)) return finish('not-synthetic');
    if (rule.requires.includes('isolation') && !this.#isolated()) return finish('isolation-unavailable');
    if (rule.requires.includes('human')) {
      const until = this.#approvals.get(requestDigest)?.until;
      this.#approvals.delete(requestDigest);
      if (until === undefined || now >= until) return finish('human-approval-required');
      expiresAt = Math.min(expiresAt, until);
    }

    const decision: Allowed = deepFreeze({
      schema: DECISION_SCHEMA, id, requestDigest, issuedAt: now, allow: true, reason: 'allowed',
      principal: request.principal, project: request.project, purpose: request.purpose, operation: request.operation, assets: [...request.assets], expiresAt,
      destination: request.destination, classification: CLASSIFICATIONS.filter((c) => facts.some((f) => f.classification.includes(c))), origins: [...new Set(facts.map((f) => f.origin))].sort(),
      tool: request.tool ?? null, paths: request.paths ? [...request.paths] : null, target: request.target ?? null,
    });
    for (const [key, live] of this.#live) if (now >= live.decision.expiresAt) this.#live.delete(key);
    this.#live.set(id, { decision, grantId: grant.id });
    this.audit.append({ at: now, event: 'decision', allow: true, code: 'allowed', operation: request.operation, purpose: request.purpose, principal: request.principal, project: request.project, assets: request.assets });
    return decision;
  }

  #covers(g: Grant, r: PolicyRequest): boolean {
    if (!g.operations.includes(r.operation)) return false;
    if (r.operation === 'tool-exec') return g.tools?.includes(r.tool ?? '') ?? false;
    if (r.operation === 'external-action') return g.externalTargets?.includes(r.target ?? '') ?? false;
    if (r.operation === 'worktree-write') return (r.paths ?? []).every((p) => (g.writePaths ?? []).some((w) => (w.endsWith('/') ? p.startsWith(w) : p === w)));
    return true;
  }

  #isolated(): boolean {
    try {
      return this.#options.isolationAvailable?.() === true;
    } catch {
      return false;
    }
  }

  /**
   * Whether an earlier decision may still be used, right now. It is looked up
   * by id, so a decision object that was edited or made elsewhere is unknown.
   */
  recheck(decision: Pick<PolicyDecision, 'id'>): { readonly ok: true; readonly decision: Allowed } | { readonly ok: false; readonly reason: DenyReason } {
    const no = (reason: DenyReason): { ok: false; reason: DenyReason } => {
      this.audit.append({ at: this.#now, event: 'recheck', allow: false, code: reason });
      return { ok: false, reason };
    };
    let now: number;
    try {
      now = this.#time();
    } catch {
      return no('clock-regressed');
    }
    if (this.stopped()) return no('emergency-stop');
    const live = this.#live.get(decision.id);
    if (!live) return no('decision-unknown');
    if (now >= live.decision.expiresAt) return no('decision-expired');
    return { ok: true, decision: live.decision };
  }

  /** As `recheck`, and spends the decision. Whatever cannot be undone uses this, so that one approval gives one action. */
  consume(decision: Pick<PolicyDecision, 'id'>): ReturnType<PolicyEngine['recheck']> {
    const r = this.recheck(decision);
    if (r.ok) this.#live.delete(decision.id);
    return r;
  }
}
