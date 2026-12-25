// A policy with a ledger, and a provider that can lose answers. For tests.
import { digestJson, sha256 } from '../../../core/digest.ts';
import { SyntheticPolicy } from '../policy/synthetic.ts';
import { type SignedDocument, type TrustedSession, TrustStore } from '../profile/index.ts';
import { signDocument } from '../profile/index.ts';
import { seededIds, syntheticKey, type Tenant } from '../profile/synthetic.ts';
import type { ActionRequest, DispatchContext, PolicyOptions, Reservation } from '../policy/index.ts';
import { AuditedPolicy, type EffectResult, ProviderRefused, RESOLUTION_SCHEMA, type Resolution, type RunResult } from './dispatcher.ts';
import { type JournalStore, MemoryJournal } from './journal.ts';
import { Ledger, type LedgerOptions } from './ledger.ts';

export type Answer = 'ok' | 'lost-after' | 'lost-before' | 'refused';

/** One tenant in production, with everything between a request and the provider. */
export class SyntheticAudit {
  readonly p: SyntheticPolicy;
  readonly store: JournalStore;
  ledger!: Ledger;
  audited!: AuditedPolicy;
  answer: Answer = 'ok';
  readonly #restarts: { n: number };

  private constructor(tenant: Tenant, store: JournalStore, policy: Partial<PolicyOptions>, restarts: { n: number }, clock?: SyntheticPolicy['t']['clock']) {
    this.store = store;
    this.#restarts = restarts;
    const consume = (r: Reservation): Promise<'consumed' | 'already-used'> => this.ledger.consume(r);
    this.p = new SyntheticPolicy(tenant, { environment: 'production', seed: `policy ${restarts.n}`, ...(clock ? { clock } : {}), policy: { reservations: { consume }, ...policy } });
  }

  static async open(options: { readonly tenant?: Tenant; readonly store?: JournalStore; readonly policy?: Partial<PolicyOptions>; readonly ledger?: Partial<LedgerOptions>; readonly after?: SyntheticAudit } = {}): Promise<SyntheticAudit> {
    const { after } = options;
    const restarts = after ? after.#restarts : { n: 0 };
    restarts.n++;
    const a = new SyntheticAudit(options.tenant ?? 'alpha', options.store ?? after?.store ?? new MemoryJournal(), options.policy ?? {}, restarts, after?.p.t.clock);
    // The provider outlives the broker.
    if (after) { for (const [k, v] of after.p.state) a.p.state.set(k, v); a.p.provider.push(...after.p.provider); }
    const { project, environment } = a.p.t.profile;
    a.ledger = await Ledger.open({ store: a.store, project, environment, clock: a.p.t.clock, elapsed: () => a.p.t.clock.now(), ids: seededIds(`audit ${project} ${restarts.n}`), ...options.ledger });
    a.audited = new AuditedPolicy({
      engine: a.p.engine, ledger: a.ledger, authority: a.p.t.authority, clock: a.p.t.clock, plan: (_s, ref) => a.p.plans.get(ref) ?? null,
      operators: new TrustStore([{ keyId: 'operator-key', role: 'operator', issuer: 'person:owner', publicKey: syntheticKey('audit operator').publicKey }, { keyId: 'machine-key', role: 'operator', issuer: 'alpha-automation', publicKey: syntheticKey('audit machine').publicKey }]),
    });
    return a;
  }

  /** What an adapter would do: change the state of the target, and maybe never hear about it. */
  readonly effect = async (context: DispatchContext): Promise<EffectResult<{ readonly done: string }>> => {
    const { answer } = this;
    if (answer === 'refused') throw new ProviderRefused('0123456789abcdef-AMS');
    if (answer === 'lost-before') throw new Error('connection reset');
    this.p.provider.push('effect');
    if (context.plan) this.p.state.set(context.target.alias, context.plan.afterDigest);
    if (answer === 'lost-after') throw new Error('timeout');
    return { value: { done: context.target.alias }, providerRequestId: '0123456789abcdef-AMS' };
  };

  /** A session, an approved deployment of `alias`, and a function that runs it. */
  write(alias = 'api', change: { readonly requestId?: string; readonly session?: TrustedSession; readonly after?: string } = {}): { readonly s: TrustedSession; readonly action: ActionRequest & { readonly planRef: string }; readonly run: () => Promise<RunResult<{ readonly done: string }>> } {
    const s = change.session ?? this.p.session();
    const action = { ...this.p.planned(s, 'test.write/plain', alias, { afterDigest: sha256(change.after ?? `${alias} after`) }), ...(change.requestId === undefined ? {} : { requestId: change.requestId }) };
    this.p.approve(s, action);
    return { s, action, run: () => this.audited.run(s, action, this.effect) };
  }
  resolution(auditId: string, change: Partial<Resolution> = {}, key = 'operator'): SignedDocument {
    const body = { schema: RESOLUTION_SCHEMA, auditId, unknownDigest: this.ledger.entry(auditId)?.unknownDigest ?? digestJson(null), project: this.ledger.project, environment: this.ledger.environment, outcome: 'not-applied', evidenceRef: 'ref_synthetic-evidence00', decidedAt: new Date(this.p.t.clock.now()).toISOString(), ...change };
    return signDocument('operator', `${key}-key`, syntheticKey(`audit ${key}`).privateKey, body);
  }
  events(): string[] { return this.ledger.records.map((r) => `${r.event}${r.reason ? `:${r.reason}` : ''}`); }
}

/** A reservation as the policy engine makes it. */
export function syntheticReservation(n: number, change: Partial<Reservation> = {}): Reservation {
  return {
    approvalRef: `ref_synthetic-approval${n}`, nonce: `nonce-${n}`, planRef: `ref_synthetic-plan${n}`, bindingDigest: digestJson(n), planDigest: digestJson(`plan ${n}`), subject: 'agent:synthetic-builder', project: 'alpha-stage', environment: 'production', operation: 'test.write/plain',
    target: { kind: 'worker', alias: `worker-${n}` }, policyRevision: 'policy-1', risk: 'H', beforeDigest: digestJson(`before ${n}`), afterDigest: digestJson(`after ${n}`), rollbackRef: 'ref_synthetic-rollback00', cost: { currency: 'USD', amount: '0' }, budgetMicroUsd: 5_000_000, requestDigest: null, ...change,
  };
}
