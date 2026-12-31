// What one trusted session knows, and the frame around every tool call.
//
// The scope is read again for every call. If the authority changed in any way,
// all observations are dropped and the graph is rebuilt from the declaration
// and the new assignment, so nothing an earlier grant showed can outlive it.
import { isoTime } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import {
  type Catalog, checkResult, type ErrorCode, LIMITS, operationId, resolveCall, type ResolvedCall, type Resource, type ResourceKind, type Result, type Status,
} from '../../architecture/catalog/index.ts';
import { authorityOf, collect, type Collected, type CollectorPorts, type Coverage, currentScope, type Reading, writeAudit } from './collect.ts';
import { buildGraph, type Declaration, type Freshness, freshnessOf, type Graph, type GraphNode, nodeKey, type NodeState, type Observation } from './graph.ts';
import { type CursorBinding, Cursors, refMaker } from './handles.ts';
import type { AssignedResource, AssignedScope } from './ports.ts';

export interface InventoryItem extends Resource {
  readonly state: NodeState;
  readonly freshness: Freshness;
  readonly drift: readonly string[];
  readonly reasons: readonly string[];
}

export interface SessionOptions extends CollectorPorts {
  readonly catalog: Catalog;
  readonly declaration: Declaration | null;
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

/** Runs one read within what is left of the request's time and reads. */
export type Read = <T>(reading: Reading<T>) => Promise<Collected<T>>;

/** What a tool found. `failure` replaces the data. */
export interface Answer {
  readonly data: JsonObject;
  /** When each thing shown was read. The result carries the oldest. */
  readonly observedAt: readonly string[];
  readonly warnings: readonly string[];
  readonly next?: string;
  readonly failure?: { readonly status: Status; readonly code: ErrorCode } | null;
}
export type Handler = (call: ResolvedCall, scope: AssignedScope, read: Read) => Promise<Answer>;

/** A coverage reason as a warning code. */
export const codeOf = (reason: string): string => reason.toLowerCase().replaceAll('_', '-');
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** A read about connections does not stand in for one about the resource. */
const placeOf = (o: Observation): string => JSON.stringify([o.kind, o.account, o.zone ?? null, o.subject ?? null, o.edgesOnly ?? false]);
export const unavailable = (): Refusal => new Refusal('DENIED', 'the resource is not available');

/** How to report a read that gave nothing. Null when there is something to show. */
export function failureOf({ state, reasons }: Coverage): Answer['failure'] {
  if (state === 'complete' || state === 'partial') return null;
  if (reasons.includes('THROTTLED')) return { status: 'unavailable', code: 'THROTTLED' };
  if (reasons.includes('TIMEOUT')) return { status: 'unavailable', code: 'TIMEOUT' };
  // "denied" means that it was decided here. The provider's own refusal is a missing answer.
  if (reasons.some((r) => ['PROVIDER_DENIED', 'PROVIDER_UNAVAILABLE', 'BUDGET_SPENT', 'CANCELLED'].includes(r))) return { status: 'unavailable', code: 'UNAVAILABLE' };
  return state === 'unavailable' ? { status: 'failed', code: 'PROVIDER' } : { status: 'denied', code: 'DENIED' };
}

/** Warnings about something that can pass by itself. After all others, the same question gets the same answer. */
const PASSING: ReadonlySet<string> = new Set(['throttled', 'timeout', 'provider-unavailable', 'budget-spent', 'query-budget-spent', 'cancelled', 'partial-answer', 'changed-during-read']);
const mayPass = (code: ErrorCode, warnings: readonly string[]): boolean =>
  code === 'THROTTLED' || code === 'TIMEOUT' || ((code === 'UNAVAILABLE' || code === 'PARTIAL') && warnings.some((w) => PASSING.has(w)));

/** A list that was read in full, or as far as its limits allow. */
export interface Listed {
  readonly items: readonly JsonObject[];
  /** Shown next to the items, on every page. */
  readonly beside?: JsonObject;
  readonly observedAt: readonly string[];
  readonly warnings: readonly string[];
  readonly failure?: Answer['failure'];
}

interface Known { readonly authority: string; readonly epoch: number; observations: readonly Observation[]; readonly readAt: Map<ResourceKind, number>; graph: Graph | null }

export class GraphSession {
  readonly options: SessionOptions;
  readonly maxAgeMs: number;
  /** The public ref for a node key or any other broker-side identity. */
  readonly refOf: (key: string) => string;
  readonly #lists: Cursors<Listed>;
  #known: Known | null = null;
  #epoch = 0;

