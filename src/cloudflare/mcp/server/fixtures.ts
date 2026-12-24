/**
 * An invented two-tenant world with its own registry, policy, broker and audit.
 * It is written without reading the real ones, so it can only show that this
 * server uses its ports correctly. It says nothing about Cloudflare.
 */
import { randomBytes } from 'node:crypto';
import { digestJson } from '../../../core/digest.ts';
import type { Schema } from '../../../core/json-schema.ts';
import { ManualClock, type Clock } from '../../../core/clock.ts';
import { inputSchema, label, ref, utc, type AuditPort, type BrokerPort, type BrokerReply, type Decision, type DecisionRecord, type EffectPort, type Envelope, type Operation, type OutcomeRecord, type PolicyPort, type SessionPort, type TrustedSession } from './contract.ts';
import { Gateway, type Limits } from './gateway.ts';
import { compileRegistry, type Registry } from './registry.ts';

const resource: Schema = {
  type: 'object', additionalProperties: false, required: ['ref', 'kind', 'nameAlias', 'environment', 'observedAt', 'source', 'relations'],
  properties: {
    ref, kind: { enum: ['worker', 'd1', 'r2', 'queue', 'ai-gateway'] }, nameAlias: label(), environment: label(32), revision: label(80), observedAt: utc, source: { const: 'fixture' },
    relations: { type: 'array', maxItems: 32, items: { type: 'object', additionalProperties: false, required: ['kind', 'to'], properties: { kind: { enum: ['binds', 'produces', 'consumes'] }, to: ref } } },
  },
};
const kinds: Schema = { type: 'array', minItems: 1, maxItems: 5, uniqueItems: true, items: { enum: ['worker', 'd1', 'r2', 'queue', 'ai-gateway'] } };

export const FIXTURE_OPERATIONS: readonly Operation[] = [
  { name: 'inventory.list', title: 'List project resources', description: 'Lists the resources of one project, a page at a time.', risk: 'R', input: inputSchema({ kinds }, [], { paged: true }), data: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', maxItems: 100, items: resource } } } },
  { name: 'worker.inspect', title: 'Inspect a Worker', description: 'Shows the deployed version and binding names of one Worker. Never shows code or secret values.', risk: 'R', input: inputSchema(), data: { type: 'object', additionalProperties: false, required: ['resource', 'compatibilityDate', 'bindings', 'note'], properties: { resource, compatibilityDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, bindings: { type: 'array', maxItems: 64, items: { type: 'object', additionalProperties: false, required: ['name', 'kind'], properties: { name: label(), kind: label(32) } } }, note: { type: 'string', maxLength: 500 } } } },
  { name: 'change.plan', title: 'Plan a preview change', description: 'Compares a desired preview setting with the observed one. Changes nothing.', risk: 'L', input: inputSchema({ setting: { enum: ['smart-placement', 'observability'] }, enabled: { type: 'boolean' } }, ['setting', 'enabled']), data: { type: 'object', additionalProperties: false, required: ['ref', 'beforeDigest', 'desiredDigest', 'risks', 'approval'], properties: { ref, beforeDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' }, desiredDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' }, risks: { type: 'array', maxItems: 8, items: label() }, approval: { const: 'human' } } } },
  { name: 'preview.toggle', title: 'Change a preview setting', description: 'Applies a planned setting to an isolated preview. Runs as a job.', risk: 'D', input: inputSchema({ plan: ref }, ['plan']), data: { type: 'object', additionalProperties: false, required: ['ref', 'state'], properties: { ref, state: { enum: ['queued', 'reserved', 'sent', 'verifying', 'done', 'failed', 'unknown', 'cancelled-before-send'] } } } },
  { name: 'logs.summary', title: 'Summarize errors', description: 'Counts error classes in one period. Holds no message text.', risk: 'S', input: inputSchema({}, [], { window: true }), data: { type: 'object', additionalProperties: false, required: ['classes'], properties: { classes: { type: 'array', maxItems: 32, items: { type: 'object', additionalProperties: false, required: ['name', 'count'], properties: { name: label(), count: { type: 'integer', minimum: 0 } } } } } } },
];
/** The digest of the list above as it was reviewed. A changed description or schema no longer starts. */
export const FIXTURE_REGISTRY_DIGEST = '5f5daaf4864e2307c0e725254dd3f0f46b1c792b41184ed9d0a9190c4cd211a5';

