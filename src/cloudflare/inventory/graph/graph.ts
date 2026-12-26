// The resource graph of one project in one environment.
//
// It joins what the product declares with what was observed. Ownership comes
// only from the assigned scope: an observed resource that is not assigned is
// dropped without a trace, and so is any edge that touches one.
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Coverage } from './collect.ts';
import type { ResourceKind } from '../../architecture/catalog/index.ts';
import type { AssignedScope } from './ports.ts';

export const EDGE_KINDS = ['owns', 'routesTo', 'binds', 'produces', 'consumes', 'deploys', 'dependsOn'] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

export const NODE_STATES = [
  /** Observed, and every declared fact was seen and agrees. */
  'matched',
  /** Observed, and a declared fact differs. */
  'drifted',
  /** Observed and assigned, but the product does not declare it. */
  'undeclared',
  /** A complete read did not contain it. */
  'absent',
  /** Assigned, but this session may not look. */
  'inaccessible',
  /** The provider did not answer. */
  'unavailable',
  /** Not enough was seen to say. */
  'unknown',
  /** Declared by the product, but the assigned scope names no resource for it. */
  'unassigned',
] as const;
export type NodeState = (typeof NODE_STATES)[number];
export type Freshness = 'current' | 'stale' | 'never';
/** Worked out when a node is shown, so that time passing does not change the graph. */
export const freshnessOf = (observedAt: string | null, now: number, maxAgeMs: number): Freshness =>
  observedAt === null ? 'never' : now - Date.parse(observedAt) > maxAgeMs ? 'stale' : 'current';

export type Fact = string | number | boolean | null;
export type Facts = Readonly<Record<string, Fact>>;

/** A resource named by its kind and provider identity. The account comes with the observation. */
export interface Target { readonly kind: ResourceKind; readonly providerId: string }

export interface ObservedNode extends Target {
  readonly facts: Facts;
  readonly revision?: string;
  /** Account the provider says it belongs to, where it says so. */
  readonly accountId?: string;
  /** For something inside an assigned resource, such as a version: what holds it, and a label. */
  readonly within?: Target;
  readonly label?: string;
  /** Alias of the zone that it is in, if what holds it is not in one. It leaves with the zone. */
  readonly zone?: string;
}

export interface ObservedEdge {
  readonly kind: EdgeKind;
  readonly from: Target;
  readonly to: Target;
  /** Binding name, route pattern digest or similar. */
  readonly label?: string;
}

/** The result of one read. */
export interface Observation {
  readonly kind: ResourceKind;
  /** Account alias. */
  readonly account: string;
  /** Zone alias, for a zone read. */
  readonly zone?: string;
  /** Set when the read was about one resource. It then says nothing about others. */
  readonly subject?: string;
  readonly coverage: Coverage;
  readonly nodes: readonly ObservedNode[];
  readonly edges?: readonly ObservedEdge[];
  /** Resources for which every edge of these kinds is in this observation. */
  readonly edgesComplete?: readonly { readonly from: Target; readonly kinds: readonly EdgeKind[] }[];
  /** The read was about connections. A resource that is not in `nodes` is then not missing. */
  readonly edgesOnly?: true;
  /** A complete listing of the account lacked this zone, and a look at the zone itself gave no answer. What was seen before no longer counts. */
  readonly withdrawn?: true;
}

export interface DeclaredNode { readonly kind: ResourceKind; readonly name: string; readonly facts: Facts }
export interface DeclaredEdge {
  readonly kind: EdgeKind;
  readonly from: { readonly kind: ResourceKind; readonly name: string };
  readonly to: { readonly kind: ResourceKind; readonly name: string };
  readonly label?: string;
}
export interface Declaration {
  /** The product commit it was read from. */
  readonly revision: string;
  readonly nodes: readonly DeclaredNode[];
  readonly edges: readonly DeclaredEdge[];
}

export interface GraphNode {
  readonly key: string;
  readonly kind: ResourceKind;
  readonly alias: string;
  readonly parent: string | null;
  readonly state: NodeState;
  readonly reasons: readonly string[];
  readonly declared: Facts | null;
  readonly observed: Facts | null;
  /** Names of declared facts that differ. */
  readonly drift: readonly string[];
  readonly revision: string | null;
  readonly observedAt: string | null;
}

