// The real policy engine, ledger, plan store and profile of one invented
// project, with an executor of #96 to #99 and its simulated provider in it.
import { loadFragments } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { accountRef, JournalPlanStore, PlannedChanges, PLANNER_REASONS, projectRef, resourceRef, subjectRef } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { EXECUTOR_REASONS, type Executor, HostedChanges, LeasedTransport } from '../../../../src/cloudflare/changes/hosted/index.ts';
import { type ApiAnswer, type ApiRequest, catalogueOf, type ChangePlan, type Environment, type SendContext, type Transport } from '../../../../src/cloudflare/changes/planner/index.ts';
import type { ReconciliationDesk } from '../../../../src/cloudflare/changes/reconcile/index.ts';
import { RESOLUTION_SCHEMA, type Resolution } from '../../../../src/cloudflare/identity/audit/index.ts';
import { signDocument, type SignedDocument } from '../../../../src/cloudflare/identity/profile/index.ts';
import type { World } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { AuditedPolicy, type AuditedPolicyOptions, type JournalStore, Ledger, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import { reviewedCatalog, SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';
import { type HandleKind, type ProjectProfile, type Slot, type TrustedSession, TrustStore } from '../../../../src/cloudflare/identity/profile/index.ts';
import { CANARY, seededIds, syntheticKey, SYNTHETIC_SUPPORT, syntheticDocuments } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

export const catalog = reviewedCatalog(await loadFragments());
export const catalogue = catalogueOf(catalog);
export const REQUEST = '00000000-0000-4000-8000-000000000001';
export const requestId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Lets a lab see its own credential only when the broker lent the right one. */
export class CheckedTransport implements Transport {
  /** Each credential that a request carried. */
  readonly lent: string[] = [];
  readonly #lab: Transport;
  readonly #secret: string;
  constructor(lab: Transport, secret: string) { this.#lab = lab; this.#secret = secret; }
  send(q: ApiRequest, context: SendContext): Promise<ApiAnswer> {
    const { secret } = context.credential, slot = secret.startsWith(CANARY) ? /-(sensitive-read|read|development|production|destructive)-g\d+$/.exec(secret)?.[1] ?? 'none' : 'none';
    this.lent.push(`${q.method === 'GET' ? 'read' : 'write'} ${slot}`);
    const right = q.method === 'GET' ? slot === 'read' : slot === 'development' || slot === 'production';
    return this.#lab.send(q, { ...context, credential: { ref: context.credential.ref, secret: right ? this.#secret : 'wrong' } });
  }
}

export type Resource = ProjectProfile['resources'][number];
export interface Setup {
  readonly environment: Environment;
  readonly world: World;
  readonly lab: Transport;
  readonly secret: string;
  /** Next to those that every synthetic tenant has. */
  readonly resources?: readonly (readonly [kind: Resource['kind'], alias: string, parent?: 'main' | 'site'])[];
  /** Permission groups next to the synthetic ones, as `[slot, group, scope]`. */
  readonly grants?: readonly (readonly [Slot, string, 'main' | 'site'])[];
  /** A permission group that the credentials turn out not to have. */
  readonly without?: string;
  /** One that changes something here, and any that only read what a plan depends on. */
  readonly executors: (transport: LeasedTransport) => readonly Omit<Executor, 'transport'>[];
  readonly ownership?: World['ownership'];
  readonly evidence?: World['evidence'];
  readonly records?: JournalStore;
  readonly planLines?: JournalStore;
}

const HOUR = 3_600_000;
export class HostedWorld {
  readonly setup: Setup;
  readonly p: SyntheticPolicy;
  readonly plans: JournalPlanStore;
  readonly ledger: Ledger;
  readonly hosted: HostedChanges;
  readonly wire: CheckedTransport;
  static #n = 0;
  private constructor(setup: Setup, p: SyntheticPolicy, plans: JournalPlanStore, ledger: Ledger, make: (h: HostedWorld) => { hosted: HostedChanges; changes: PlannedChanges }) {
    this.setup = setup; this.p = p; this.plans = plans; this.ledger = ledger; this.wire = new CheckedTransport(setup.lab, setup.secret);
    const { hosted, changes } = make(this);
    this.hosted = hosted;
    hosted.connect({ changes, engine: p.engine, ledger });
  }

  static async open(given: Setup): Promise<HostedWorld> {
    const { world, environment } = given, n = ++HostedWorld.#n, project = 'alpha-stage';
    const setup = { ...given, records: given.records ?? new MemoryJournal(), planLines: given.planLines ?? new MemoryJournal() };
    const plans = await JournalPlanStore.open({ store: setup.planLines, project, environment });
    const ledger = await Ledger.open({ store: setup.records, project, environment, clock: world.clock, elapsed: () => world.clock.now(), ids: seededIds(`hosted ledger ${n}`), reasons: new Set([...PLANNER_REASONS, ...EXECUTOR_REASONS]) });
    const now = world.clock.now(), base = syntheticDocuments('alpha', now, { environment }), extra = setup.grants ?? [];
    const grants = [...base.manifest.grants, ...extra.map(([slot, permissionGroup, scopeAlias]) => ({ slot, permissionGroup, scopeAlias, status: 'verified' as const, evidenceRef: 'evidence:synthetic-scope-review', expiresAt: new Date(now + 240 * HOUR).toISOString() }))].filter((g) => g.permissionGroup !== setup.without);
    const groups = [...new Set(extra.map(([, g]) => g))].filter((g) => !SYNTHETIC_SUPPORT.some((s) => s.permissionGroup === g)).map((permissionGroup) => ({ permissionGroup, slots: [...new Set(extra.filter(([, g]) => g === permissionGroup).map(([s]) => s))] }));
    const support = [...SYNTHETIC_SUPPORT.map((s) => ({ ...s, slots: [...new Set([...s.slots, ...extra.filter(([, g]) => g === s.permissionGroup).map(([x]) => x)])] })), ...groups];
    const resources = [...base.profile.resources, ...(setup.resources ?? []).map(([kind, alias, parentAlias = 'main']): Resource => ({ alias, kind, ref: `res-ref:alpha-${environment}-${alias}`, parentAlias }))];
    // The engine asks the planned changes, and these ask the engine.
    let changes!: PlannedChanges, p!: SyntheticPolicy;
    p = new SyntheticPolicy('alpha', {
      environment, catalog, clock: world.clock, seed: `hosted ${n}`, grants, profile: { resources }, authority: { support },
      policy: { plan: (s, ref) => changes.ports.plan(s, ref), observe: (s, t, l) => changes.ports.observe(s, t, l), recovery: (...a) => changes.ports.recovery(...a), reservations: { consume: (r) => ledger.consume(r) } },
    });
    const host = new HostedWorld(setup, p, plans, ledger, (h) => {
      const transport = new LeasedTransport(h.wire);
      const hosted = new HostedChanges({ clock: world.clock, authority: p.t.authority, plans, executors: setup.executors(transport).map((e) => ({ ...e, transport })) });
      changes = new PlannedChanges({
        clock: world.clock, catalogue, policy: world.policy, prices: world.prices, desired: world.desired, ownership: setup.ownership ?? world.ownership, evidence: setup.evidence ?? world.evidence, simulated: true, authority: p.t.authority, plans, reader: hosted.reader, sender: hosted.sender, needsGuard: hosted.needsGuard,
      });
      h.audit = {
        engine: p.engine, ledger, authority: p.t.authority, clock: world.clock, plan: changes.ports.plan, settleMs: changes.ports.settleMs,
        operators: new TrustStore([{ keyId: 'operator-key', role: 'operator', issuer: 'person:owner', publicKey: syntheticKey('audit operator').publicKey }]),
      };
      const audited = new AuditedPolicy(h.audit);
      changes.connect({ engine: p.engine, ledger, audited });
      h.changes = changes;
      return { hosted, changes };
    });
    await p.t.healthy();
    return host;
  }
  changes!: PlannedChanges;
  audit!: AuditedPolicyOptions;
  get desk(): ReconciliationDesk { return this.hosted.desk({ audit: this.audit }); }
  /** What a person signs about a change whose outcome nobody knows. */
  statement(auditId: string, change: Partial<Resolution>): SignedDocument {
    return signDocument('operator', 'operator-key', syntheticKey('audit operator').privateKey, { schema: RESOLUTION_SCHEMA, auditId, unknownDigest: this.ledger.entry(auditId)!.unknownDigest, project: this.ledger.project, environment: this.ledger.environment, outcome: 'not-applied', evidenceRef: '', decidedAt: new Date(this.setup.world.clock.now()).toISOString(), ...change } as never);
  }

  /** The same project after its process ended: the journals and the provider stay, and everything else is new. */
  restart(change: Partial<Setup> = {}): Promise<HostedWorld> { return HostedWorld.open({ ...this.setup, ...change }); }

  ref(kind: HandleKind, alias: string): string { return resourceRef({ project: 'alpha-stage', environment: this.setup.environment }, kind, alias); }
  get account(): string { return accountRef(this.p.t.profile, 'main'); }
  get project(): string { return projectRef(this.p.t.profile); }
  session(): TrustedSession { return this.p.session(); }
  /** One person, or two when policy wants two, sign for the plan. Returns the approval that the executor names. */
  async approve(s: TrustedSession, plan: ChangePlan): Promise<string> {
    const r = await this.changes.requestApproval(s, plan.ref);
    this.p.engine.submitApproval(this.p.sign(r));
    if (r.approvalsNeeded === 2) this.p.engine.submitApproval(this.p.sign(r, 'person:second', 'confirm'));
    return this.hosted.grantRef(s, plan)!;
  }
  /** Time passes, and the regular checks of the tokens and of the ownership go on. */
  async wait(ms: number): Promise<void> { this.setup.world.clock.advance(ms); this.p.t.observeAll(); await this.p.t.healthy(); }
  events(): string[] { return this.ledger.records.map((r) => `${r.event}${r.decision ? `/${r.decision}` : ''}${r.reason ? `:${r.reason}` : ''}`); }
}
/** The person who signs first, as the planner names them. */
export const APPROVER = subjectRef('person:owner');
/** The same data with other handles. */
export const renamed = <T>(value: T, names: ReadonlyMap<string, string>): T => JSON.parse(JSON.stringify(value), (_k, v: unknown) => (typeof v === 'string' ? names.get(v) ?? v : v)) as T;