export interface Profile { readonly name: string; readonly kind: 'fixture'; readonly tenant: string; readonly project: string; readonly environment: string; readonly actor: string; readonly offered: readonly string[] }
export const PROFILES: Readonly<Record<string, Profile>> = {
  'fixture-stage': { name: 'fixture-stage', kind: 'fixture', tenant: 'tenant-stage', project: 'stage', environment: 'preview', actor: 'agent-stage', offered: ['inventory.list', 'worker.inspect', 'change.plan', 'logs.summary'] },
  'fixture-gallery': { name: 'fixture-gallery', kind: 'fixture', tenant: 'tenant-gallery', project: 'gallery', environment: 'preview', actor: 'agent-gallery', offered: ['inventory.list', 'worker.inspect'] },
};
const id = (kind: string, name: string): string => `${kind}_${digestJson(name).slice(0, 24)}`;
export const TARGETS = {
  stage: id('prj', 'stage'), gallery: id('prj', 'gallery'), stageApi: id('res', 'stage-api'), galleryApi: id('res', 'gallery-api'), plan: id('pln', 'stage-plan'),
} as const;
const OWNERS: Readonly<Record<string, string>> = { [TARGETS.stage]: 'tenant-stage', [TARGETS.stageApi]: 'tenant-stage', [TARGETS.gallery]: 'tenant-gallery', [TARGETS.galleryApi]: 'tenant-gallery' };

const T = '2026-01-01T00:00:00Z';
const item = (kind: string, nameAlias: string, relations: { kind: string; to: string }[] = []): Record<string, unknown> => ({ ref: id('res', nameAlias), kind, nameAlias, environment: 'preview', observedAt: T, source: 'fixture', relations });
const WORLD: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  'tenant-stage': [item('ai-gateway', 'stage-ai'), item('worker', 'stage-api', [{ kind: 'binds', to: id('res', 'stage-db') }, { kind: 'produces', to: id('res', 'stage-jobs') }]), item('d1', 'stage-db'), item('r2', 'stage-files'), item('queue', 'stage-jobs')],
  'tenant-gallery': [item('worker', 'gallery-api', [{ kind: 'binds', to: id('res', 'gallery-db') }]), item('d1', 'gallery-db')],
};

export class FixtureBroker implements BrokerPort {
  readonly calls: { envelope: Envelope; session: TrustedSession }[] = [];
  /** Replaces the next answers, for fault tests. */
  override: ((e: Envelope, s: TrustedSession, signal: AbortSignal) => Promise<unknown>) | null = null;
  async call(e: Envelope, s: TrustedSession, signal: AbortSignal): Promise<BrokerReply> {
    this.calls.push({ envelope: e, session: s });
    if (this.override) return await this.override(e, s, signal) as BrokerReply;
    const own = WORLD[s.tenant] ?? [], base = { evidenceRefs: [id('evd', `${s.tenant}-${e.operation}`)], observedAt: T, warnings: ['simulated'] };
    if (e.operation === 'inventory.list') {
      const wanted = e.input['kinds'] as readonly string[] | undefined, all = own.filter((r) => !wanted || wanted.includes(String(r['kind'])));
      const from = Number(e.input['cursor'] ?? 0), end = from + Number(e.input['limit'] ?? 25);
      return { ...base, status: 'ok', data: { items: all.slice(from, end) }, ...(end < all.length ? { next: String(end) } : {}) };
    }
    if (e.operation === 'worker.inspect') {
      const r = own.find((x) => x['ref'] === e.input['target'] && x['kind'] === 'worker');
      if (!r) return { ...base, status: 'failed', error: { code: 'INVALID', retryable: false } };
      return { ...base, status: 'ok', data: { resource: r, compatibilityDate: '2025-10-01', bindings: [{ name: 'DB', kind: 'd1' }], note: 'Synthetic Worker for tests.' } };
    }
    if (e.operation === 'change.plan') return { ...base, status: 'ok', data: { ref: TARGETS.plan, beforeDigest: digestJson('before'), desiredDigest: digestJson([e.input['setting'], e.input['enabled']]), risks: ['preview only'], approval: 'human' } };
    // Telemetry is not connected in the fixture. That is reported, not shown as zero errors.
    return { ...base, status: 'unavailable', error: { code: 'UNAVAILABLE', retryable: false } };
  }
}

