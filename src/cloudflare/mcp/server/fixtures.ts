/**
 * An invented two-tenant world with its own registry, policy, broker and audit.
 * It is written without reading the real ones, so it can only show that this
 * server uses its ports correctly. It says nothing about Cloudflare.
 */
import { randomBytes } from 'node:crypto';
import { digestJson } from '../../../core/digest.ts';
import { ManualClock, type Clock } from '../../../core/clock.ts';
import { ALIAS, DIGEST, inputSchema, int, JOB, list, object, oneOf, outputSchema, REF, text, UTC, type Action, type AuditPort, type BrokerPort, type BudgetPort, type Decision, type DecisionRecord, type EffectPort, type Envelope, type Operation, type OutcomeRecord, type PolicyPort, type Result, type SessionPort, type TrustedSession } from './contract.ts';
import { Gateway, type Limits } from './gateway.ts';
import { compileRegistry, type Registry } from './registry.ts';

const ENVIRONMENT = oneOf('development', 'preview', 'production');
const resource = object({ ref: REF, kind: oneOf('zone', 'worker', 'd1', 'r2', 'queue', 'ai-gateway'), nameAlias: ALIAS, environment: ENVIRONMENT, revision: ALIAS, observedAt: UTC, source: { const: 'fixture' }, relations: list(REF, 100, { uniqueItems: true }) }, ['revision']);
const common = { windowHours: null, deadlineMs: 15_000 } as const;
const listing = (kind: string, description: string): Operation['variants'][number] => ({ ...common, name: kind, description, risk: 'R', input: inputSchema({ properties: { kind: { const: kind } }, paged: true, filter: { nameAlias: ALIAS } }), output: outputSchema(object({ items: list(resource, 100) }), true) });

export const FIXTURE_OPERATIONS: readonly Operation[] = [
  { name: 'inventory.list', discriminator: 'kind', variants: [listing('all', 'List every resource of this project.'), listing('worker', 'List the Workers of this project.')] },
  { name: 'worker.inspect', discriminator: null, variants: [{ ...common, name: 'default', description: 'Show the compatibility date and binding names of one Worker. Never shows code or secret values.', risk: 'R', input: inputSchema(), output: outputSchema(object({ resource, compatibilityDate: text('^\\d{4}-\\d{2}-\\d{2}$', 10), bindings: list(object({ name: ALIAS, kind: ALIAS }), 64), note: { type: 'string', maxLength: 500 } })) }] },
  { name: 'change.plan', discriminator: null, variants: [{ ...common, name: 'default', description: 'Compare a desired preview setting with the observed one. It changes nothing.', risk: 'L', input: inputSchema({ properties: { setting: oneOf('smart-placement', 'observability'), enabled: { type: 'boolean' } } }), output: outputSchema(object({ ref: REF, beforeDigest: DIGEST, afterDigest: DIGEST, preconditions: list(ALIAS, 8), risk: { const: 'D' } })) }] },
  { name: 'preview.toggle', discriminator: null, variants: [{ ...common, name: 'default', description: 'Apply a planned setting to an isolated development Worker. It runs as a job.', risk: 'D', input: inputSchema({ properties: { planRef: REF } }), output: outputSchema(JOB) }] },
  { name: 'logs.summary', discriminator: null, variants: [{ ...common, name: 'default', description: 'Count error classes in one period. It returns no message text.', risk: 'S', windowHours: 24, input: inputSchema({ windowed: true }), output: outputSchema(object({ classes: list(object({ name: ALIAS, count: int(0, 1_000_000_000) }), 32) })) }] },
];
/** The digest of the list above as it was reviewed. A changed description or schema no longer starts. */
export const FIXTURE_REGISTRY_DIGEST = '957985d0c952284137bdecf5c385db36cfda435b875f8cceb23c4d85217286b5';

