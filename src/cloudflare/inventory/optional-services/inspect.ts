// capability.inspect for one trusted session.
import type { Json, JsonObject } from '../../../core/json-schema.ts';
import type { Result } from '../../architecture/catalog/index.ts';
import { type AssignedScope, codesOf, type Coverage, failureOf, type Graph, type GraphSession, type Handler, type Listed, timesOf, unavailable } from '../graph/index.ts';
import { type Availability, type Capability, KIND_OF } from './operations.ts';
import { type CapabilityProfile, entitledTo } from './profile.ts';
import { type Context, heldCount, isCut, READ_HELD, readModels, type Seen } from './readers.ts';

export interface CapabilityOptions {
  /** From createInventory, so that the graph shows what an inspection found. */
  readonly session: GraphSession;
  readonly profile: CapabilityProfile | null;
}
export interface Capabilities { call(tool: string, input: unknown, signal?: AbortSignal): Promise<Result> }

type YesNo = 'yes' | 'no' | 'unknown';
interface Levels { availability: Availability; reasons: string[]; documented: boolean; enabled: boolean; configured: YesNo; entitled: YesNo; permission: 'verified' | 'missing' | 'refused' | 'unknown'; observed: YesNo; bindingsKnown: boolean; verifiedAt?: string }

export function createCapabilities({ session, profile: given }: CapabilityOptions): Capabilities {
  const { project, environment } = session.options.session;
  // A profile of another project or environment is no profile.
  const profile = given?.project === project && given.environment === environment ? given : null;

  /** Whether every assigned Worker was read in full, so that a missing binding means something. */
  const bindingsKnown = (scope: AssignedScope): boolean => {
    const whole = new Set(session.observations(scope).filter((o) => o.coverage.state === 'complete').flatMap((o) => (o.edgesComplete ?? []).filter((e) => e.from.kind === 'worker' && e.kinds.includes('binds')).map((e) => `${o.account} ${e.from.providerId}`)));
    const workers = scope.resources.filter((r) => r.kind === 'worker');
    return workers.length > 0 && workers.every((w) => whole.has(`${w.account} ${w.providerId}`));
  };
  const boundBy = (graph: Graph, key: string): JsonObject[] => graph.edges.filter((e) => e.to === key && e.kind !== 'owns' && e.state !== 'absent')
    .map((e) => ({ ref: session.refOf(e.from), state: e.state === 'assigned' ? 'unknown' : e.state })).slice(0, 20);

  /** What the reads say together. One account that answers does not speak for another that does not. */
  const judge = (levels: Levels, all: readonly Coverage[]): void => {
    const states = all.map((c) => c.state);
    const reasons = all.flatMap((c) => c.reasons);
    levels.reasons = [...new Set(codesOf(...all))].slice(0, 10);
    const answered = all.filter((c) => failureOf(c) === null);
    levels.permission = reasons.includes('PROVIDER_DENIED') ? 'refused' : answered.length === all.length ? 'verified' : reasons.some((r) => r === 'GRANT_MISSING' || r === 'PERMISSION_UNDECLARED' || r === 'POLICY_DENIED') ? 'missing' : 'unknown';
    levels.observed = answered.length ? 'yes' : 'unknown';
    if (answered.length) levels.verifiedAt = [...timesOf(...answered)].sort()[0]!;
    levels.availability = states.every((s) => s === 'complete') ? 'available' : answered.length ? 'partial' : states.every((s) => s === 'inaccessible') && levels.permission === 'missing' ? 'no-permission' : states.every((s) => s === 'disabled') ? 'disabled' : 'unavailable';
  };
  const finish = (levels: Levels, items: readonly JsonObject[], all: readonly Coverage[] = []): Listed => ({
    items, beside: { ...levels }, observedAt: timesOf(...all),
    // A decision made here is a full answer. A read that failed is not.
    warnings: all.some((c) => c.calls > 0 || failureOf(c) === null) ? codesOf(...all) : [],
  });

  async function look(c: Context, capability: Capability): Promise<Listed> {
    const count = heldCount(c.scope, capability);
    const declared = profile?.declared?.includes(capability);
    const levels: Levels = {
      availability: 'disabled', reasons: [], documented: true, enabled: profile?.enabled.includes(capability) ?? false, configured: count > 0 || declared ? 'yes' : declared === undefined ? 'unknown' : 'no',
      entitled: profile ? entitledTo(profile, capability, session.options.clock) : 'unknown', permission: 'unknown', observed: 'unknown', bindingsKnown: bindingsKnown(c.scope),
    };
    const stop = (availability: Availability, reason: string): Listed => finish({ ...levels, availability, reasons: [reason] }, []);
    if (!levels.enabled) return stop('disabled', 'not-enabled-in-profile');
    if (levels.entitled === 'no') return stop('not-entitled', 'plan-does-not-include-it');
    if (capability === 'workersAI') {
      // The list is the same for everybody, so one account is enough. It says what exists, not what this project uses.
      const { items, coverage } = await readModels(c, c.scope.accounts[0]?.alias ?? '');
      judge(levels, [coverage]);
      return finish(levels, items.map((m) => ({ ref: session.refOf(`model ${m.name}`), model: m.name, ...(m.task === undefined ? {} : { task: m.task }) })), [coverage]);
    }
    if (!count) return stop('not-configured', declared ? 'declared-but-not-assigned' : 'nothing-assigned');
    const kind = KIND_OF[capability];
    const seen: Seen[] = [];
    for (const { alias } of c.scope.accounts) if (c.scope.resources.some((r) => r.kind === kind && r.account === alias)) seen.push(...await READ_HELD[capability](c, alias));
    const all = seen.flatMap((s) => [s.coverage, ...(s.also ?? [])]);
    judge(levels, all);
    session.learn(c.scope, seen.map(({ also: _a, ...s }) => ({ kind, ...s })));
    const graph = session.graph(c.scope);
    const related = session.relations(graph);
    const items = [...graph.nodes.values()].filter((n) => n.kind === kind).sort((a, b) => (a.alias < b.alias ? -1 : 1)).map((n) => {
      const facts = n.observed ?? {};
      const to = (k: 'worker' | 'durable-object'): string | undefined => graph.edges.find((e) => e.kind === 'dependsOn' && e.from === n.key && e.source !== 'declared' && graph.nodes.get(e.to)?.kind === k)?.to;
      const [worker, objects] = [to('worker'), to('durable-object')];
      return {
        ...session.present(n, related) as unknown as JsonObject, boundBy: boundBy(graph, n.key),
        details: { ...facts, ...(capability === 'workflows' && worker ? { workerRef: session.refOf(worker) } : {}), ...(capability === 'containers' && objects ? { objectRef: session.refOf(objects) } : {}) } as Json,
      };
    });
    const out = finish(levels, items, all);
    return isCut(c.scope, capability) ? { ...out, warnings: [...out.warnings, 'truncated'], beside: { ...out.beside, availability: levels.availability === 'available' ? 'partial' : levels.availability } } : out;
  }

  const inspect: Handler = async (call, scope, read) => {
    if (call.input.target !== session.projectRef()) throw unavailable();
    return session.page(call, scope, () => look({ scope, read }, call.spec.variant as Capability));
  };
  return { call: (tool, input, signal) => session.call(tool, input, { 'capability.inspect': inspect }, signal) };
}
