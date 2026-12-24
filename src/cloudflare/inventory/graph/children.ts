// Things inside one assigned resource, such as the versions of a Worker. They
// have no assignment of their own: they belong to whatever holds them.
import type { JsonObject } from '../../../core/json-schema.ts';
import type { ResourceKind } from '../../architecture/catalog/index.ts';
import type { Collected, Coverage } from './collect.ts';
import { childKey, type Graph, type Observation, type ObservedEdge, type ObservedNode, type Target } from './graph.ts';
import type { AssignedResource, AssignedScope } from './ports.ts';
import { codeOf, failureOf, type GraphSession, type Listed, type Read, unavailable } from './session.ts';

/** One assigned resource that a tool looks at, and the means to look. */
export interface Subject { readonly scope: AssignedScope; readonly read: Read; readonly on: AssignedResource; /** Its key in the graph. */ readonly key: string }
/** The assigned resource behind a target, or the one refusal. */
export function subjectOf(session: GraphSession, scope: AssignedScope, read: Read, ref: string, kinds: readonly ResourceKind[]): Subject {
  const node = session.node(session.graph(scope), ref);
  if (!kinds.includes(node.kind)) throw unavailable();
  return { scope, read, on: session.assigned(scope, node), key: node.key };
}
export const targetOf = ({ on }: Pick<Subject, 'on'>): Target => ({ kind: on.kind, providerId: on.providerId });
/** The name the product configuration uses for a resource. */
export const linkOf = (r: AssignedResource): string => r.declaredAs ?? r.providerId;

export interface Child {
  readonly id: string;
  /** Fields to show next to the shared ones. */
  readonly extra: JsonObject;
  readonly node: ObservedNode;
  readonly edges?: readonly ObservedEdge[];
  readonly nodes?: readonly ObservedNode[];
}
export interface Children<T extends Child> { readonly kind: ResourceKind; readonly items: readonly T[]; readonly coverage: Coverage; readonly observation: Observation }
export const childrenOf = <T extends Child>({ on }: Pick<Subject, 'on'>, kind: ResourceKind, { items, coverage }: Collected<T>): Children<T> => ({
  kind, items, coverage,
  observation: { kind, account: on.account, subject: on.providerId, coverage, nodes: items.flatMap((i) => [i.node, ...(i.nodes ?? [])]), edges: items.flatMap((i) => i.edges ?? []) },
});

export const codesOf = (...all: readonly Coverage[]): string[] => all.filter((c) => c.state !== 'complete' || c.reasons.length).flatMap((c) => c.reasons.map(codeOf));
export const timesOf = (...all: readonly Coverage[]): string[] => all.map((c) => c.observedAt);

export function childKeyOf({ scope, on }: Pick<Subject, 'scope' | 'on'>, kind: ResourceKind, id: string): string {
  const account = scope.accounts.find((a) => a.alias === on.account)!.accountId;
  const zone = on.zone === undefined ? null : scope.zones.find((z) => z.alias === on.zone)!.zoneId;
  return childKey(scope, account, zone, on, { kind, providerId: id });
}
const show = (session: GraphSession, graph: Graph, related: ReturnType<GraphSession['relations']>, key: string, extra: JsonObject): JsonObject => {
  const { state: _s, freshness: _f, drift: _d, reasons: _r, ...resource } = session.present(graph.nodes.get(key)!, related);
  return { ...resource, ...extra };
};
/** Learns one or more reads, and shows them as items. `more` adds what depends on the whole list. */
export function listChildren(session: GraphSession, s: Subject, parts: readonly Children<Child>[], more: (c: Child) => JsonObject = () => ({}), note: readonly string[] = []): Listed {
  const all = parts.map((p) => p.coverage);
  const failed = all.map(failureOf);
  // With several sources, one that answered is worth showing.
  if (failed.every((f) => f)) return { items: [], observedAt: timesOf(...all), warnings: codesOf(...all), failure: failed[0]! };
  session.learn(s.scope, parts.map((p) => p.observation));
  const graph = session.graph(s.scope);
  const holder = graph.nodes.get(s.key)!;
  // Another read has just shown that the holder is gone, so nothing in it is there either.
  if (holder.state === 'absent' && timesOf(...all).every((t) => t <= holder.observedAt!)) return { items: [], observedAt: timesOf(...all), warnings: ['not-found'], failure: { status: 'failed', code: 'PROVIDER' } };
  const related = session.relations(graph);
  const found = parts.flatMap((p) => p.items.map((c) => ({ c, key: childKeyOf(s, p.kind, c.id) })));
  // A read at the same time may have seen the list without one of them.
  const items = found.filter(({ key }) => graph.nodes.has(key)).map(({ c, key }) => show(session, graph, related, key, { ...c.extra, ...more(c) }));
  return { items, observedAt: timesOf(...all), warnings: [...codesOf(...all), ...note, ...(items.length < found.length ? ['changed-during-read'] : [])] };
}