/** Whose an assigned zone is, by what was read about it. If nobody read it, the assignment speaks. */
export function ownerOf({ state, reasons }: Pick<GraphNode, 'state' | 'reasons'>): 'assigned' | 'not-assigned' | 'unknown' {
  if (reasons.includes('OWNERSHIP_CHANGED')) return 'not-assigned';
  // Without the permission nobody asked, so there is nothing against the assignment. A refusal by the provider is something.
  return state === 'absent' || (state === 'inaccessible' && !reasons.includes('GRANT_MISSING')) || reasons.includes('CONFLICTING_OBSERVATIONS') || reasons.includes('OWNERSHIP_UNCONFIRMED') ? 'unknown' : 'assigned';
}

export const EDGE_STATES = ['matched', 'drifted', 'undeclared', 'absent', 'unknown', 'assigned'] as const;
export type EdgeState = (typeof EDGE_STATES)[number];
export interface GraphEdge {
  readonly kind: EdgeKind;
  readonly from: string;
  readonly to: string;
  readonly label: string | null;
  readonly state: EdgeState;
  readonly source: 'profile' | 'declared' | 'observed' | 'both';
  /** `confirmed` only when both the declaration and a read agree. */
  readonly confidence: 'confirmed' | 'single-source' | 'contradicted';
  readonly observedAt: string | null;
}

export interface Graph {
  readonly project: string;
  readonly environment: AssignedScope['environment'];
  readonly declaredRevision: string | null;
  readonly policyRevision: string;
  readonly credentialGeneration: number;
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly edges: readonly GraphEdge[];
  /** Covers every node and edge, so the same inputs give the same digest in any order. */
  readonly digest: string;
}

/** Kinds whose provider identity is the name the configuration uses. */
const NAMED: ReadonlySet<ResourceKind> = new Set<ResourceKind>(['worker', 'pages-project', 'r2', 'vectorize', 'ai-gateway', 'workflow']);
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
/** Binding names are JavaScript identifiers. One that cannot be shown gets a digest, the same on both sides. */
const EDGE_LABEL = /^[A-Za-z0-9_$][A-Za-z0-9._$-]{0,62}$/;
const labelFor = (label: string | undefined): string | null => (label === undefined ? null : EDGE_LABEL.test(label) ? label : `x-${digestJson(label).slice(0, 12)}`);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const targetKey = (t: Target): string => `${t.kind} ${t.providerId}`;

function group<T>(items: Iterable<T>, by: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const list = out.get(by(item));
    if (list) list.push(item);
    else out.set(by(item), [item]);
  }
  return out;
}

/** Fully scoped, so equal names in two projects, environments or accounts never meet. */
export const nodeKey = (scope: Pick<AssignedScope, 'project' | 'environment'>, accountId: string | null, zoneId: string | null, t: Target): string =>
  digestJson([scope.project, scope.environment, accountId, zoneId, t.kind, t.providerId]);

/** The key of something inside an assigned resource, such as a version of a Worker. */
export const childKey = (scope: Pick<AssignedScope, 'project' | 'environment'>, accountId: string, zoneId: string | null, within: Target, t: Target): string =>
  nodeKey(scope, accountId, zoneId, { kind: t.kind, providerId: `${targetKey(within)} ${t.providerId}` });

/** Two views of one resource as one, or null when they contradict each other. `b` wins where only one can. */
function join(a: ObservedNode, b: ObservedNode): ObservedNode | null {
  const clash = Object.keys(b.facts).some((k) => Object.hasOwn(a.facts, k) && a.facts[k] !== b.facts[k]);
  if (clash || (a.revision !== undefined && b.revision !== undefined && a.revision !== b.revision) || (a.accountId !== undefined && b.accountId !== undefined && a.accountId !== b.accountId)) return null;
  return { ...a, ...b, facts: { ...a.facts, ...b.facts } };
}

