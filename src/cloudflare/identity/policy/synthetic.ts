// Invented operations, plans and approvers for tests. The operations stand in
// for #90, #96, #97 and #98 and grant nothing.
import type { JsonObject } from '../../../core/json-schema.ts';
import { sha256 } from '../../../core/digest.ts';
import { type Catalog, compileCatalog, type Fragment, FRAGMENT_SCHEMA, object, operation, type OperationDraft, operationId, pair, type Plan, REF, request, reviewedAs, type ResourceKind as CatalogKind } from '../../architecture/catalog/index.ts';
import identityFragment from '../profile/operations.ts';
import type { AllowedOp, Role, SignedDocument, TrustedSession } from '../profile/index.ts';
import { seededIds, syntheticKey, SyntheticTenant, type Tenant, type TenantOptions } from '../profile/synthetic.ts';
import { APPROVAL_SCHEMA, type ApprovalRequest, type ApproverDecision, SignedApprovalVerifier, signApproval } from './approvals.ts';
import { type ActionRequest, MemoryReservationStore, PolicyEngine, PolicyGate, type PolicyOptions } from './engine.ts';

const evidence = { kind: 'synthetic' as const, source: 'Scenographist/model issue 83', readOn: '2026-12-24', sha256: sha256('synthetic evidence') };
const A = '/accounts/{account_id}';
const Z = '/zones/{zone_id}';

interface Sketch { readonly tool: string; readonly variant: string; readonly targets: readonly CatalogKind[]; readonly effect: OperationDraft['effect']; readonly path: string; readonly group: string; readonly more?: Partial<OperationDraft> }
function sketch({ tool, variant, targets, effect, path, group, more = {} }: Sketch): ReturnType<typeof operation> {
  const zone = path.startsWith(Z);
  const local = path === 'local';
  const params = { ...(zone ? { zone_id: 'zone.id' as const } : { account_id: 'account.id' as const }), ...(path.includes('{id}') ? { id: 'target.id' as const } : {}) };
  return operation({
    tool, variant, discriminator: 'view', description: `Synthetic ${variant} operation for policy tests.`, data: object({ ref: REF }),
    projection: { collection: null, fields: local ? [] : [{ from: '/id', to: 'ref', transform: 'ref' }], supplied: local ? ['ref'] : [] },
    provider: local ? { kind: 'local' } : { kind: 'rest', method: effect === 'read' ? 'GET' : effect === 'delete' ? 'DELETE' : 'POST', path, params, query: {}, ...(effect === 'write' ? { body: { templateId: 'synthetic', templateSha256: sha256('synthetic template'), values: {} } } : {}) },
    permissions: local ? { auth: 'none', candidates: [], evidence: null } : { auth: 'account-token', candidates: [{ group, scope: zone ? 'zone' : 'account' }], evidence },
    scope: { boundary: local ? 'project' : zone ? 'zone' : 'account', targets }, effect, paging: null, budget: { rateClass: 'synthetic', deadlineMs: 5_000, calls: effect === 'read' ? 3 : 1, responseBytes: 1_024 },
    feature: { state: 'offline', reason: null }, source: evidence, examples: pair(request('target', { view: variant }), { ref: 'ref_example-target00000' }), ...more,
  });
}

