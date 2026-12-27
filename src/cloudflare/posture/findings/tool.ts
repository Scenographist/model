// posture.assess and posture.compare for one trusted session.
import { digestJson } from '../../../core/digest.ts';
import type { Json } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { ResourceKind, Result } from '../../architecture/catalog/index.ts';
import { type AssignedResource, type AssignedScope, currentScope, type GraphSession, type Handler, unavailable } from '../../inventory/graph/index.ts';
import type { Snapshots } from '../controls/index.ts';
import { assess, type Assessment, compare } from './assess.ts';
import { type Exceptions, parseBaseline, parseExceptions } from './contract.ts';
import { type AddressFacts, type BindingFact, type BucketFacts, type CaptureInput, type DependencyFacts, type ExposureFacts, type GrantFact, type IdentityFacts, Kept, type Posture, type WorkerFacts } from './posture.ts';
import { MAX_SHOWN } from './operations.ts';
import { type Rule, RULES } from './rules.ts';

export interface PostureOptions {
  /** From createInventory. */
  readonly session: GraphSession;
  /** From createControls. */
  readonly controls: Snapshots;
  /** Reviewed documents by ref. The broker holds them, so a caller cannot bring its own. Null when there is none. */
  readonly baselines: (ref: string) => unknown;
  readonly exceptions?: (ref: string) => unknown;
  readonly rules?: readonly Rule[];
}
export interface PostureTools {
  /** Gathers finished readings into one posture and gives its ref. For the host, not for an agent. Makes no provider call. */
  capture(input: CaptureInput): string;
  call(tool: string, input: unknown): Promise<Result>;
}

const truncated = (all: readonly unknown[]): readonly string[] => (all.length > MAX_SHOWN ? ['truncated'] : []);

