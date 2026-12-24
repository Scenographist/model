// inventory.list, inventory.search and inventory.get for one trusted session.
//
// Every call reads the scope again. If the authority changed in any way, all
// observations are dropped and the graph is rebuilt from the declaration and
// the new assignment, so nothing an earlier grant showed can outlive it.
import { isoTime } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import {
  type Catalog, checkResult, type ErrorCode, LIMITS, operationId, type Page, resolveCall, type ResolvedCall, type Resource, type ResourceKind, type Result,
} from '../../architecture/catalog/index.ts';
import { collect, type CollectorPorts, type Coverage, currentScope, writeAudit } from './collect.ts';
import { buildGraph, type Declaration, type Freshness, freshnessOf, type Graph, type GraphNode, nodeKey, type NodeState, type Observation } from './graph.ts';
import { type CursorBinding, Cursors, refMaker } from './handles.ts';
import type { AssignedScope } from './ports.ts';
import type { ReadContext, Reader } from './readers.ts';

export interface InventoryItem extends Resource {
  readonly state: NodeState;
  readonly freshness: Freshness;
  readonly drift: readonly string[];
  readonly reasons: readonly string[];
}

export interface InventoryOptions extends CollectorPorts {
  readonly catalog: Catalog;
  readonly declaration: Declaration | null;
  readonly readers: Readonly<Partial<Record<ResourceKind, Reader>>>;
  /** Broker secret for refs, at least 32 bytes. */
  readonly refKey: Uint8Array;
  /** Source of random cursor handles. */
  readonly random: () => string;
  /** How long a read counts as current. */
  readonly maxAgeMs?: number;
  /** Provider reads that one request may start. */
  readonly maxReads?: number;
  /** Labels everything observed as a fixture. True until a real transport exists. */
  readonly synthetic?: boolean;
}

export interface Inventory {
  /** Answers a tool call. Throws a Refusal for a malformed request, or when the audit record fails. */
  call(tool: string, input: unknown): Promise<Result>;
  /** The target that stands for this session's project and environment. */
  projectRef(): string;
  /** The graph as this session may see it now, for analysis inside the broker. */
  graph(): Graph;
}

const code = (reason: string): string => reason.toLowerCase().replaceAll('_', '-');
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const placeOf = (o: Observation): string => JSON.stringify([o.kind, o.account, o.zone ?? null, o.subject ?? null]);