/** Refuses a scope in which a name or an identity could mean two things. */
export function checkScope(scope: AssignedScope): void {
  const unique = (what: string, keys: readonly string[]): void => {
    if (new Set(keys).size !== keys.length) throw new Refusal('AMBIGUOUS_SCOPE', `two assigned ${what} cannot be told apart`);
  };
  const accounts = new Set(scope.accounts.map((a) => a.alias));
  const zones = new Map(scope.zones.map((z) => [z.alias, z.account]));
  unique('accounts', scope.accounts.map((a) => a.alias));
  unique('accounts', scope.accounts.map((a) => a.accountId));
  unique('zones', scope.zones.map((z) => z.alias));
  unique('zones', scope.zones.map((z) => z.zoneId));
  unique('resources', scope.resources.map((r) => `${r.kind} ${r.alias}`));
  unique('resources', scope.resources.map((r) => `${r.account} ${targetKey(r)}`));
  unique('declared names', scope.resources.filter((r) => r.declaredAs !== undefined).map((r) => `${r.kind} ${r.declaredAs}`));
  if ([...scope.accounts, ...scope.zones, ...scope.resources].some((x) => !LABEL.test(x.alias))) throw new Refusal('AMBIGUOUS_SCOPE', 'an alias must be a short plain name');
  for (const r of scope.resources) if (r.kind === 'account' || r.kind === 'zone') throw new Refusal('AMBIGUOUS_SCOPE', 'accounts and zones have their own lists');
  const parentsKnown = scope.zones.every((z) => accounts.has(z.account)) &&
    scope.resources.every((r) => accounts.has(r.account) && (r.zone === undefined || zones.get(r.zone) === r.account));
  if (!parentsKnown) throw new Refusal('AMBIGUOUS_SCOPE', 'an assigned zone or resource names a parent that is not assigned');
}

interface Seat { readonly target: Target; readonly alias: string; readonly account: string; readonly zone: string | null; readonly key: string; readonly parent: string | null }

export interface GraphInput {
  readonly scope: AssignedScope;
  readonly declaration: Declaration | null;
  /**
   * Read under this same scope revision. After any change of authority pass
   * none: what an earlier grant allowed to be seen must not outlive it.
   */
  readonly observations: readonly Observation[];
}