export function createPosture({ session, controls, baselines, exceptions = () => null, rules = RULES }: PostureOptions): PostureTools {
  const { clock } = session.options;
  const postures = new Kept<Posture>(clock), assessments = new Kept<Assessment>(clock);

  function scopeNow(): AssignedScope {
    const scope = currentScope(session.options);
    if (!scope) throw unavailable();
    return scope;
  }
  const refFor = (scope: AssignedScope, kind: ResourceKind, alias: string): string => {
    for (const n of session.graph(scope).nodes.values()) if (n.kind === kind && n.alias === alias) return session.refOf(n.key);
    throw unavailable();
  };
  /** A reading from the future would make old evidence look new for ever. */
  const past = (at: string): string => {
    if (!(Date.parse(at) <= clock.now())) throw new Refusal('INVALID', 'a reading has no valid time');
    return new Date(Date.parse(at)).toISOString();
  };

  function workerFacts(scope: AssignedScope, r: Result): WorkerFacts {
    const data = r.data as { resource?: { ref?: string; environment?: string }; cronState?: string; bindings?: readonly { name: string; target?: string; state: BindingFact['state']; targetState: string }[]; others?: readonly { readonly type: string; readonly count: number }[] } | undefined;
    if ((r.status !== 'ok' && r.status !== 'partial') || !data?.resource?.ref || !data.bindings || !data.others) throw new Refusal('INVALID', 'only an answer of worker.inspect with the view settings can be captured');
    const node = session.node(session.graph(scope), data.resource.ref);
    if (node.kind !== 'worker' || data.resource.environment !== scope.environment) throw unavailable();
    // Read without a configuration to compare with, every binding is "undeclared". That is nothing seen, and not drift.
    const compared = data.cronState === 'matched' || data.cronState === 'drifted' || data.bindings.some((b) => b.state !== 'undeclared' && b.state !== 'unknown');
    return {
      target: data.resource.ref, evidence: session.refOf(`reading ${digestJson([r.requestId, r.auditId, data as unknown as Json])}`), observedAt: past(r.observedAt),
      // Any warning of the reading, such as a binding that could not be read, means that something may be missing.
      others: compared ? data.others.map(({ type, count }) => ({ type, count })) : [],
      complete: r.status === 'ok' && compared, bindings: data.bindings.map((b) => ({ name: b.name, to: b.target ?? null, state: compared ? b.state : 'unknown' as const, place: b.targetState === 'not-assigned' ? 'outside' as const : b.targetState === 'unknown' ? 'unknown' as const : 'inside' as const })),
    };
  }
  /** What both new readings share: a finished answer about one assigned resource of the right kind. */
  function finished<T extends { readonly target?: string }>(scope: AssignedScope, r: Result, kind: ResourceKind, has: (data: T) => boolean, what: string): T & { readonly target: string; readonly evidence: string; readonly observedAt: string } {
    const data = r.data as T | undefined;
    if ((r.status !== 'ok' && r.status !== 'partial') || !data?.target || !has(data)) throw new Refusal('INVALID', `only an answer of ${what} can be captured`);
    if (session.node(session.graph(scope), data.target).kind !== kind) throw unavailable();
    return { ...data, target: data.target, evidence: session.refOf(`reading ${digestJson([r.requestId, r.auditId, data as unknown as Json])}`), observedAt: past(r.observedAt) };
  }
  type Switch = { readonly live: ExposureFacts['workersDev'] };
  function exposureFacts(scope: AssignedScope, r: Result): ExposureFacts {
    const { target, evidence, observedAt, workersDev, previewUrls } = finished<{ target?: string; workersDev?: Switch; previewUrls?: Switch }>(scope, r, 'worker', (d) => !!d.workersDev && !!d.previewUrls, 'worker.inspect with the view exposure');
    return { target, evidence, observedAt, workersDev: workersDev!.live, previewUrls: previewUrls!.live };
  }
  function bucketFacts(scope: AssignedScope, r: Result): BucketFacts {
    const d = finished<{ target?: string } & Partial<Pick<BucketFacts, 'developmentUrl' | 'domainsKnown' | 'domains'>>>(scope, r, 'r2', (x) => !!x.developmentUrl && !!x.domains, 'state.inspect with the view publicAccess');
    return { target: d.target, evidence: d.evidence, observedAt: d.observedAt, developmentUrl: d.developmentUrl!, domainsKnown: d.domainsKnown === true, domains: d.domains!.map(({ enabled, zoneState, domainRef }) => ({ enabled, zoneState, domainRef })) };
  }
  /** Nobody hands these over. The session knows what `worker.inspect` with the view `routes` has read. */
  function addressFacts(scope: AssignedScope, on: AssignedResource): AddressFacts {
    const graph = session.graph(scope), target = refFor(scope, 'worker', on.alias);
    const about = session.observations(scope).filter((o) => o.account === on.account && o.subject === on.providerId && o.coverage.state === 'complete');
    // One list of domains, and one of routes for each zone of the account.
    const lists = [about.filter((o) => o.kind === 'domain'), ...scope.zones.filter((z) => z.account === on.account).map((z) => about.filter((o) => o.kind === 'route' && o.zone === z.alias))];
    const times = lists.map((l) => l.map((o) => o.coverage.observedAt).sort().at(-1) ?? null);
    return {
      target, readAt: times.includes(null) ? null : times.sort()[0]!, outside: about.some((o) => o.coverage.reasons.includes('DOMAIN_OUTSIDE_SCOPE')),
      found: graph.edges.filter((e) => e.kind === 'routesTo' && session.refOf(e.to) === target).map((e) => ({ ref: session.refOf(e.from), revision: graph.nodes.get(e.from)?.revision ?? null })).sort((a, b) => (a.ref < b.ref ? -1 : 1)),
    };
  }
  function identityFacts(scope: AssignedScope, { report, observedAt }: NonNullable<CaptureInput['identity']>): IdentityFacts {
    if (report.view !== 'permissions' || !report.aliases.some((a) => a.kind === 'project' && a.alias === scope.project)) throw new Refusal('INVALID', 'only the permissions of this project can be captured');
    const fact = (g: { readonly slot: string; readonly permissionGroup: string; readonly scopeAlias: string }): GrantFact => {
      const zone = scope.zones.find((z) => z.alias === g.scopeAlias);
      return { slot: g.slot, group: g.permissionGroup, scope: refFor(scope, zone ? 'zone' : 'account', g.scopeAlias), within: zone ? refFor(scope, 'account', zone.account) : null };
    };
    // A grant that has run out since then is no longer known.
    const lapsed = (g: { readonly expiresAt: string }): boolean => !(clock.now() < Date.parse(g.expiresAt));
    return {
      evidence: session.refOf(`reading ${digestJson([report as unknown as Json, observedAt])}`), observedAt: past(observedAt), scopes: [...scope.accounts.map((a) => refFor(scope, 'account', a.alias)), ...scope.zones.map((z) => refFor(scope, 'zone', z.alias))],
      verified: report.verifiedGrants.filter((g) => !lapsed(g)).map(fact), unverified: [...report.unknownGrants, ...report.verifiedGrants.filter(lapsed)].map(fact),
    };
  }

  function capture(input: CaptureInput): string {
    const scope = scopeNow();
    const snapshots = (input.controls ?? []).map((ref) => controls.get(scope, ref));
    const workers = (input.workers ?? []).map((r) => workerFacts(scope, r));
    const identity = input.identity ? identityFacts(scope, input.identity) : null;
    const dependencies = (input.dependencies ?? []).map((d): DependencyFacts => {
      session.node(session.graph(scope), d.target);
      return { ...structuredClone(d), observedAt: past(d.observedAt), evidence: session.refOf(`reading ${digestJson(d as unknown as Json)}`) };
    });
    const exposure = (input.exposure ?? []).map((r) => exposureFacts(scope, r)), buckets = (input.buckets ?? []).map((r) => bucketFacts(scope, r));
    const once = (keys: readonly string[]): boolean => new Set(keys).size === keys.length;
    // Two readings of one thing could disagree, and then nobody could say which one counts.
    if (![snapshots.map((s) => `${s.view} ${s.target}`), workers.map((w) => w.target), dependencies.map((d) => d.target), exposure.map((e) => e.target), buckets.map((x) => x.target)].every(once)) throw new Refusal('INVALID', 'one posture holds one reading of each thing');
    const times = [...snapshots, ...workers, ...(identity ? [identity] : []), ...dependencies, ...exposure, ...buckets].map((x) => x.observedAt).sort();
    if (!times.length) throw new Refusal('INVALID', 'a posture needs at least one reading');
    const without = (kind: ResourceKind, read: readonly { readonly target: string }[]): string[] => scope.resources.filter((r) => r.kind === kind).map((r) => refFor(scope, kind, r.alias)).filter((ref) => !read.some((x) => x.target === ref)).sort();
    const addresses = scope.resources.filter((r) => r.kind === 'worker').map((r) => addressFacts(scope, r)).sort((a, b) => (a.target < b.target ? -1 : 1));
    const body = { project: scope.project, projectRef: session.projectRef(), environment: scope.environment, observedAt: times[0]!, controls: snapshots, workers, identity, dependencies, exposure, buckets, addresses, unread: { workers: without('worker', exposure), buckets: without('r2', buckets) } };
    return postures.put(scope, { ref: session.refOf(`posture ${digestJson(body as unknown as Json)}`), ...body }).ref;
  }

  /** One that does not exist gives the same refusal as one of another project, which `assess` refuses. */
  function document<T extends { readonly ref: string }>(ref: string, find: (ref: string) => unknown, parse: (v: unknown) => T): T {
    const found = find(ref);
    if (found === null || found === undefined) throw unavailable();
    let d: T;
    try { d = parse(found); } catch (error) { if (error instanceof Refusal) throw unavailable(); throw error; }
    if (d.ref !== ref) throw unavailable();
    return d;
  }

  /** Exceptions that are ours and do not fit must not take the findings away with them. They count for nothing instead. Whose they are has to be plain, or it is the one refusal. */
  function waivers(scope: AssignedScope, ref: string): Exceptions | 'not-usable' {
    const found = exceptions(ref) as { readonly ref?: unknown; readonly project?: unknown; readonly environment?: unknown } | null | undefined;
    if (typeof found !== 'object' || found === null || found.ref !== ref || found.project !== scope.project || found.environment !== scope.environment) throw unavailable();
    try { return parseExceptions(found); } catch { return 'not-usable'; }
  }

  const handlers: Readonly<Record<string, Handler>> = {
    async 'posture.assess'(call, scope) {
      const { target, snapshotRef, baselineRef, exceptionsRef } = call.input as unknown as { target: string; snapshotRef: string; baselineRef: string; exceptionsRef?: string };
      if (target !== session.projectRef()) throw unavailable();
      const posture = postures.get(scope, snapshotRef);
      const result = assess({
        posture, baseline: document(baselineRef, baselines, parseBaseline), exceptions: exceptionsRef === undefined ? null : waivers(scope, exceptionsRef), clock, refOf: session.refOf, rules,
      });
      assessments.put(scope, result);
      return {
        data: { assessmentRef: result.ref, snapshotRef, baselineRef, summary: result.summary as unknown as Json, findings: result.findings.slice(0, MAX_SHOWN) as unknown as Json, exceptions: { state: result.exceptions.state, rejected: result.exceptions.rejected.map(({ position, id, problems }) => ({ position, ...(id === undefined ? {} : { id }), problems })) } as unknown as Json }, observedAt: [posture.observedAt],
        warnings: [...result.notes, ...(result.exceptions.state === 'not-usable' ? ['exceptions-not-usable'] : []), ...(result.exceptions.rejected.length ? ['exception-rejected'] : []), ...(result.findings.some((f) => f.classification === 'missing-evidence') ? ['missing-evidence'] : []), ...truncated(result.findings)],
      };
    },
    async 'posture.compare'(call, scope) {
      const { target, beforeRef, afterRef, ruleRef } = call.input as unknown as { target: string; beforeRef: string; afterRef: string; ruleRef: string };
      if (target !== session.projectRef()) throw unavailable();
      const [before, after] = [assessments.get(scope, beforeRef), assessments.get(scope, afterRef)];
      const { changes, verdict, reasons, passed } = compare(before, after, ruleRef, clock.now());
      return { data: { verdict, why: reasons as Json, ruleRef, passed, changes: changes.slice(0, MAX_SHOWN) as unknown as Json }, observedAt: [after.observedAt], warnings: [...(verdict === 'unknown' && reasons.some((r) => r !== 'different-gap') ? ['missing-evidence'] : []), ...truncated(changes)] };
    },
  };
  return { capture, call: (tool, input) => session.call(tool, input, handlers) };
}