export class FixturePolicy implements PolicyPort {
  offered: Set<string>;
  revision = 1;
  /** Replaces the next decisions, for fault tests. */
  override: ((s: TrustedSession, op: Operation, target: string) => Decision | Promise<Decision>) | null = null;
  asked = 0;
  readonly #watchers = new Set<() => void>();
  constructor(offered: Iterable<string>) { this.offered = new Set(offered); }
  epoch(): string { return `fixture-${this.revision}`; }
  offers(_s: TrustedSession, op: Operation): boolean { return this.offered.has(op.name); }
  authorize(s: TrustedSession, op: Operation, target: string): Decision | Promise<Decision> {
    this.asked++;
    if (this.override) return this.override(s, op, target);
    if (OWNERS[target] !== s.tenant) return { effect: 'deny', reason: 'target-out-of-scope' };
    if (op.risk === 'H' || op.risk === 'X') return { effect: 'needs-approval', reason: 'human-approval' };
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
    const { at: _at, ...stable } = r, auditId = `aud_${digestJson(stable).slice(0, 32)}`;
    this.decisions.set(auditId, r);
    return auditId;
  }
  finish(auditId: string, o: OutcomeRecord): void {
    if (this.fail === 'finish') throw new Error('disk full');
    this.outcomes.set(auditId, o);
  }
}

export class FixtureSession implements SessionPort {
  value: TrustedSession | null;
  constructor(p: Profile, clock: Clock) { this.value = { id: `ses-${p.name}`, actor: p.actor, tenant: p.tenant, project: p.project, environment: p.environment, expiresAt: clock.now() + 8 * 3_600_000 }; }
  current(): TrustedSession | null { return this.value; }
}

export interface World { clock: Clock; registry: Registry; session: FixtureSession; policy: FixturePolicy; broker: FixtureBroker; audit: FixtureAudit; gateway: Gateway }
export function fixtureWorld<C extends Clock = ManualClock>(o: { profile?: string; clock?: C; limits?: Partial<Limits>; offered?: readonly string[]; effects?: EffectPort; newId?: (kind: string) => string } = {}): World & { clock: C } {
  const p = PROFILES[o.profile ?? 'fixture-stage']!, clock = (o.clock ?? new ManualClock()) as C, registry = compileRegistry(FIXTURE_OPERATIONS, FIXTURE_REGISTRY_DIGEST);
  const session = new FixtureSession(p, clock), policy = new FixturePolicy(o.offered ?? p.offered), broker = new FixtureBroker(), audit = new FixtureAudit();
  let n = 0;
  const newId = o.newId ?? ((kind: string): string => `${kind}_${digestJson(['fixture', n++]).slice(0, 32)}`);
  const gateway = new Gateway({ registry, session, policy, broker, audit, clock, newId, ...(o.limits ? { limits: o.limits } : {}), ...(o.effects ? { effects: o.effects } : {}) });
  return { clock, registry, session, policy, broker, audit, gateway };
}
export const randomId = (kind: string): string => `${kind}_${randomBytes(16).toString('hex')}`;