export interface Profile { readonly name: string; readonly kind: 'fixture'; readonly project: string; readonly environment: TrustedSession['environment']; readonly subject: string; readonly offered: readonly string[] }
/** Two projects that must never see each other. */
export const PROFILES: Readonly<Record<string, Profile>> = {
  'fixture-stage': { name: 'fixture-stage', kind: 'fixture', project: 'stage', environment: 'development', subject: 'agent-stage', offered: ['inventory.list', 'worker.inspect', 'change.plan', 'logs.summary'] },
  'fixture-gallery': { name: 'fixture-gallery', kind: 'fixture', project: 'gallery', environment: 'development', subject: 'agent-gallery', offered: ['inventory.list', 'worker.inspect'] },
};
export const refOf = (name: string): string => `ref_${digestJson(['fixture', name]).slice(0, 32)}`;
export const TARGETS = { stage: refOf('stage'), gallery: refOf('gallery'), stageApi: refOf('stage-api'), galleryApi: refOf('gallery-api'), plan: refOf('stage-plan'), galleryPlan: refOf('gallery-plan') } as const;
const OWNERS: Readonly<Record<string, string>> = { [TARGETS.stage]: 'stage', [TARGETS.stageApi]: 'stage', [TARGETS.gallery]: 'gallery', [TARGETS.galleryApi]: 'gallery', [TARGETS.plan]: 'stage', [TARGETS.galleryPlan]: 'gallery' };

const T = '2026-01-01T00:00:00.000Z';
const item = (kind: string, nameAlias: string, relations: readonly string[] = []): Record<string, unknown> => ({ ref: refOf(nameAlias), kind, nameAlias, environment: 'development', observedAt: T, source: 'fixture', relations: relations.map(refOf) });
const WORLD: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  stage: [item('ai-gateway', 'stage-ai'), item('worker', 'stage-api', ['stage-db', 'stage-jobs']), item('d1', 'stage-db'), item('r2', 'stage-files'), item('queue', 'stage-jobs')],
  gallery: [item('worker', 'gallery-api', ['gallery-db']), item('d1', 'gallery-db')],
};

export class FixtureBroker implements BrokerPort {
  readonly calls: { envelope: Envelope; session: TrustedSession }[] = [];
  /** Replaces the next answers, for fault tests. */
  override: ((e: Envelope, s: TrustedSession, signal: AbortSignal) => Promise<unknown>) | null = null;
  async call(e: Envelope, s: TrustedSession, signal: AbortSignal): Promise<Result> {
    this.calls.push({ envelope: e, session: s });
    if (this.override) return await this.override(e, s, signal) as Result;
    const { input } = e, own = WORLD[s.project] ?? [];
    const base = { v: 1, requestId: String(input['requestId']), evidenceRefs: [refOf(`evidence ${s.project} ${e.tool}`)], observedAt: T, warnings: ['simulated'], auditId: refOf(`broker audit ${String(input['requestId'])}`) } as const;
    const no = (status: 'denied' | 'unavailable', code: 'DENIED' | 'UNAVAILABLE'): Result => ({ ...base, evidenceRefs: [], status, error: { code, retryable: false } });
    if (e.tool === 'inventory.list') {
      const page = (input['page'] ?? {}) as { limit?: number; cursor?: string; filter?: { nameAlias?: string } };
      const all = own.filter((r) => (input['kind'] === 'all' || r['kind'] === input['kind']) && (!page.filter?.nameAlias || r['nameAlias'] === page.filter.nameAlias));
      const from = Number(page.cursor?.slice(4) ?? 0), end = from + (page.limit ?? 25);
      return { ...base, status: 'ok', data: { items: all.slice(from, end) }, ...(end < all.length ? { next: `cur_${String(end).padStart(16, '0')}` } : {}) };
    }
    if (e.tool === 'worker.inspect') {
      const resource = own.find((x) => x['ref'] === input['target'] && x['kind'] === 'worker');
      return resource ? { ...base, status: 'ok', data: { resource, compatibilityDate: '2025-10-01', bindings: [{ name: 'DB', kind: 'd1' }], note: 'Synthetic Worker for tests.' } } : no('denied', 'DENIED');
    }
    if (e.tool === 'change.plan') return { ...base, status: 'ok', data: { ref: TARGETS.plan, beforeDigest: digestJson('before'), afterDigest: digestJson([input['setting'], input['enabled']]), preconditions: ['state-unchanged'], risk: 'D' } };
    // Telemetry is not connected in the fixture. That is reported, not shown as zero errors.
    return no('unavailable', 'UNAVAILABLE');
  }
}

