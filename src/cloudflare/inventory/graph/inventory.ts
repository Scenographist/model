// inventory.list, inventory.search and inventory.get for one trusted session.
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Page, ResolvedCall, ResourceKind, Result } from '../../architecture/catalog/index.ts';
import { currentScope } from './collect.ts';
import type { Graph, GraphNode } from './graph.ts';
import { Cursors } from './handles.ts';
import type { AssignedScope } from './ports.ts';
import type { Reader } from './readers.ts';
import { type Answer, GraphSession, type Handler, type InventoryItem, type SessionOptions, unavailable } from './session.ts';

export interface InventoryOptions extends SessionOptions {
  readonly readers: Readonly<Partial<Record<ResourceKind, Reader>>>;
}

export interface Inventory {
  /** Answers a tool call. Throws a Refusal for a malformed request, or when the audit record fails. */
  call(tool: string, input: unknown, signal?: AbortSignal): Promise<Result>;
  /** The target that stands for this session's project and environment. */
  projectRef(): string;
  /** The graph as this session may see it now, for analysis inside the broker. */
  graph(): Graph;
  /** Shared with the inspecting tools, so that what one learns the others show. */
  readonly session: GraphSession;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const position = (n: GraphNode): string => `${n.alias} ${n.key}`;
const stale = (items: readonly InventoryItem[]): string[] => (items.some((i) => i.freshness === 'stale') ? ['stale'] : []);

export function createInventory(options: InventoryOptions): Inventory {
  const { readers } = options;
  const session = new GraphSession(options);
  const cursors = new Cursors<string>(options.clock, options.random);

  function pageOf(call: ResolvedCall, scope: AssignedScope, graph: Graph, pick: (n: GraphNode) => boolean): Answer {
    const { limit = 50, cursor, filter = {} } = (call.input as { page?: Page }).page ?? {};
    const all = [...graph.nodes.values()]
      .filter((n) => n.kind === call.spec.variant && pick(n) && (filter['state'] === undefined || n.state === filter['state']) && (filter['nameAlias'] === undefined || n.alias === filter['nameAlias']))
      .sort((a, b) => byText(position(a), position(b)));
    const related = session.relations(graph);
    // Bound to this list and not to the whole graph, so that a read of another kind does not end it.
    const binding = session.binding(call, scope, cursor === undefined && all.length <= limit ? '' : digestJson(all.map((n) => [n, [...(related.get(n.key) ?? [])].sort()])), limit);
    const after = cursor === undefined ? null : cursors.open(cursor, binding);
    const rest = all.filter((n) => after === null || byText(position(n), after) > 0);
    const shown = rest.slice(0, limit);
    const items = shown.map((n) => session.present(n, related));
    return {
      data: { items: items as unknown as readonly JsonObject[] }, observedAt: items.map((i) => i.observedAt), warnings: stale(items),
      ...(rest.length > shown.length ? { next: cursors.issue(binding, position(shown.at(-1)!)) } : {}),
    };
  }

  const project: (call: ResolvedCall) => ResourceKind = (call) => {
    if (call.input.target !== session.projectRef()) throw unavailable();
    return call.spec.variant as ResourceKind;
  };

  const handlers: Readonly<Record<string, Handler>> = {
    'inventory.get': async (call, scope) => {
      const graph = session.graph(scope);
      const node = session.node(graph, call.input.target);
      const near = graph.edges.filter((e) => e.from === node.key || e.to === node.key)
        // Containment last, so that it cannot crowd out the rest.
        .sort((a, b) => Number(a.kind === 'owns') - Number(b.kind === 'owns'));
      const resource = session.present(node, session.relations(graph));
      const edges = near.slice(0, 100).map((e) => ({
        kind: e.kind, direction: e.from === node.key ? 'out' : 'in', ref: session.refOf(e.from === node.key ? e.to : e.from), ...(e.label === null ? {} : { label: e.label }),
        state: e.state, source: e.source, confidence: e.confidence, ...(e.observedAt === null ? {} : { observedAt: e.observedAt }),
      }));
      return { data: { resource: resource as unknown as JsonObject, edges, moreEdges: near.length > edges.length }, observedAt: [resource.observedAt], warnings: stale([resource]) };
    },
    'inventory.search': async (call, scope) => {
      const kind = project(call);
      const { aliasPrefix } = call.input as unknown as { aliasPrefix: string };
      const out = pageOf(call, scope, session.graph(scope), (n) => n.alias.startsWith(aliasPrefix));
      return { ...out, warnings: [...out.warnings, ...session.gaps(scope, kind)] };
    },
    'inventory.list': async (call, scope, read) => {
      const kind = project(call);
      const { parentRef, page } = call.input as unknown as { parentRef?: string; page?: Page };
      // Before any read: a request that will be refused must not cause one.
      const parent = parentRef === undefined ? null : session.node(session.graph(scope), parentRef).key;
      const reader = readers[kind];
      if (reader && page?.cursor === undefined && !session.isCurrent(scope, kind)) session.learn(scope, await reader({ scope, read, answeredAt: (...about) => session.answeredAt(scope, ...about) }), kind);
      const out = pageOf(call, scope, session.graph(scope), (n) => parent === null || n.parent === parent);
      return { ...out, warnings: [...out.warnings, ...session.gaps(scope, kind)] };
    },
  };

  return {
    session,
    projectRef: () => session.projectRef(),
    graph() {
      const scope = currentScope(options);
      if (scope === null) throw new Refusal('DENIED', 'the session has no scope');
      return session.graph(scope);
    },
    call: (tool, input, signal) => session.call(tool, input, handlers, signal),
  };
}
