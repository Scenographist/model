// Puts the scope, policy and audit ports of this module on top of the profile
// authority (#75), the policy engine (#83) and the ledger (#84).
//
// One tool call is one action for policy and one record in the ledger. The
// reads inside it have no permission of their own: each is allowed only while
// that action runs, only if the action registered it, and only if policy would
// still allow the action now. Without a running action every port says no.
//
// The types are written out, so that this module does not depend on the others.
import { AsyncLocalStorage } from 'node:async_hooks';
import { type Clock, isoTime } from '../../../core/clock.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Catalog, checkResult, type Environment, type ErrorCode, operationId, type OperationSpec, type ResolvedCall, resolveCall, type ResourceKind, type Result, riskRank } from '../../architecture/catalog/index.ts';
import type { CollectorPorts } from './collect.ts';
import type { Inventory } from './inventory.ts';
import type { AssignedResource, AssignedScope } from './ports.ts';

/** A live session of the authority. It must be the very object that was handed out. */
interface Identity { readonly subject: string; readonly project: string; readonly environment: Environment; readonly policyRevision: string; readonly expiresAt: string }
interface Named { readonly kind: ResourceKind; readonly alias: string }
interface Authority<S> {
  assertSession(session: S): { readonly epoch: string; readonly profileVersion: number };
  profile(session: S): {
    readonly expiresAt: string;
    readonly accountAliases: readonly { readonly alias: string }[];
    readonly zoneAllowlist: readonly { readonly alias: string; readonly accountAlias: string }[];
    readonly resources: readonly (Named & { readonly parentAlias: string })[];
    readonly allowedOps: readonly { readonly operation: string; readonly variant: string; readonly maxRisk: OperationSpec['risk'][Environment] }[];
  };
  grants(session: S): { readonly verified: readonly { readonly slot: string; readonly permissionGroup: string; readonly scopeAlias: string }[] };
  resolve(session: S, query: Named): { readonly ref: string };
  /** Real ids. The inventory asks the provider itself who owns a zone, so an old observation may be renewed. */
  ownershipCheckScope(session: S, query: Named): { readonly accountId: string; readonly id: string };
}
interface Action { readonly operation: string; readonly target: string; readonly requestId?: string }
interface Target extends Named { readonly ref: string }
export interface Lease { use<T>(fn: (material: string) => T | Promise<T>): Promise<T> }
interface Dispatch { readonly target: Target; readonly lease: (permissionGroup: string, ref?: string) => Promise<Lease> }
interface Engine<S> { authorize(session: S, action: Action): { readonly outcome: 'deny' | 'read' | 'needsGrant' | 'approved' } }
interface Ledgered<S> {
  run<T>(session: S, action: Action, effect: (context: Dispatch) => Promise<{ readonly value: T }>): Promise<{ readonly status: string; readonly auditId: string | null; readonly code: string | null; readonly value: T | null }>;
}

export interface UnderIdentity<S extends Identity> {
  readonly catalog: Catalog;
  readonly clock: Clock;
  readonly identity: S;
  readonly authority: Authority<S>;
  readonly engine: Engine<S>;
  /** The engine with its ledger. */
  readonly audited: Ledgered<S>;
  /** What an operator states about a resource beside the profile, by alias. */
  readonly stated?: Readonly<Record<string, Pick<AssignedResource, 'declaredAs' | 'prefixes'>>>;
}

/** Something that answers tool calls: the inventory, or one of the inspecting tools. */
export interface Answering { call(tool: string, input: unknown, signal?: AbortSignal): Promise<Result> }

export interface Guard {
  readonly ports: Pick<CollectorPorts, 'session' | 'scopes' | 'policy' | 'audit'>;
  /** Assigned names whose identity the authority does not confirm now. They are left out of the scope. For the broker only. */
  withheld(): readonly string[];
  /** The way in for a tool call. `inventory` knows what the refs stand for. */
  call(inventory: Inventory, tools: Answering, tool: string, input: unknown, signal?: AbortSignal): Promise<Result>;
  /** The credential for one read of the running action, or null. `zoneId` for a read inside a zone. */
  lease(operation: string, zoneId?: string): Promise<Lease | null>;
}