export function createInventory(options: InventoryOptions): Inventory {
  const { catalog, session, clock, declaration, readers, maxAgeMs = 5 * 60_000, maxReads = 60, synthetic = true } = options;
  const refOf = refMaker(options.refKey);
  const cursors = new Cursors(clock, options.random);
  /** What is known, and the authority it was learned under. */
  let known: { authority: string; observations: readonly Observation[]; readAt: Map<ResourceKind, number>; graph: Graph | null } | null = null;

  const authorityOf = (s: AssignedScope): string => digestJson([s.policyRevision, s.credentialGeneration, digestJson(s)]);
  const knownFor = (scope: AssignedScope) => {
    const authority = authorityOf(scope);
    if (known?.authority !== authority) known = { authority, observations: [], readAt: new Map(), graph: null };
    return known;
  };
  const graphFor = (scope: AssignedScope): Graph => {
    const k = knownFor(scope);
    return (k.graph ??= buildGraph({ scope, declaration, observations: k.observations }));
  };
  const projectKey = (): string => nodeKey(session, null, null, { kind: 'project', providerId: session.project });

  async function refresh(kind: ResourceKind, scope: AssignedScope, deadline: number): Promise<void> {
    const reader = readers[kind];
    const k = knownFor(scope);
    const last = k.readAt.get(kind);
    if (!reader || (last !== undefined && clock.now() - last <= maxAgeMs)) return;
    let left = maxReads;
    const read: ReadContext['read'] = (reading) => {
      const time = Math.min(deadline - clock.now(), LIMITS.deadlineMs.max);
      if (left-- > 0 && time >= LIMITS.deadlineMs.min) return collect(options, reading, time);
      const coverage: Coverage = { state: 'unavailable', reasons: [time < LIMITS.deadlineMs.min ? 'TIMEOUT' : 'BUDGET_SPENT'], calls: 0, observedAt: isoTime(clock) };
      return Promise.resolve({ items: [], coverage });
    };
    const fresh = await reader({ scope, read });
    const now = currentScope(options);
    // Read under an authority that has ended since. Forget it.
    if (now === null || known !== k || authorityOf(now) !== k.authority) return;
    const complete = new Set(fresh.filter((o) => o.coverage.state === 'complete').map(placeOf));
    const again = new Set(fresh.map(placeOf));
    // A failed read does not erase the last good answer. That one stays, and ages.
    k.observations = [...k.observations.filter((o) => !complete.has(placeOf(o)) && !(again.has(placeOf(o)) && o.coverage.state !== 'complete')), ...fresh];
    // Only an answer is worth keeping. After a failure the next request asks again.
    if (fresh.every((o) => o.coverage.state !== 'unavailable')) k.readAt.set(kind, clock.now());
    k.graph = null;
  }

  const relations = (graph: Graph): Map<string, Set<string>> => {
    const out = new Map<string, Set<string>>();
    for (const e of graph.edges) {
      if (e.kind === 'owns' || e.state === 'absent') continue;
      const to = out.get(e.from) ?? new Set();
      out.set(e.from, to.add(refOf(e.to)));
    }
    return out;
  };
  const present = (n: GraphNode, related: ReadonlyMap<string, ReadonlySet<string>>): InventoryItem => ({
    ref: refOf(n.key), kind: n.kind, nameAlias: n.alias, environment: session.environment, ...(n.revision === null ? {} : { revision: n.revision }),
    // Never read: the time is that of this look at the declaration and the assignment.
    observedAt: n.observedAt ?? isoTime(clock), source: n.observedAt === null ? 'declared' : synthetic ? 'fixture' : 'observed',
    relations: [...(related.get(n.key) ?? [])].sort().slice(0, 100),
    state: n.state, freshness: freshnessOf(n.observedAt, clock.now(), maxAgeMs), drift: n.drift.slice(0, 40), reasons: n.reasons.map(code).slice(0, 20),
  });

  interface Answer { readonly data: JsonObject; readonly items: readonly InventoryItem[]; readonly warnings: readonly string[]; readonly next?: string }

  function pageOf(call: ResolvedCall, scope: AssignedScope, graph: Graph, pick: (n: GraphNode) => boolean): Answer {
    const { page = {}, requestId: _r, deadlineMs: _d, ...query } = call.input as ResolvedCall['input'] & { page?: Page };
    const { limit = 50, cursor, filter = {} } = page;
    const binding: CursorBinding = { subject: session.subject, scope, graph: graph.digest, query: { ...query, filter, tool: call.operation }, limit };
    const after = cursor === undefined ? null : cursors.open(cursor, binding);
    const position = (n: GraphNode): string => `${n.alias} ${n.key}`;
    const rest = [...graph.nodes.values()]
      .filter((n) => n.kind === call.spec.variant && pick(n) && (filter['state'] === undefined || n.state === filter['state']) && (filter['nameAlias'] === undefined || n.alias === filter['nameAlias']))
      .sort((a, b) => byText(position(a), position(b)))
      .filter((n) => after === null || byText(position(n), after) > 0);
    const shown = rest.slice(0, limit);
    const related = relations(graph);
    const items = shown.map((n) => present(n, related));
    return {
      data: { items: items as unknown as readonly JsonObject[] }, items, warnings: items.some((i) => i.freshness === 'stale') ? ['stale'] : [],
      ...(rest.length > shown.length ? { next: cursors.issue(binding, position(shown.at(-1)!)) } : {}),
    };
  }

  const byRef = (graph: Graph, ref: string): GraphNode => {
    for (const n of graph.nodes.values()) if (refOf(n.key) === ref) return n;
    // The same words for a ref that never existed and for one that belongs to somebody else.
    throw new Refusal('DENIED', 'the resource is not available');
  };

  async function answer(call: ResolvedCall, scope: AssignedScope): Promise<Answer> {
    const { target } = call.input;
    if (call.spec.tool === 'inventory.get') {
      const graph = graphFor(scope);
      const node = byRef(graph, target);
      const near = graph.edges.filter((e) => e.from === node.key || e.to === node.key)
        // Containment last, so that it cannot crowd out the rest.
        .sort((a, b) => Number(a.kind === 'owns') - Number(b.kind === 'owns'));
      const resource = present(node, relations(graph));
      const edges = near.slice(0, 100).map((e) => ({
        kind: e.kind, direction: e.from === node.key ? 'out' : 'in', ref: refOf(e.from === node.key ? e.to : e.from), ...(e.label === null ? {} : { label: e.label }),
        state: e.state, source: e.source, confidence: e.confidence,
      }));
      return { data: { resource: resource as unknown as JsonObject, edges, moreEdges: near.length > edges.length }, items: [resource], warnings: resource.freshness === 'stale' ? ['stale'] : [] };
    }
    if (target !== refOf(projectKey())) throw new Refusal('DENIED', 'the resource is not available');
    const kind = call.spec.variant as ResourceKind;
    if (call.spec.tool === 'inventory.search') {
      const { aliasPrefix } = call.input as unknown as { aliasPrefix: string };
      return pageOf(call, scope, graphFor(scope), (n) => n.alias.startsWith(aliasPrefix));
    }
    const { parentRef, page } = call.input as unknown as { parentRef?: string; page?: Page };
    // Before any read: a request that will be refused must not cause one.
    if (parentRef !== undefined) byRef(graphFor(scope), parentRef);
    if (page?.cursor === undefined) await refresh(kind, scope, clock.now() + (call.input.deadlineMs ?? call.spec.budget.deadlineMs));
    const now = currentScope(options);
    if (now === null || authorityOf(now) !== authorityOf(scope)) throw new Refusal('DENIED', 'the authority changed during the request');
    const graph = graphFor(scope);
    const parent = parentRef === undefined ? null : byRef(graph, parentRef).key;
    const out = pageOf(call, scope, graph, (n) => parent === null || n.parent === parent);
    const reads = knownFor(scope).observations.filter((o) => o.kind === kind && o.coverage.state !== 'complete');
    const why = readers[kind] ? reads.flatMap((o) => o.coverage.reasons.map(code)) : ['not-read'];
    return { ...out, warnings: [...new Set([...out.warnings, ...why])].sort().slice(0, LIMITS.warnings) };
  }

  return {
    projectRef: () => refOf(projectKey()),
    graph() {
      const scope = currentScope(options);
      if (scope === null) throw new Refusal('DENIED', 'the session has no scope');
      return graphFor(scope);
    },
    async call(tool, input) {
      const started = clock.now();
      const audit = (operation: string, outcome: string, inputDigest: string): string => writeAudit(options, {
        operation, phase: outcome === 'ok' || outcome === 'partial' ? 'result' : 'denied', policyRevision: currentScope(options)?.policyRevision ?? null, inputDigest, outcome,
        providerRequestIds: [], calls: 0, durationMs: clock.now() - started,
      });
      let call: ResolvedCall;
      try {
        call = resolveCall(catalog, tool, input);
      } catch (error) {
        // The input is not trusted enough even to be digested.
        if (error instanceof Refusal) audit('unresolved', error.code, digestJson(null));
        throw error;
      }
      const inputDigest = digestJson(call.input);
      const base = { v: 1, requestId: call.input.requestId } as const;
      const denied = (why: ErrorCode): Result => checkResult(call, {
        ...base, status: 'denied', evidenceRefs: [], observedAt: isoTime(clock), warnings: [], auditId: audit(call.operation, why, inputDigest), error: { code: why, retryable: false },
      });
      const scope = currentScope(options);
      if (scope === null || !['inventory.list', 'inventory.search', 'inventory.get'].includes(call.spec.tool) || !scope.allowedOps.includes(operationId(call.spec))) return denied('DENIED');
      try {
        const { data, items, warnings, next } = await answer(call, scope);
        const status = warnings.length ? 'partial' : 'ok';
        return checkResult(call, {
          ...base, status, data, evidenceRefs: [refOf(`evidence ${graphFor(scope).digest}`)],
          // The oldest thing shown, so that the answer never looks newer than it is.
          observedAt: items.map((i) => i.observedAt).sort()[0] ?? isoTime(clock), warnings, auditId: audit(call.operation, status, inputDigest),
          ...(next === undefined ? {} : { next }), ...(status === 'partial' ? { error: { code: 'PARTIAL', retryable: true } } : {}),
        });
      } catch (error) {
        if (error instanceof Refusal && (error.code === 'DENIED' || error.code === 'STALE')) return denied(error.code);
        throw error;
      }
    },
  };
}