export function buildGraph({ scope, declaration, observations }: GraphInput): Graph {
  checkScope(scope);
  const accountId = new Map(scope.accounts.map((a) => [a.alias, a.accountId]));
  const zoneId = new Map(scope.zones.map((z) => [z.alias, z.zoneId]));
  const seats: Seat[] = [];
  /** By account alias and target. A read of one account can never reach a seat in another. */
  const seatOf = new Map<string, Seat>();
  const seat = (target: Target, alias: string, account: string, zone: string | null, parent: string | null): Seat => {
    const key = nodeKey(scope, accountId.get(account)!, zone === null ? null : zoneId.get(zone)!, target);
    const s = { target, alias, account, zone, key, parent };
    seats.push(s);
    seatOf.set(`${account} ${targetKey(target)}`, s);
    return s;
  };
  const accountSeats = new Map(scope.accounts.map((a) => [a.alias, seat({ kind: 'account', providerId: a.accountId }, a.alias, a.alias, null, null)]));
  const zoneSeats = new Map(scope.zones.map((z) => [z.alias, seat({ kind: 'zone', providerId: z.zoneId }, z.alias, z.account, null, accountSeats.get(z.account)!.key)]));
  for (const r of scope.resources) {
    seat({ kind: r.kind, providerId: r.providerId }, r.alias, r.account, r.zone ?? null, (r.zone === undefined ? accountSeats.get(r.account) : zoneSeats.get(r.zone))!.key);
  }

  // Oldest first, so that later answers win. At equal times an answer counts for more than a failure, and arrival counts for nothing.
  const reads = observations
    .filter((o) => accountId.has(o.account) && (o.zone === undefined || scope.zones.some((z) => z.alias === o.zone && z.account === o.account)))
    .map((o) => ({ o, at: Date.parse(o.coverage.observedAt), order: `${o.coverage.state === 'complete' || o.nodes.length ? 1 : 0}${digestJson(o)}`, has: group(o.nodes, targetKey) }))
    .sort((a, b) => a.at - b.at || byText(a.order, b.order));

  const nodes = new Map<string, GraphNode>();

  // What the product declares, attached to a seat only through a stated link.
  const linked = group(scope.resources.filter((r) => r.declaredAs !== undefined || NAMED.has(r.kind)), (r) => `${r.kind} ${r.declaredAs ?? r.providerId}`);
  const declaredFor = new Map<string, DeclaredNode>();
  const declaredKey = new Map<string, string>();
  for (const d of declaration?.nodes ?? []) {
    const named = `${d.kind} ${d.name}`;
    if (declaredKey.has(named)) throw new Refusal('AMBIGUOUS_DECLARATION', `the declaration names one ${d.kind} twice`);
    const matches = linked.get(named) ?? [];
    if (matches.length > 1) throw new Refusal('AMBIGUOUS_SCOPE', `a declared ${d.kind} could be two assigned resources`);
    const r = matches[0];
    const key = r ? seatOf.get(`${r.account} ${targetKey(r)}`)!.key : nodeKey(scope, null, null, { kind: d.kind, providerId: d.name });
    declaredKey.set(named, key);
    declaredFor.set(key, d);
    if (!r) {
      nodes.set(key, {
        key, kind: d.kind, alias: LABEL.test(d.name) ? d.name : d.kind, parent: null, state: 'unassigned', reasons: ['NO_ASSIGNMENT'],
        declared: d.facts, observed: null, drift: [], revision: null, observedAt: null,
      });
    }
  }

  /** Zones that are not in our account any more, or not known to be, and why. Nothing under them may be shown as ours. */
  const lost = new Map<string, readonly [NodeState, string]>();

  const place = (kind: ResourceKind, account: string, zone: string | null, subject: string | null): string => JSON.stringify([kind, account, zone, subject]);
  const readsAt = group(reads, ({ o }) => place(o.kind, o.account, o.zone ?? null, o.subject ?? null));
  for (const s of seats) {
    const listed = readsAt.get(place(s.target.kind, s.account, s.zone, null)) ?? [];
    const single = readsAt.get(place(s.target.kind, s.account, s.zone, s.target.providerId)) ?? [];
    const about = single.length ? [...listed, ...single].sort((a, b) => a.at - b.at || byText(a.order, b.order)) : listed;
    let last = null as { at: string; node: ObservedNode | null; conflict: boolean } | null;
    let failed = null as Coverage | null;
    let withdrawn = false;
    for (const { o, has } of about) {
      const same = (has.get(targetKey(s.target)) ?? []).filter((n) => n.within === undefined);
      const at = o.coverage.observedAt;
      if (same.length) {
        const views: readonly ObservedNode[] = last?.at === at && last.node !== null ? [last.node, ...same] : same;
        const node = views.slice(1).reduce<ObservedNode | null>((a, b) => a && join(a, b), views[0]!);
        last = { at, node: node ?? views[0]!, conflict: node === null || (last?.at === at && last.conflict) };
        failed = null;
        withdrawn = false;
      } else if (o.edgesOnly) continue;
      else if (o.coverage.state === 'complete') {
        // At one instant, being seen outweighs being missing.
        if (!(last?.at === at && last.node)) last = { at, node: null, conflict: false };
        failed = null;
        withdrawn = false;
      } else {
        failed = o.coverage;
        if (o.withdrawn) { withdrawn = true; last = null; }
      }
    }
    const reasons = new Set<string>(failed?.reasons ?? []);
    const declared = declaredFor.get(s.key) ?? null;
    let state: NodeState;
    let drift: string[] = [];
    if (last === null) {
      state = failed?.state === 'inaccessible' ? 'inaccessible' : failed?.state === 'unavailable' ? 'unavailable' : 'unknown';
      if (!failed) reasons.add('NOT_READ');
      if (withdrawn) {
        reasons.add('OWNERSHIP_UNCONFIRMED');
        lost.set(s.key, ['inaccessible', 'PARENT_OWNERSHIP_UNCONFIRMED']);
      }
    } else if (last.conflict) {
      state = 'unknown';
      reasons.add('CONFLICTING_OBSERVATIONS');
    } else if (last.node === null) {
      state = 'absent';
      if (s.target.kind === 'zone' || s.target.kind === 'account') lost.set(s.key, ['absent', 'PARENT_ABSENT']);
    } else if (last.node.accountId !== undefined && last.node.accountId !== accountId.get(s.account)) {
      state = 'inaccessible';
      reasons.add('OWNERSHIP_CHANGED');
      if (s.target.kind === 'zone') lost.set(s.key, ['inaccessible', 'PARENT_OWNERSHIP_CHANGED']);
    } else if (!declared) state = 'undeclared';
    else {
      const seen = last.node.facts;
      drift = Object.keys(declared.facts).filter((k) => Object.hasOwn(seen, k) && seen[k] !== declared.facts[k]).sort();
      const hidden = Object.keys(declared.facts).some((k) => !Object.hasOwn(seen, k));
      if (hidden) reasons.add('FIELD_NOT_VISIBLE');
      state = drift.length ? 'drifted' : hidden ? 'unknown' : 'matched';
    }
    const usable = last?.node && !last.conflict && !reasons.has('OWNERSHIP_CHANGED') ? last.node : null;
    // The declaration of an account or zone is its assignment, so seeing it is a match.
    if (state === 'undeclared' && (s.target.kind === 'account' || s.target.kind === 'zone')) state = 'matched';
    nodes.set(s.key, {
      key: s.key, kind: s.target.kind, alias: s.alias, parent: s.parent, state, reasons: [...reasons].sort(),
      declared: declared?.facts ?? null, observed: usable?.facts ?? null, drift, revision: usable?.revision ?? null, observedAt: last?.at ?? null,
    });
  }
  // An account is not gone if something in it was seen at the same time or later. Then the two readings contradict each other.
  for (const a of [...nodes.values()]) {
    if (a.kind !== 'account' || a.state !== 'absent') continue;
    const ours = (o: Observation): boolean => o.account === a.alias && o.coverage.observedAt >= a.observedAt!
      && (o.zone === undefined || !lost.has(zoneSeats.get(o.zone)!.key)) && o.nodes.some((n) => n.accountId === undefined || n.accountId === accountId.get(a.alias));
    // Not only what hangs directly on it: a record in a zone or a version of a Worker shows as much.
    if (!reads.some(({ o }) => ours(o))) continue;
    nodes.set(a.key, { ...a, state: 'unknown', reasons: ['CONFLICTING_OBSERVATIONS'] });
    lost.delete(a.key);
  }
  // An account or a zone that is gone takes its contents with it.
  for (const n of [...nodes.values()]) {
    const why = n.parent === null ? undefined : lost.get(n.parent);
    if (!why) continue;
    nodes.set(n.key, { ...n, state: why[0], reasons: [why[1]], observed: null, drift: [], revision: null });
    lost.set(n.key, why);
  }
  /** When a complete read last showed that a resource is not there. What was read of it before no longer counts. */
  const goneAt = (key: string): string | null => { const n = nodes.get(key); return n?.state === 'absent' ? n.observedAt : null; };

  /** The node for a target seen in a read of `account`. */
  const inner = new Map<string, string>();
  const resolve = (account: string, t: Target): string | undefined => {
    const key = seatOf.get(`${account} ${targetKey(t)}`)?.key ?? inner.get(`${account} ${targetKey(t)}`);
    return key === undefined || lost.has(key) ? undefined : key;
  };

  // Versions, deployments and the like are ours because what holds them is.
  const lostZones = new Set([...nodes.values()].filter((n) => n.kind === 'zone' && lost.has(n.key)).map((n) => n.alias));
  const latest = new Map<string, { at: number; read: Observation; node: ObservedNode; conflict: boolean }>();
  for (const { o, at } of reads) {
    for (const n of o.nodes) {
      if (!n.within || (n.zone !== undefined && lostZones.has(n.zone))) continue;
      const holder = seatOf.get(`${o.account} ${targetKey(n.within)}`);
      if (!holder || lost.has(holder.key) || (goneAt(holder.key) ?? '') >= o.coverage.observedAt) continue;
      const id = `${o.account} ${targetKey(n.within)} ${targetKey(n)}`;
      const before = latest.get(id);
      const joined = before ? join(before.node, n) : n;
      // A later view wins, and keeps what it does not mention. Two at one time must agree.
      latest.set(id, { at, read: o, node: joined ?? n, conflict: before?.at === at && (joined === null || before.conflict) });
    }
  }
  // A later complete read of the same holder that lacks one means it is gone.
  for (const [id, { at, read, node }] of latest) {
    const gone = (readsAt.get(place(node.kind, read.account, read.zone ?? null, read.subject ?? null)) ?? [])
      .some(({ o, at: later, has }) => later > at && !o.edgesOnly && o.coverage.state === 'complete' && !has.has(targetKey(node)));
    if (gone) latest.delete(id);
  }
  for (const { read, node: n, conflict } of [...latest.values()]) {
    const holder = seatOf.get(`${read.account} ${targetKey(n.within!)}`)!;
    const key = childKey(scope, accountId.get(read.account)!, holder.zone === null ? null : zoneId.get(holder.zone)!, n.within!, n);
    inner.set(`${read.account} ${targetKey(n)}`, key);
    const label = n.label !== undefined && LABEL.test(n.label) ? n.label : digestJson(n.providerId).slice(0, 8);
    nodes.set(key, {
      key, kind: n.kind, alias: `${holder.alias}.${label}`.slice(0, 63), parent: holder.key, state: conflict ? 'unknown' : 'undeclared',
      reasons: conflict ? ['CONFLICTING_OBSERVATIONS'] : [], declared: null, observed: conflict ? null : n.facts, drift: [], revision: conflict ? null : n.revision ?? null,
      observedAt: read.coverage.observedAt,
    });
  }

  const edges: GraphEdge[] = [];
  for (const n of nodes.values()) {
    if (n.parent !== null && !lost.has(n.key) && !lost.has(n.parent)) {
      edges.push({ kind: 'owns', from: n.parent, to: n.key, label: null, state: 'assigned', source: 'profile', confidence: 'single-source', observedAt: null });
    }
  }

  // Observed edges. For one source and kind, a complete read replaces everything older.
  interface Seen { kind: EdgeKind; from: string; to: string | null; label: string | null; at: string }
  const seenEdges = new Map<string, Seen>();
  /** One Worker has one binding of a name, whatever it is bound to. */
  const slot = (kind: EdgeKind): EdgeKind => (kind === 'produces' ? 'binds' : kind);
  const completeAt = new Map<string, string>();
  for (const { o } of reads) {
    const at = o.coverage.observedAt;
    for (const { from, kinds } of o.edgesComplete ?? []) {
      const key = resolve(o.account, from);
      if (key === undefined) continue;
      for (const kind of kinds) {
        for (const [id, e] of seenEdges) if (e.from === key && e.kind === kind && e.at < at) seenEdges.delete(id);
        completeAt.set(`${kind} ${key}`, at);
      }
    }
    for (const e of o.edges ?? []) {
      const from = resolve(o.account, e.from);
      if (from === undefined) continue;
      const to = resolve(o.account, e.to) ?? null;
      const label = labelFor(e.label);
      if (label !== null) for (const [id, s] of seenEdges) if (s.from === from && s.label === label && slot(s.kind) === slot(e.kind) && s.at < at) seenEdges.delete(id);
      seenEdges.set(`${e.kind} ${from} ${label ?? ''} ${label === null || to === null ? to ?? 'hidden' : to}`, { kind: e.kind, from, to, label, at });
    }
  }
  for (const [id, e] of seenEdges) if ((goneAt(e.from) ?? '') >= e.at) seenEdges.delete(id);
  const used = new Set<Seen>();
  const bySource = group(seenEdges.values(), (e) => `${e.kind} ${e.from}`);
  for (const d of declaration?.edges ?? []) {
    const from = declaredKey.get(`${d.from.kind} ${d.from.name}`);
    const to = declaredKey.get(`${d.to.kind} ${d.to.name}`);
    if (from === undefined || to === undefined) throw new Refusal('AMBIGUOUS_DECLARATION', 'a declared edge names a resource that is not declared');
    if (lost.has(from) || lost.has(to)) continue;
    const label = labelFor(d.label);
    const rivals = (bySource.get(`${d.kind} ${from}`) ?? []).filter((e) => (label === null ? e.to === to : e.label === label));
    const same = rivals.find((e) => e.to === to);
    if (same) used.add(same);
    const complete = goneAt(from) ?? completeAt.get(`${d.kind} ${from}`) ?? null;
    // What it leads to was seen to be gone later on. The binding is there, and leads nowhere.
    const dangling = same !== undefined && (goneAt(to) ?? '') >= same.at;
    const state: EdgeState = dangling ? 'drifted' : same ? 'matched' : rivals.length ? 'drifted' : complete === null ? 'unknown' : 'absent';
    edges.push({
      kind: d.kind, from, to, label, state, source: same ? 'both' : 'declared',
      confidence: dangling ? 'contradicted' : same ? 'confirmed' : state === 'unknown' ? 'single-source' : 'contradicted', observedAt: same?.at ?? rivals[0]?.at ?? complete,
    });
  }
  for (const e of seenEdges.values()) {
    // An edge to something outside the scope is not reported. A declared edge it contradicts already shows as drifted.
    if (!used.has(e) && e.to !== null) edges.push({ kind: e.kind, from: e.from, to: e.to, label: e.label, state: 'undeclared', source: 'observed', confidence: (goneAt(e.to) ?? '') >= e.at ? 'contradicted' : 'single-source', observedAt: e.at });
  }

  const edgeId = (e: GraphEdge): string => `${e.kind} ${e.from} ${e.to} ${e.label ?? ''} ${e.state}`;
  const sorted = new Map([...nodes].sort(([a], [b]) => byText(a, b)));
  edges.sort((a, b) => byText(edgeId(a), edgeId(b)));
  return Object.freeze({
    project: scope.project, environment: scope.environment, declaredRevision: declaration?.revision ?? null,
    policyRevision: scope.policyRevision, credentialGeneration: scope.credentialGeneration,
    nodes: sorted, edges: Object.freeze(edges), digest: digestJson([...sorted.values(), ...edges]),
  });
}