export class FixturePolicy implements PolicyPort {
  offered: Set<string>;
  /** Hidden ones, as `tool/variant`. */
  readonly hidden = new Set<string>();
  revision = 1;
  /** Replaces the next decisions, for fault tests. */
  override: ((s: TrustedSession, a: Action) => Decision | Promise<Decision>) | null = null;
  readonly asked: Action[] = [];
  readonly #watchers = new Set<() => void>();
  constructor(offered: Iterable<string>) { this.offered = new Set(offered); }
  epoch(): string { return `fixture-${this.revision}`; }
  offers(_s: TrustedSession, tool: string, variant?: string): boolean { return this.offered.has(tool) && !this.hidden.has(`${tool}/${variant}`); }
  authorize(s: TrustedSession, a: Action): Decision | Promise<Decision> {
    this.asked.push(a);
    if (this.override) return this.override(s, a);
    if (OWNERS[a.target] !== s.project) return { effect: 'deny', reason: 'target-out-of-scope' };
    if (a.refs.some((r) => OWNERS[r] !== undefined && OWNERS[r] !== s.project)) return { effect: 'deny', reason: 'handle-out-of-scope' };
    if (a.risk === 'H' || a.risk === 'X') return { effect: 'needs-approval', reason: 'human-approval' };
    return { effect: 'allow', reason: 'fixture-grant' };
  }
  set(offered: Iterable<string>): void { this.offered = new Set(offered); this.revision++; for (const f of this.#watchers) f(); }
  onChange(fn: () => void): () => void { this.#watchers.add(fn); return () => { this.#watchers.delete(fn); }; }
}

/** The audit id is a digest of the decision, so equal requests from different clients can be compared. */
export class FixtureAudit implements AuditPort {
  readonly decisions = new Map<string, DecisionRecord>();
  readonly outcomes = new Map<string, OutcomeRecord>();
  fail: 'decide' | 'finish' | null = null;
  decide(r: DecisionRecord): string {
    if (this.fail === 'decide') throw new Error('disk full');
    const { at: _at, ...stable } = r, auditId = `ref_${digestJson(stable).slice(0, 32)}`;
    this.decisions.set(auditId, r);
    return auditId;
  }
  finish(auditId: string, o: OutcomeRecord): void {
    if (this.fail === 'finish') throw new Error('disk full');
    this.outcomes.set(auditId, o);
  }
}

export class FixtureSession implements SessionPort {
  #value: TrustedSession | null;
  readonly #watchers = new Set<() => void>();
  get value(): TrustedSession | null { return this.#value; }
  set value(v: TrustedSession | null) { this.#value = v; for (const f of this.#watchers) f(); }
  onChange(fn: () => void): () => void { this.#watchers.add(fn); return () => { this.#watchers.delete(fn); }; }
  constructor(p: Profile, clock: Clock) { this.#value = { subject: p.subject, project: p.project, environment: p.environment, policyRevision: 'policy-1', credentialGeneration: 0, expiresAt: clock.now() + 8 * 3_600_000 }; }
  current(): TrustedSession | null { return this.value; }
}

export interface World { clock: Clock; registry: Registry; session: FixtureSession; policy: FixturePolicy; broker: FixtureBroker; audit: FixtureAudit; gateway: Gateway }
export function fixtureWorld<C extends Clock = ManualClock>(o: { profile?: string; clock?: C; limits?: Partial<Limits>; offered?: readonly string[]; effects?: EffectPort; budget?: BudgetPort; newId?: () => string } = {}): World & { clock: C } {
  const p = PROFILES[o.profile ?? 'fixture-stage']!, clock = (o.clock ?? new ManualClock()) as C, registry = compileRegistry(FIXTURE_OPERATIONS, FIXTURE_REGISTRY_DIGEST);
  const session = new FixtureSession(p, clock), policy = new FixturePolicy(o.offered ?? p.offered), broker = new FixtureBroker(), audit = new FixtureAudit();
  let n = 0;
  const newId = o.newId ?? ((): string => digestJson(['id', n++]).slice(0, 32));
  const gateway = new Gateway({ registry, session, policy, broker, audit, clock, newId, ...(o.limits ? { limits: o.limits } : {}), ...(o.effects ? { effects: o.effects } : {}), ...(o.budget ? { budget: o.budget } : {}) });
  return { clock, registry, session, policy, broker, audit, gateway };
}
export const randomId = (): string => randomBytes(16).toString('hex');