export const syntheticFragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'policy-synthetic', issue: 83, seed: false, extends: [],
  operations: [
    sketch({ tool: 'test.read', variant: 'settings', targets: ['worker', 'dns-record'], effect: 'read', path: `${A}/workers/scripts/{id}/settings`, group: 'Workers Scripts Read' }),
    sketch({ tool: 'test.read', variant: 'policies', targets: ['worker'], effect: 'read', path: `${A}/access/apps/{id}`, group: 'Zero Trust Read', more: { atLeast: { development: 'S', preview: 'S', production: 'S' } } }),
    sketch({ tool: 'test.read', variant: 'inventory', targets: ['project'], effect: 'read', path: 'local', group: '', more: { uses: ['test.read/helper'], atLeast: { development: 'R', preview: 'R', production: 'R' } } }),
    sketch({ tool: 'test.read', variant: 'helper', targets: ['worker'], effect: 'read', path: `${A}/workers/scripts/{id}/schedules`, group: 'Workers Scripts Read', more: { exposure: 'internal' } }),
    sketch({ tool: 'test.read', variant: 'disabled', targets: ['worker'], effect: 'read', path: `${A}/workers/scripts/{id}/logs`, group: 'Workers Scripts Read', more: { feature: { state: 'disabled', reason: 'Synthetic switch.' } } }),
    sketch({ tool: 'test.write', variant: 'deploy', targets: ['worker'], effect: 'write', path: `${A}/workers/scripts/{id}/deployments`, group: 'Workers Scripts Write' }),
    sketch({ tool: 'test.read', variant: 'record', targets: ['dns-record'], effect: 'read', path: `${Z}/dns_records/{id}`, group: 'DNS Read' }),
    sketch({ tool: 'test.write', variant: 'record', targets: ['dns-record'], effect: 'write', path: `${Z}/dns_records/{id}`, group: 'DNS Write', more: { impacts: ['dns'] } }),
    // Calls itself a plain Worker write. Its target says otherwise.
    sketch({ tool: 'test.write', variant: 'plain', targets: ['route', 'dns-record', 'worker'], effect: 'write', path: `${A}/workers/scripts/{id}/versions`, group: 'Workers Scripts Write' }),
    ...(['dns', 'route', 'tls', 'waf', 'access', 'secret', 'migration', 'account-security', 'billing'] as const).map((impact) =>
      sketch({ tool: 'test.write', variant: impact, targets: ['worker', 'd1', 'dns-record'], effect: 'write', path: `${A}/synthetic/${impact}/{id}`, group: 'Workers Scripts Write', more: { impacts: [impact] } })),
    sketch({ tool: 'test.delete', variant: 'database', targets: ['d1'], effect: 'delete', path: `${A}/d1/database/{id}`, group: 'D1 Write' }),
  ],
};
let compiled: Catalog | null = null;
export const syntheticCatalog = (): Catalog => (compiled ??= reviewedCatalog([identityFragment, syntheticFragment]));
/** As if every operation had been reviewed, except those that `skip` names. */
export function reviewedCatalog(fragments: readonly Fragment[], skip: readonly string[] = []): Catalog {
  const { operations } = compileCatalog(fragments, { ungated: true });
  return compileCatalog(fragments, { reviewed: operations.filter((o) => !skip.includes(operationId(o))).map((o) => reviewedAs(o, 'https://github.com/synthetic/example/pull/1')) });
}

export const APPROVERS = ['person:owner', 'person:second', 'person:builder'] as const;

/** A tenant with the policy engine in front of it. */
export class SyntheticPolicy {
  readonly t: SyntheticTenant;
  readonly engine: PolicyEngine;
  readonly plans = new Map<string, Plan>();
  /** Digest of each target's state at the provider, by alias. */
  readonly state = new Map<string, string>();
  /** Every read of provider state and every effect, in order. */
  readonly provider: string[] = [];
  stop: unknown = false;
  recoverable = true;
  duringObserve: (() => void) | null = null;
  readonly #ids: () => string;