  constructor(options: SessionOptions) {
    this.options = options;
    this.maxAgeMs = options.maxAgeMs ?? 5 * 60_000;
    this.refOf = refMaker(options.refKey);
    this.#lists = new Cursors(options.clock, options.random, { max: 100 });
  }

  /** The target that stands for this session's project and environment. */
  projectRef(): string {
    const { session } = this.options;
    return this.refOf(nodeKey(session, null, null, { kind: 'project', providerId: session.project }));
  }

  #knownFor(scope: AssignedScope): Known {
    const authority = authorityOf(scope);
    if (this.#known?.authority !== authority) this.#known = { authority, epoch: ++this.#epoch, observations: [], readAt: new Map(), graph: null };
    return this.#known;
  }

  /** Observing a withdrawn scope invalidates saved pages even when the call will be denied. */
  #remember(scope: AssignedScope | null): Known | null {
    if (scope === null) {
      this.#known = null;
      return null;
    }
    return this.#knownFor(scope);
  }

  graph(scope: AssignedScope): Graph {
    const k = this.#knownFor(scope);
    return (k.graph ??= buildGraph({ scope, declaration: this.options.declaration, observations: k.observations }));
  }

  observations(scope: AssignedScope): readonly Observation[] { return this.#knownFor(scope).observations; }

  /** True when a kind was read and answered a short time ago. */
  isCurrent(scope: AssignedScope, kind: ResourceKind): boolean {
    const last = this.#knownFor(scope).readAt.get(kind);
    return last !== undefined && this.options.clock.now() - last <= this.maxAgeMs;
  }

  /** Why the graph may not show everything of a kind. Empty when all of it was read. */
  gaps(scope: AssignedScope, kind: ResourceKind): string[] {
    const known = this.#knownFor(scope);
    const why = known.observations.filter((o) => o.kind === kind && !o.edgesOnly && o.coverage.state !== 'complete').flatMap((o) => o.coverage.reasons.map(codeOf));
    return why.length || known.readAt.has(kind) ? why : ['not-read'];
  }

  /** When the provider last answered about one resource, or 0. */
  answeredAt(scope: AssignedScope, kind: ResourceKind, account: string, subject: string): number {
    return Math.max(0, ...this.#knownFor(scope).observations.filter((o) => o.kind === kind && o.account === account && o.subject === subject && o.coverage.state !== 'unavailable').map((o) => Date.parse(o.coverage.observedAt)));
  }

  /** Adds what was read under `scope`. Throws when that authority has ended since. `kind` marks a whole kind as read. */
  learn(scope: AssignedScope, fresh: readonly Observation[], kind?: ResourceKind): void {
    this.check(scope);
    const k = this.#knownFor(scope);
    const state = new Map(fresh.map((o) => [placeOf(o), o.coverage.state]));
    // A failed read does not erase the last good answer. That one stays, and ages.
    // Except a zone that is not known to be ours any more: that ends all that was seen of it.
    const withdrawn = new Set(fresh.filter((o) => o.withdrawn).map((o) => `${o.account} ${o.subject}`));
    const zones = new Map(scope.zones.map((z) => [z.alias, `${z.account} ${z.zoneId}`]));
    k.observations = [...k.observations.filter((o) => {
      const now = state.get(placeOf(o));
      if (withdrawn.size && (withdrawn.has(o.zone === undefined ? '' : zones.get(o.zone)!) || (o.kind === 'zone' && withdrawn.has(`${o.account} ${o.subject}`)))) return false;
      return now !== 'complete' && !(now !== undefined && o.coverage.state !== 'complete');
    }), ...fresh];
    // Only a whole answer, or a refusal, is worth keeping. Otherwise the next request asks again.
    if (kind !== undefined && fresh.every((o) => o.coverage.state !== 'unavailable' && o.coverage.state !== 'partial')) k.readAt.set(kind, this.options.clock.now());
    k.graph = null;
  }

  /** Throws when the session no longer has exactly this scope. */
  check(scope: AssignedScope): void {
    if (this.#remember(currentScope(this.options))?.authority !== authorityOf(scope)) throw new Refusal('DENIED', 'the authority changed during the request');
  }

  /** The same refusal for a ref that never existed and for one that belongs to somebody else. */
  node(graph: Graph, ref: string): GraphNode {
    for (const n of graph.nodes.values()) if (this.refOf(n.key) === ref) return n;
    throw unavailable();
  }

  /** The assignment behind a node, with its provider identity. For use inside the broker only. */
  assigned(scope: AssignedScope, node: GraphNode): AssignedResource {
    const account = new Map(scope.accounts.map((a) => [a.alias, a.accountId]));
    const zone = new Map(scope.zones.map((z) => [z.alias, z.zoneId]));
    const found = scope.resources.find((r) => r.kind === node.kind && nodeKey(scope, account.get(r.account)!, r.zone === undefined ? null : zone.get(r.zone)!, r) === node.key);
    if (!found || node.reasons.some((r) => r.includes('OWNERSHIP'))) throw unavailable();
    return found;
  }

  relations(graph: Graph): ReadonlyMap<string, ReadonlySet<string>> {
    const out = new Map<string, Set<string>>();
    for (const e of graph.edges) {
      if (e.kind === 'owns' || e.state === 'absent') continue;
      const to = out.get(e.from) ?? new Set();
      out.set(e.from, to.add(this.refOf(e.to)));
    }
    return out;
  }

  present(n: GraphNode, related: ReadonlyMap<string, ReadonlySet<string>>): InventoryItem {
    const { clock, session, synthetic = true } = this.options;
    return {
      ref: this.refOf(n.key), kind: n.kind, nameAlias: n.alias, environment: session.environment, ...(n.revision === null ? {} : { revision: n.revision }),
      // Never read: the time is that of this look at the declaration and the assignment.
      observedAt: n.observedAt ?? isoTime(clock), source: n.observedAt === null ? 'declared' : synthetic ? 'fixture' : 'observed',
      relations: [...(related.get(n.key) ?? [])].sort(byText).slice(0, 100),
      state: n.state, freshness: freshnessOf(n.observedAt, clock.now(), this.maxAgeMs), drift: n.drift.slice(0, 40), reasons: n.reasons.map(codeOf).slice(0, 20),
    };
  }

  /** What a cursor of this call is bound to. Paging and the request's own id are left out. */
  binding(call: ResolvedCall, scope: AssignedScope, graph: string, limit: number): CursorBinding {
    const { page, requestId: _r, deadlineMs: _d, ...query } = call.input as ResolvedCall['input'] & { page?: { filter?: JsonObject } };
    // Restoring an earlier assignment cannot reopen pages from before it changed.
    const authorityEpoch = this.#knownFor(scope).epoch;
    return { subject: this.options.session.subject, scope, graph, query: { ...query, filter: page?.filter ?? {}, tool: call.operation, authorityEpoch }, limit };
  }

  /**
   * One page of a list that a tool reads. The first call reads all of it. Later
   * pages come from that same reading, so they neither repeat nor miss an item.
   */
  async page(call: ResolvedCall, scope: AssignedScope, load: () => Promise<Listed>): Promise<Answer> {
    const { limit = 50, cursor } = (call.input as { page?: { limit?: number; cursor?: string } }).page ?? {};
    const binding = this.binding(call, scope, 'list', limit);
    const list = cursor === undefined ? await load() : this.#lists.open(cursor, binding);
    const { items, beside = {}, observedAt, warnings, failure = null } = list;
    const next = items.length > limit ? { next: this.#lists.issue(binding, { ...list, items: items.slice(limit) }) } : {};
    return { data: { ...beside, items: items.slice(0, limit) }, observedAt, warnings, failure, ...next };
  }

  #reads(call: ResolvedCall, signal: AbortSignal | undefined): Read {
    const { clock, maxReads = 60 } = this.options;
    const deadline = clock.now() + (call.input.deadlineMs ?? call.spec.budget.deadlineMs);
    let left = maxReads;
    return (reading) => {
      const time = Math.min(deadline - clock.now(), LIMITS.deadlineMs.max);
      if (left-- > 0 && time >= LIMITS.deadlineMs.min) return collect(this.options, reading, time, signal);
      const coverage: Coverage = { state: 'unavailable', reasons: [time < LIMITS.deadlineMs.min ? 'TIMEOUT' : 'BUDGET_SPENT'], calls: 0, observedAt: isoTime(clock) };
      return Promise.resolve({ items: [], coverage });
    };
  }

  /**
   * Answers a tool call. Throws a Refusal for a malformed request, or when the
   * audit record fails. Once the signal aborts, nothing more is read or said.
   */
  async call(tool: string, input: unknown, handlers: Readonly<Record<string, Handler>>, signal?: AbortSignal): Promise<Result> {
    const { catalog, clock } = this.options;
    const started = clock.now();
    const audit = (operation: string, outcome: string, inputDigest: string): string => writeAudit(this.options, {
      operation, phase: outcome === 'ok' || outcome === 'partial' ? 'result' : 'denied', policyRevision: currentScope(this.options)?.policyRevision ?? null, inputDigest, outcome,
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
    const failed = (status: Status, code: ErrorCode, warnings: readonly string[] = []): Result => checkResult(call, {
      ...base, status, evidenceRefs: [], observedAt: isoTime(clock), warnings, auditId: audit(call.operation, code, inputDigest),
      error: { code, retryable: mayPass(code, warnings) },
    });
    const scope = currentScope(this.options);
    this.#remember(scope);
    const handler = Object.hasOwn(handlers, call.spec.tool) ? handlers[call.spec.tool] : undefined;
    if (scope === null || !handler || !scope.allowedOps.includes(operationId(call.spec))) return failed('denied', 'DENIED');
    const cancelled = (): Result => failed('unavailable', 'UNAVAILABLE', ['cancelled']);
    if (signal?.aborted) return cancelled();
    try {
      const { data, observedAt, warnings, next, failure } = await handler(call, scope, this.#reads(call, signal));
      // Nothing read under an authority that has ended may leave.
      this.check(scope);
      if (signal?.aborted) return cancelled();
      const codes = [...new Set(warnings)].sort(byText).slice(0, LIMITS.warnings);
      if (failure) return failed(failure.status, failure.code, codes);
      const status = codes.length ? 'partial' : 'ok';
      const result = {
        ...base, status, data, evidenceRefs: [this.refOf(`evidence ${this.graph(scope).digest}`)],
        // The oldest thing shown, so that the answer never looks newer than it is.
        observedAt: [...observedAt].sort(byText)[0] ?? isoTime(clock), warnings: codes, auditId: this.refOf('not recorded yet'),
        ...(next === undefined ? {} : { next }), ...(status === 'partial' ? { error: { code: 'PARTIAL', retryable: mayPass('PARTIAL', codes) } } : {}),
      } as const;
      // First the check, so that the record never says "ok" about an answer that was refused.
      checkResult(call, result);
      return checkResult(call, { ...result, auditId: audit(call.operation, status, inputDigest) });
    } catch (error) {
      if (error instanceof Refusal && (error.code === 'DENIED' || error.code === 'STALE')) return failed('denied', error.code);
      // A fault is recorded as well, but for the one that means that nothing can be.
      if (!(error instanceof Refusal && error.code === 'AUDIT_UNAVAILABLE')) audit(call.operation, error instanceof Refusal ? error.code : 'FAULT', inputDigest);
      throw error;
    }
  }
}