export const TRAVERSAL = { maxDepth: 6, maxNodes: 200 } as const;
export interface Walk {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  /** DEPTH and NODES: more lies beyond. CYCLE: the edges lead back to an earlier node, which is not entered twice. */
  readonly limits: readonly ('CYCLE' | 'DEPTH' | 'NODES')[];
}

/** Follows edges out of a node (what it needs) or into it (what needs it). */
export function traverse(graph: Graph, start: string, options: { readonly direction: 'out' | 'in'; readonly kinds: readonly EdgeKind[]; readonly depth: number }): Walk {
  const { direction, kinds, depth } = options;
  if (!(Number.isInteger(depth) && depth >= 1 && depth <= TRAVERSAL.maxDepth)) throw new Refusal('INVALID', `a depth must be 1 to ${TRAVERSAL.maxDepth}`);
  const first = graph.nodes.get(start);
  if (!first) throw new Refusal('DENIED', 'the resource is not available');
  const wanted = new Set(kinds);
  const near = (e: GraphEdge): string => (direction === 'out' ? e.from : e.to);
  // An edge known to be missing leads nowhere.
  const next = group(graph.edges.filter((e) => wanted.has(e.kind) && e.state !== 'absent'), near);
  const far = (e: GraphEdge): string => (direction === 'out' ? e.to : e.from);
  const limits = new Set<Walk['limits'][number]>();
  const reached = new Map([[start, first]]);
  const walked: GraphEdge[] = [];
  let front = [start];
  for (let d = 0; front.length; d++) {
    const following: string[] = [];
    for (const key of front) {
      for (const e of next.get(key) ?? []) {
        if (d === depth) { limits.add('DEPTH'); continue; }
        const to = far(e);
        if (!reached.has(to)) {
          if (reached.size === TRAVERSAL.maxNodes) { limits.add('NODES'); continue; }
          reached.set(to, graph.nodes.get(to)!);
          following.push(to);
        }
        walked.push(e);
      }
    }
    front = following;
  }
  // Remove nodes nothing leads to until none are left. What remains is on a cycle or behind one.
  const waiting = new Map([...reached.keys()].map((k) => [k, 0]));
  for (const e of walked) waiting.set(far(e), waiting.get(far(e))! + 1);
  const free = [...waiting].filter(([, n]) => n === 0).map(([k]) => k);
  const out = group(walked, near);
  let removed = 0;
  for (let k = free.pop(); k !== undefined; k = free.pop()) {
    removed += 1;
    for (const e of out.get(k) ?? []) { const n = waiting.get(far(e))! - 1; waiting.set(far(e), n); if (n === 0) free.push(far(e)); }
  }
  if (removed < reached.size) limits.add('CYCLE');
  return { nodes: [...reached.values()], edges: walked, limits: [...limits].sort() };
}
