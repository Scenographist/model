// The real planner, policy engine, ledger, plan store and profile of one project,
// with invented tenants and a simulated provider around them.
import { sha256 } from '../../../../src/core/digest.ts';
import { loadFragments } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { accountRef, JournalPlanStore, PlannedChanges, PLANNER_REASONS, projectRef, resourceRef, subjectRef } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { catalogueOf, type ChangePlan, type Kind, KINDS, planChange, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { World } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { AuditedPolicy, type JournalStore, Ledger, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { LeaseFor } from '../../../../src/cloudflare/identity/policy/index.ts';
import { reviewedCatalog, SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';
import type { ResourceHandle, TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { seededIds, type Tenant } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

const fragments = await loadFragments();
export const catalog = reviewedCatalog(fragments);
export const deployment = (version: string): Value => ({ worker: 'api', versions: [{ versionRef: `ref_version-${version.padEnd(16, '0')}`, percentage: 100 }], artifactDigest: sha256(version) });

export const REQUEST = '00000000-0000-4000-8000-000000000001';

export interface HostOptions { readonly tenant?: Tenant; readonly records?: JournalStore; readonly planLines?: JournalStore; readonly after?: Host; readonly simulated?: false; readonly guarded?: true | null }

export class Host {
  readonly world: World;
  readonly p: SyntheticPolicy;
  readonly tenant: Tenant;
  readonly records: JournalStore;
  readonly planLines: JournalStore;
  readonly changes: PlannedChanges;
  readonly plans: JournalPlanStore;
  readonly ledger: Ledger;
  readonly audited: AuditedPolicy;
  /** Each lease that an adapter took: the slot and the alias of the resource. */
  readonly leases: string[] = [];
  sends = 0;
  static #n = 0;

  private constructor(o: HostOptions, world: World, plans: JournalPlanStore, make: (h: Host) => { p: SyntheticPolicy; changes: PlannedChanges; ledger: Ledger }) {
    this.world = world; this.tenant = o.tenant ?? 'alpha'; this.plans = plans;
    this.records = o.records!; this.planLines = o.planLines!;
    const { p, changes, ledger } = make(this);
    this.p = p; this.changes = changes; this.ledger = ledger;
    this.audited = new AuditedPolicy({ engine: p.engine, ledger, authority: p.t.authority, clock: world.clock, plan: changes.ports.plan, settleMs: changes.ports.settleMs });
    changes.connect({ engine: p.engine, ledger, audited: this.audited });
  }

  static async open(given: HostOptions = {}): Promise<Host> {
    const { after } = given, n = ++Host.#n, tenant = given.tenant ?? after?.tenant ?? 'alpha', world = after?.world ?? new World(), project = `${tenant}-stage`, environment = 'production';
    const o = { ...given, tenant, records: given.records ?? after?.records ?? new MemoryJournal(), planLines: given.planLines ?? after?.planLines ?? new MemoryJournal() };
    const plans = await JournalPlanStore.open({ store: o.planLines, project, environment });
    const ledger = await Ledger.open({ store: o.records, project, environment, clock: world.clock, elapsed: () => world.clock.now(), ids: seededIds(`host ledger ${n}`), reasons: PLANNER_REASONS });
    const host = new Host(o, world, plans, (h) => {
      let p!: SyntheticPolicy;
      const note = (lease: LeaseFor, what: string): LeaseFor => async (group, ref) => { const c = await lease(group, ref); h.leases.push(`${what} ${c.slot}`); return c; };
      const changes: PlannedChanges = new PlannedChanges({
        clock: world.clock, catalogue: catalogueOf(catalog), policy: world.policy, prices: world.prices, desired: world.desired, ownership: world.ownership, evidence: world.evidence, needsGuard: () => (o.guarded === null ? undefined as never : o.guarded === true), ...(o.simulated === false ? {} : { simulated: true as const }),
        authority: new Proxy({} as SyntheticPolicy['t']['authority'], { get: (_t, k) => { const a = p.t.authority as never as Record<string | symbol, unknown>, v = a[k]; return typeof v === 'function' ? v.bind(a) : v; } }), plans,
        reader: { read: async (resource: ResourceHandle, _kind: Kind, targetRef: string, lease: LeaseFor) => { await note(lease, `read ${resource.alias}`)('Workers Scripts Read', resource.ref); return world.cloud.read(targetRef); } },
        sender: { dispatch: async (q, resource, lease) => { await note(lease, `write ${resource.alias}`)('Workers Scripts Write', resource.ref); h.sends++; return world.cloud.dispatch(q); } },
      });
      p = new SyntheticPolicy(tenant, { environment, catalog, clock: world.clock, seed: `host ${n}`, policy: { plan: changes.ports.plan, observe: changes.ports.observe, recovery: changes.ports.recovery, reservations: { consume: (r) => ledger.consume(r) } } });
      return { p, changes, ledger };
    });
    await host.p.t.healthy();
    return host;
  }

  ref(kind: Kind = 'worker.deployment', alias = 'api'): string { return resourceRef(this.p.t.profile, KINDS[kind].resource as never, alias); }
  get account(): string { return accountRef(this.p.t.profile, 'main'); }
  /** The resource as the provider has it. */
  put(value: Value | null = deployment('one'), alias = 'api'): string {
    const ref = this.ref('worker.deployment', alias);
    this.world.cloud.put({ ref, kind: 'worker.deployment', alias, value, environment: 'production', scopeRef: this.account, isolated: false });
    return ref;
  }
  /** A stored plan for a new version of the Worker. */
  async plan(version = 'two', s?: TrustedSession): Promise<ChangePlan> {
    const ref = this.ref(), plan = await planChange(await this.world.ask('deploy', ref, deployment(version)), { ...this.world, catalogue: catalogueOf(catalog), projectRef: projectRef(this.p.t.profile), actorRef: subjectRef(s?.subject ?? 'agent:synthetic-builder') } as never);
    await this.plans.put(plan);
    return plan;
  }
  async approve(s: TrustedSession, plan: ChangePlan): Promise<void> {
    const r = await this.changes.requestApproval(s, plan.ref);
    this.p.engine.submitApproval(this.p.sign(r));
    if (r.approvalsNeeded === 2) this.p.engine.submitApproval(this.p.sign(r, 'person:second', 'confirm'));
  }
  async ready(version = 'two'): Promise<{ s: TrustedSession; plan: ChangePlan; apply: (requestId?: string) => ReturnType<PlannedChanges['apply']> }> {
    this.put();
    const s = this.p.session(), plan = await this.plan(version, s);
    await this.approve(s, plan);
    return { s, plan, apply: (requestId = REQUEST) => this.changes.apply(s, { planRef: plan.ref, requestId }) };
  }
  /** Digest of what the provider holds now. */
  now(): string { return this.world.cloud.snapshot(this.ref()).digest!; }
  events(): string[] { return this.ledger.records.map((r) => `${r.event}${r.reason ? `:${r.reason}` : ''}`); }
}