  constructor(tenant: Tenant = 'alpha', options: TenantOptions & { readonly policy?: Partial<PolicyOptions>; readonly ceiling?: AllowedOp['maxRisk']; readonly catalog?: Catalog; /** Give each restart its own, or ids repeat. */ readonly seed?: string } = {}) {
    this.#ids = seededIds(options.seed ?? 'policy');
    const gate = new PolicyGate();
    const catalog = options.catalog ?? syntheticCatalog();
    const allowedOps = catalog.operations.map((o): AllowedOp => ({ operation: o.tool, variant: o.variant, maxRisk: options.ceiling ?? 'X' }));
    this.t = new SyntheticTenant(tenant, { ...options, profile: { allowedOps, budgets: { callsPerMinute: 60, concurrentCalls: 4, pagesPerJob: 10, spendMicroUsd: 5_000_000 }, ...options.profile }, authority: { gate, ...options.authority } });
    for (const r of this.t.profile.resources) this.state.set(r.alias, sha256(`${tenant} ${r.alias} before`));
    this.engine = new PolicyEngine({
      authority: this.t.authority, catalog, clock: this.t.clock, ids: this.#ids, reservations: new MemoryReservationStore(),
      verifier: new SignedApprovalVerifier(APPROVERS.map((approver) => ({ keyId: approver.replace(':', '-'), approver, publicKey: syntheticKey(approver).publicKey }))),
      plan: (session, ref) => { this.t.authority.assertSession(session); return this.plans.get(ref) ?? null; },
      observe: async (session, ref) => { const { alias } = this.t.authority.open(session, ref); this.provider.push(`observe ${alias}`); this.duringObserve?.(); return this.state.get(alias)!; },
      recovery: () => this.recoverable, stopped: () => this.stop, destructiveSubjects: ['agent:destroyer'], ...options.policy,
    });
    gate.connect(this.engine);
  }

  session(role: Role = 'operator', change: Parameters<SyntheticTenant['session']>[0] = {}): TrustedSession { return this.t.session({ role, ...change }); }
  target(session: TrustedSession, alias: string): string {
    const r = this.t.profile.resources.find((x) => x.alias === alias)!;
    return this.t.authority.resolve(session, { kind: r.kind, alias }).ref;
  }
  /** Stores a plan as #89 would, and returns the action that uses it. */
  planned(session: TrustedSession, operationName: string, alias: string, change: Partial<Plan> = {}): ActionRequest & { readonly planRef: string } {
    const target = this.target(session, alias);
    const plan: Plan = {
      ref: `ref_${this.#ids()}`, action: 'deploy', scopeRef: target, beforeDigest: this.state.get(alias)!, afterDigest: sha256(`${alias} after`), artifactDigest: sha256(`${alias} artifact`), preconditions: ['state-unchanged'],
      risk: 'D', estimatedCost: { currency: 'USD', amount: '0' }, expiry: new Date(this.t.clock.now() + 1_800_000).toISOString(), rollbackRef: 'ref_synthetic-rollback00', policyRevision: session.policyRevision, ...change,
    };
    this.plans.set(plan.ref, plan);
    return { operation: operationName, target, planRef: plan.ref, recoveryEvidenceRef: 'ref_synthetic-recovery00' };
  }
  sign(request: ApprovalRequest, approver: (typeof APPROVERS)[number] = 'person:owner', decision: ApproverDecision = 'approve', change: JsonObject = {}): SignedDocument {
    const body = { schema: APPROVAL_SCHEMA, request, approver, decision, decidedAt: new Date(this.t.clock.now()).toISOString(), ...change } as Parameters<typeof signApproval>[2];
    return signApproval(approver.replace(':', '-'), syntheticKey(approver).privateKey, body);
  }
  /** Gets every approval that an action needs. */
  approve(session: TrustedSession, action: ActionRequest): ApprovalRequest {
    const digest = action.planRef === undefined ? null : this.plans.get(action.planRef)!.beforeDigest;
    const r = this.engine.requestApproval(session, action, digest);
    this.engine.submitApproval(this.sign(r));
    if (r.approvalsNeeded === 2) this.engine.submitApproval(this.sign(r, 'person:second', 'confirm'));
    return r;
  }
  /** The effect of a dispatch: one entry in the provider list. */
  readonly effect = async (): Promise<string> => { this.provider.push('effect'); return 'done'; };
  get effects(): number { return this.provider.filter((p) => p === 'effect').length; }
}
export { operationId };
