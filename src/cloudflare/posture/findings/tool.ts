// posture.assess and posture.compare for one trusted session.
import { digestJson } from '../../../core/digest.ts';
import type { Json } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { ResourceKind, Result } from '../../architecture/catalog/index.ts';
import { type AssignedScope, currentScope, type GraphSession, type Handler, unavailable } from '../../inventory/graph/index.ts';
import type { Snapshots } from '../controls/index.ts';
import { assess, type Assessment, compare } from './assess.ts';
import { parseBaseline, parseExceptions } from './contract.ts';
import { type BindingFact, type CaptureInput, type DependencyFacts, type GrantFact, type IdentityFacts, Kept, type Posture, type WorkerFacts } from './posture.ts';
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
    const once = (keys: readonly string[]): boolean => new Set(keys).size === keys.length;
    // Two readings of one thing could disagree, and then nobody could say which one counts.
    if (![snapshots.map((s) => `${s.view} ${s.target}`), workers.map((w) => w.target), dependencies.map((d) => d.target)].every(once)) throw new Refusal('INVALID', 'one posture holds one reading of each thing');
    const times = [...snapshots, ...workers, ...(identity ? [identity] : []), ...dependencies].map((x) => x.observedAt).sort();
    if (!times.length) throw new Refusal('INVALID', 'a posture needs at least one reading');
    const body = { project: scope.project, projectRef: session.projectRef(), environment: scope.environment, observedAt: times[0]!, controls: snapshots, workers, identity, dependencies };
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

  const handlers: Readonly<Record<string, Handler>> = {
    async 'posture.assess'(call, scope) {
      const { target, snapshotRef, baselineRef, exceptionsRef } = call.input as unknown as { target: string; snapshotRef: string; baselineRef: string; exceptionsRef?: string };
      if (target !== session.projectRef()) throw unavailable();
      const posture = postures.get(scope, snapshotRef);
      const result = assess({
        posture, baseline: document(baselineRef, baselines, parseBaseline), exceptions: exceptionsRef === undefined ? null : document(exceptionsRef, exceptions, parseExceptions), clock, refOf: session.refOf, rules,
      });
      assessments.put(scope, result);
      return {
        data: { assessmentRef: result.ref, snapshotRef, baselineRef, summary: result.summary as unknown as Json, findings: result.findings.slice(0, MAX_SHOWN) as unknown as Json }, observedAt: [posture.observedAt],
        warnings: [...result.notes, ...(result.findings.some((f) => f.classification === 'missing-evidence') ? ['missing-evidence'] : []), ...truncated(result.findings)],
      };
    },
    async 'posture.compare'(call, scope) {
      const { target, beforeRef, afterRef, ruleRef } = call.input as unknown as { target: string; beforeRef: string; afterRef: string; ruleRef: string };
      if (target !== session.projectRef()) throw unavailable();
      const [before, after] = [assessments.get(scope, beforeRef), assessments.get(scope, afterRef)];
      const { changes, verdict, reasons, passed } = compare(before, after, ruleRef);
      return { data: { verdict, why: reasons as Json, ruleRef, passed, changes: changes.slice(0, MAX_SHOWN) as unknown as Json }, observedAt: [after.observedAt], warnings: [...(verdict === 'unknown' && reasons.some((r) => r !== 'different-gap') ? ['missing-evidence'] : []), ...truncated(changes)] };
    },
  };
  return { capture, call: (tool, input) => session.call(tool, input, handlers) };
}
