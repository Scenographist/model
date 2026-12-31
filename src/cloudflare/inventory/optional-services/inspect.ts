// capability.inspect for one trusted session.
import type { Json, JsonObject } from '../../../core/json-schema.ts';
import type { Result } from '../../architecture/catalog/index.ts';
import { type AssignedScope, codesOf, type Coverage, failureOf, type Graph, type GraphSession, type Handler, type Listed, timesOf, unavailable } from '../graph/index.ts';
import { type Availability, type Capability, KIND_OF } from './operations.ts';
import { type CapabilityProfile, capabilityProfile, entitledTo } from './profile.ts';
import { type Context, contextOf, heldCount, READ_HELD, readModels, type Seen } from './readers.ts';

export interface CapabilityOptions {
  /** From createInventory, so that the graph shows what an inspection found. */
  readonly session: GraphSession;
  readonly profile: CapabilityProfile | null;
}
export interface Capabilities { call(tool: string, input: unknown, signal?: AbortSignal): Promise<Result> }

type YesNo = 'yes' | 'no' | 'unknown';
/** Decided here, before anything reached the provider. */
const LOCAL: ReadonlySet<string> = new Set(['GRANT_MISSING', 'PERMISSION_UNDECLARED', 'POLICY_DENIED', 'GRANT_REQUIRED', 'NOT_ENABLED']);
const refusedHere = (c: Coverage): boolean => failureOf(c) !== null && c.reasons.some((r) => LOCAL.has(r));
const MAX_BOUND = 20;
interface Levels { availability: Availability; reasons: string[]; documented: boolean; enabled: boolean; configured: YesNo; entitled: YesNo; permission: 'verified' | 'missing' | 'refused' | 'unknown'; observed: YesNo; bindingsKnown: boolean; verifiedAt?: string }

/** Throws INVALID_PROFILE for a profile that `capabilityProfile` would refuse. */
export function createCapabilities({ session, profile: unchecked }: CapabilityOptions): Capabilities {
  const { project, environment } = session.options.session;
  // It switches services on, so its type is not taken on trust.
  const given = unchecked === null ? null : capabilityProfile(unchecked);
  // A profile of another project or environment is no profile.
  const profile = given?.project === project && given.environment === environment ? given : null;
  const entitlement = (capability: Capability): YesNo => profile ? entitledTo(profile, capability, session.options.clock) : 'unknown';

  /** Whether the last look at every assigned Worker is recent and whole, so that a missing binding means something. */
  const bindingsKnown = (scope: AssignedScope): boolean => {
    const workers = scope.resources.filter((r) => r.kind === 'worker');
    return workers.length > 0 && workers.every((w) => {
      const looks = session.observations(scope).filter((o) => o.kind === 'worker' && o.account === w.account && o.subject === w.providerId);
      const last = looks.reduce((t, o) => Math.max(t, Date.parse(o.coverage.observedAt)), 0);
      return session.options.clock.now() - last <= session.maxAgeMs && looks.filter((o) => Date.parse(o.coverage.observedAt) === last)
        .every((o) => o.coverage.state === 'complete' && (o.edgesComplete ?? []).some((e) => e.from.kind === 'worker' && e.from.providerId === w.providerId && e.kinds.includes('binds')));
    });
  };
  const boundBy = (graph: Graph, key: string): JsonObject[] => graph.edges.filter((e) => e.to === key && e.kind !== 'owns' && e.state !== 'absent')
    .map((e) => ({ ref: session.refOf(e.from), state: e.state === 'assigned' ? 'unknown' : e.state }));

  /** What the reads say together. One account that answers does not speak for another that does not. */
  const judge = (levels: Levels, all: readonly Coverage[]): void => {
    const states = all.map((c) => c.state);
    const reasons = all.flatMap((c) => c.reasons);
    levels.reasons = [...new Set(codesOf(...all))].slice(0, 10);
    const answered = all.filter((c) => failureOf(c) === null);
    levels.permission = reasons.includes('PROVIDER_DENIED') ? 'refused' : answered.length === all.length ? 'verified' : all.some(refusedHere) ? 'missing' : 'unknown';
    levels.observed = answered.length ? 'yes' : 'unknown';
    if (answered.length) levels.verifiedAt = [...timesOf(...answered)].sort()[0]!;
    levels.availability = states.every((s) => s === 'complete') ? 'available' : answered.length ? 'partial' : all.every(refusedHere) ? 'no-permission' : 'unavailable';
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
      entitled: entitlement(capability), permission: 'unknown', observed: 'unknown', bindingsKnown: bindingsKnown(c.scope),
    };
    const stop = (availability: Availability, reason: string): Listed => finish({ ...levels, availability, reasons: [reason] }, []);
    if (!levels.enabled) return stop('disabled', 'not-enabled-in-profile');
    if (levels.entitled === 'no') return stop('not-entitled', 'plan-does-not-include-it');
    if (capability === 'workersAI') {
      // The list is the same for everybody, so one account is enough. It says what exists, not what this project uses.
      const tried: Coverage[] = [];
      let answer: Awaited<ReturnType<typeof readModels>> | undefined;
      // The next account is asked only if this session may not ask the one before.
      for (const { alias } of c.scope.accounts) {
        const got = await readModels(c, alias);
        tried.push(got.coverage);
        if (!refusedHere(got.coverage)) { answer = got; break; }
      }
      const items = answer?.items ?? [];
      const all = answer ? [answer.coverage] : tried;
      judge(levels, all);
      return finish(levels, items.map((m) => ({ ref: session.refOf(`model ${m.name}`), model: m.name, ...(m.task === undefined ? {} : { task: m.task }) })), all);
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
    let bound = false;
    const seenAt: string[] = [];
    const items = [...graph.nodes.values()].filter((n) => n.kind === kind).sort((a, b) => (a.alias < b.alias ? -1 : 1)).map((n) => {
      const facts = n.observed ?? {};
      const to = (k: 'worker' | 'durable-object'): string | undefined => graph.edges.find((e) => e.kind === 'dependsOn' && e.from === n.key && e.source !== 'declared' && graph.nodes.get(e.to)?.kind === k)?.to;
      const [worker, objects] = [to('worker'), to('durable-object')];
      const by = boundBy(graph, n.key);
      if (by.length > MAX_BOUND) bound = true;
      const shown = session.present(n, related);
      // After a read that failed, what is shown is older than that read.
      seenAt.push(shown.observedAt);
      return {
        ...shown as unknown as JsonObject, boundBy: by.slice(0, MAX_BOUND),
        details: { ...facts, ...(capability === 'workflows' && worker ? { workerRef: session.refOf(worker) } : {}), ...(capability === 'containers' && objects ? { objectRef: session.refOf(objects) } : {}) } as Json,
      };
    });
    if (c.cut && levels.availability === 'available') levels.availability = 'partial';
    const out = finish(levels, items, all);
    return { ...out, observedAt: [...out.observedAt, ...seenAt], warnings: [...out.warnings, ...(c.cut || bound ? ['truncated'] : [])] };
  }

  const inspect: Handler = async (call, scope, read) => {
    if (call.input.target !== session.projectRef()) throw unavailable();
    const capability = call.spec.variant as Capability;
    const answer = await session.page(call, scope, () => look(contextOf(scope, read), capability));
    // A buffered page preserves its provider observations, while a positive entitlement can expire.
    return answer.data['entitled'] === 'yes' ? { ...answer, data: { ...answer.data, entitled: entitlement(capability) } } : answer;
  };
  return { call: (tool, input, signal) => session.call(tool, input, { 'capability.inspect': inspect }, signal) };
}