interface Running { readonly action: Action; readonly context: Dispatch; readonly covers: ReadonlySet<string> }
const READS = new Set(['read', 'sensitive-read']);
const STALE = new Set(['SESSION_NOT_LIVE', 'STATE_CHANGED', 'PRECONDITION']);
const NOTHING = `ref_${'0'.repeat(32)}`;
/** Takes a refusal for "no". Anything else is a bug and passes. */
function orNull<T>(f: () => T): T | null { try { return f(); } catch (e) { if (e instanceof Refusal) return null; throw e; } }

export function underIdentity<S extends Identity>({ catalog, clock, identity, authority, engine, audited, stated = {} }: UnderIdentity<S>): Guard {
  const running = new AsyncLocalStorage<Running>();
  const specs = new Map(catalog.operations.map((o) => [operationId(o), o]));
  /** An operation and all it uses. */
  const covered = (id: string, out = new Set<string>()): Set<string> => {
    if (!out.has(id)) { out.add(id); for (const u of specs.get(id)?.uses ?? []) covered(u, out); }
    return out;
  };
  let known: { readonly epoch: string; readonly scope: AssignedScope; readonly withheld: readonly string[] } | null = null;

  function look(): typeof known {
    const { epoch, profileVersion } = authority.assertSession(identity);
    if (known?.epoch === epoch) return known;
    const p = authority.profile(identity);
    const verified = authority.grants(identity).verified.filter((g) => READS.has(g.slot));
    const grants = (alias: string): string[] => [...new Set(verified.filter((g) => g.scopeAlias === alias).map((g) => g.permissionGroup))].sort();
    const withheld: string[] = [];
    const ids = <T extends { readonly alias: string }, U>(items: readonly T[], kind: (t: T) => ResourceKind, make: (t: T, id: string) => U): U[] => items.flatMap((t) => {
      const at = orNull(() => authority.ownershipCheckScope(identity, { kind: kind(t), alias: t.alias }));
      if (at === null) { withheld.push(t.alias); return []; }
      return [make(t, at.id)];
    });
    const zone = new Map(p.zoneAllowlist.map((z) => [z.alias, z.accountAlias]));
    const allowed = p.allowedOps.flatMap((o) => {
      const id = `${o.operation}/${o.variant}`;
      const spec = specs.get(id);
      // What it uses comes with it, but not another tool: that one needs its own line in the profile.
      return spec && riskRank(spec.risk[identity.environment]) <= riskRank(o.maxRisk) ? [...covered(id)].filter((u) => u === id || specs.get(u)?.exposure !== 'tool') : [];
    });
    const scope: AssignedScope = {
      project: identity.project, environment: identity.environment, policyRevision: identity.policyRevision,
      // A rotated credential starts a new epoch, and this session does not survive that.
      credentialGeneration: profileVersion, expiresAt: Math.min(Date.parse(identity.expiresAt), Date.parse(p.expiresAt)),
      accounts: ids(p.accountAliases, () => 'account', ({ alias }, accountId) => ({ alias, accountId, grants: grants(alias) })),
      zones: ids(p.zoneAllowlist, () => 'zone', ({ alias, accountAlias }, zoneId) => ({ alias, zoneId, account: accountAlias, grants: grants(alias) })),
      resources: ids(p.resources, (r) => r.kind, ({ alias, kind, parentAlias }, providerId) => {
        const account = zone.get(parentAlias);
        return { alias, kind, providerId, ...(account === undefined ? { account: parentAlias } : { account, zone: parentAlias }), ...stated[alias] };
      }),
      allowedOps: [...new Set(allowed)].sort(),
    };
    return (known = { epoch, scope, withheld });
  }

  const ports: Guard['ports'] = {
    session: { subject: identity.subject, project: identity.project, environment: identity.environment, expiresAt: Date.parse(identity.expiresAt) },
    scopes: { current: () => orNull(() => look()!.scope) },
    policy: {
      authorize(_session, _resource, { operationId: id }) {
        const now = running.getStore();
        // Asked again for each read, so that a stop or a revocation counts between two of them.
        return now?.covers.has(id) ? engine.authorize(identity, now.action).outcome : 'deny';
      },
    },
    // The ledger has the record of the whole action before its first read. The transport records each request.
    audit: { record: () => (running.getStore() ? NOTHING : null) },
  };

  /** The authority's handle for one of our refs, or one that nobody has. */
  function handleOf(inventory: Inventory, ref: string): string {
    return orNull(() => {
      if (ref === inventory.projectRef()) return authority.resolve(identity, { kind: 'project', alias: identity.project }).ref;
      const { kind, alias } = inventory.session.node(inventory.graph(), ref);
      return authority.resolve(identity, { kind, alias }).ref;
    }) ?? NOTHING;
  }

  return {
    ports,
    withheld: () => orNull(() => look()!.withheld) ?? [],

    async call(inventory, tools, tool, input, signal) {
      // Who owns what is looked up once for each action.
      known = null;
      let call: ResolvedCall;
      try { call = resolveCall(catalog, tool, input); } catch (e) {
        // Recorded as a request that names no operation. Its text is not repeated.
        if (e instanceof Refusal && (await audited.run(identity, { operation: 'unresolved', target: NOTHING }, async () => ({ value: null }))).auditId === null) throw unrecorded();
        throw e;
      }
      const { requestId, target } = call.input as { readonly requestId: string; readonly target: string };
      const action: Action = { operation: call.operation, target: handleOf(inventory, target), requestId };
      const covers = covered(call.operation);
      let answer: Result | null = null;
      let thrown: unknown = null;
      const done = await audited.run(identity, action, (context) => running.run({ action, context, covers }, async () => {
        try { answer = await tools.call(tool, input, signal); } catch (e) { thrown = e; throw e; }
        // So that the ledger does not call it a success.
        if (answer.data === undefined) throw new Error('no answer');
        return { value: answer };
      }));
      if (thrown !== null) throw thrown;
      const { auditId, code, status } = done;
      if (auditId === null || code === 'AUDIT_UNAVAILABLE') throw unrecorded();
      if (answer !== null) return checkResult(call, { ...(answer as Result), auditId });
      const error: ErrorCode = status === 'unavailable' ? 'UNAVAILABLE' : STALE.has(code ?? '') ? 'STALE' : 'DENIED';
      return checkResult(call, {
        v: 1, requestId, status: status === 'unavailable' ? 'unavailable' : 'denied', evidenceRefs: [], observedAt: isoTime(clock), warnings: code === 'APPROVAL_REQUIRED' ? ['approval-required'] : [], auditId,
        error: { code: error, retryable: error === 'UNAVAILABLE' },
      });
    },

    async lease(operation, zoneId) {
      const now = running.getStore();
      const spec = specs.get(operation);
      if (!now?.covers.has(operation) || !spec) return null;
      const { target, lease } = now.context;
      const scope = orNull(() => look()!.scope);
      const zone = zoneId === undefined ? undefined : scope?.zones.find((z) => z.zoneId === zoneId);
      if (!scope || (zoneId !== undefined && !zone)) return null;
      const inside = scope.resources.find((r) => r.kind === target.kind && r.alias === target.alias)?.zone;
      const place: Named = zone ? { kind: 'zone', alias: zone.alias } : { kind: 'account', alias: scope.accounts[0]!.alias };
      const own = target.kind !== 'project' && (zone === undefined || inside === zone.alias || target.alias === zone.alias);
      for (const { group } of spec.permissions.candidates) {
        try { return await lease(group, own ? target.ref : authority.resolve(identity, place).ref); } catch (e) { if (!(e instanceof Refusal)) throw e; }
      }
      return null;
    },
  };
}

const unrecorded = (): Refusal => new Refusal('AUDIT_UNAVAILABLE', 'the audit record could not be stored, so there is no answer');
