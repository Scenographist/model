/** What changed between two revisions, what stopped existing, and what a change makes unusable. */
import { compare, deepFreeze, digestOf, Refusal } from "../../product/index.ts";
import { GRAPH_CONTRACT, type Edge, type Entity, type ExperienceGraph, type GrantStatus } from "./types.ts";

/** Refuses a graph of another contract version, and one whose content no longer matches its digest. */
export function readGraph(raw: unknown): ExperienceGraph {
  const graph = raw as ExperienceGraph | null;
  if (typeof graph !== "object" || graph === null) throw new Refusal("invalid-graph", "not a graph");
  if (graph.contract !== GRAPH_CONTRACT) throw new Refusal("unknown-graph-version", `cannot read ${JSON.stringify(graph.contract)}; build it again from the product records`);
  const { digest, ...body } = graph;
  if (digestOf(body) !== digest) throw new Refusal("digest-mismatch", "the graph was changed after it was built");
  return graph;
}

export type StaleGraphReason = "scene-revision" | "scene-content" | "input-records-or-rights" | "product-commit" | "registrations";
export interface CurrentState { readonly revision: number; readonly sceneDigest: string; readonly inputDigest: string; readonly productCommit: string; readonly registrationDigest: string }
/** Empty when the graph still describes the current records. A graph is never patched: build it again. */
export function staleReasons(raw: ExperienceGraph, now: CurrentState): StaleGraphReason[] {
  const graph = readGraph(raw), reasons: StaleGraphReason[] = [];
  if (graph.revision !== now.revision) reasons.push("scene-revision");
  if (graph.sceneDigest !== now.sceneDigest) reasons.push("scene-content");
  if (graph.inputDigest !== now.inputDigest) reasons.push("input-records-or-rights");
  if (graph.productCommit !== now.productCommit) reasons.push("product-commit");
  if (graph.registrationDigest !== now.registrationDigest) reasons.push("registrations");
  return reasons;
}

export interface EntityChange { readonly ref: string; readonly fields: readonly string[]; readonly renamed: { readonly from: string | null; readonly to: string | null } | null; readonly rights: { readonly from: GrantStatus; readonly to: GrantStatus } | null }
/** Marks an identity the document no longer has. It is never reused to mean something else. */
export interface Tombstone { readonly ref: string; readonly kind: string; readonly lastRevision: number; readonly lastDigest: string; readonly removedBy: number; /** Facts in the later revision that still point here. */ readonly danglingFrom: readonly string[] }
export interface GraphDelta {
  readonly from: { readonly revision: number; readonly digest: string };
  readonly to: { readonly revision: number; readonly digest: string };
  readonly added: readonly string[];
  readonly tombstones: readonly Tombstone[];
  /** Records outside the document that the later build was not given. Absence of a record is not a deletion. */
  readonly notSupplied: readonly string[];
  readonly changed: readonly EntityChange[];
  readonly edges: { readonly added: readonly string[]; readonly removed: readonly string[]; readonly changed: readonly string[] };
  /** Derived facts of the earlier revision whose inputs changed or went away. */
  readonly invalidated: readonly { readonly ref: string; readonly because: readonly string[] }[];
}

const edgeKey = (e: Edge) => `${e.from} ${e.kind} ${e.to}`;
/** Ids of zones, objects, cues and the like live in the scene document; takes, reviews and exports are their own records. */
const inDocument = (e: Entity) => (e.source.record === "scene" || e.source.record === "take");
const equal = (a: unknown, b: unknown) => digestOf(a ?? null) === digestOf(b ?? null);

export function compareGraphs(rawBefore: ExperienceGraph, rawAfter: ExperienceGraph): GraphDelta {
  const before = readGraph(rawBefore), after = readGraph(rawAfter);
  if (before.projectId !== after.projectId || before.sceneId !== after.sceneId) throw new Refusal("scope-mismatch", "the graphs belong to different scenes; equal ids in them mean nothing");
  if (before.revision > after.revision) throw new Refusal("wrong-order", `revision ${after.revision} is older than ${before.revision}`);
  if (before.revision === after.revision && before.sceneDigest !== after.sceneDigest) throw new Refusal("conflicting-revision", `two different documents claim revision ${before.revision}`);
  const old = new Map(before.entities.map((e) => [e.ref, e])), now = new Map(after.entities.map((e) => [e.ref, e]));

  const changed: EntityChange[] = [];
  for (const [ref, b] of old) {
    const a = now.get(ref);
    if (!a) continue;
    // Moving inside the document is not a change of the thing itself.
    const fields = [...new Set([...Object.keys(b.properties), ...Object.keys(a.properties)])].filter((k) => !equal(b.properties[k], a.properties[k])).map((k) => `properties.${k}`);
    if (b.label !== a.label) fields.push("label");
    if (b.status !== a.status) fields.push("status");
    if (!equal(b.issues, a.issues)) fields.push("issues");
    if (!equal(b.grant, a.grant)) fields.push("grant");
    if (!fields.length) continue;
    changed.push({
      ref, fields: fields.sort(compare), renamed: b.label === a.label || a.status === "withheld" || b.status === "withheld" ? null : { from: b.label, to: a.label },
      rights: b.grant.status === a.grant.status ? null : { from: b.grant.status, to: a.grant.status },
    });
  }
  const gone = [...old.values()].filter((e) => !now.has(e.ref));
  const oldEdges = new Map(before.edges.map((e) => [edgeKey(e), e])), newEdges = new Map(after.edges.map((e) => [edgeKey(e), e]));

  const broken = new Map<string, string>([...gone.map((e) => [e.ref, inDocument(e) ? "removed" : "not supplied"] as const), ...changed.filter((c) => c.fields.some((f) => f !== "label")).map((c) => [c.ref, `changed ${c.fields.join(", ")}`] as const)]);
  const invalidated = new Map<string, string[]>();
  // Derived facts can feed derived facts, so repeat until nothing new falls.
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of before.entities) {
      if (!e.derivation || invalidated.has(e.ref)) continue;
      const because = e.derivation.inputs.filter((i) => broken.has(i) || invalidated.has(i)).map((i) => `${i} ${broken.get(i) ?? "is invalid"}`);
      if (because.length) { invalidated.set(e.ref, because); grew = true; }
    }
  }
  return deepFreeze({
    from: { revision: before.revision, digest: before.digest }, to: { revision: after.revision, digest: after.digest },
    added: [...now.keys()].filter((r) => !old.has(r)).sort(compare),
    tombstones: gone.filter(inDocument).map((e) => ({ ref: e.ref, kind: e.kind, lastRevision: before.revision, lastDigest: e.digest, removedBy: after.revision, danglingFrom: after.edges.filter((x) => x.to === e.ref).map((x) => x.from).sort(compare) })),
    notSupplied: gone.filter((e) => !inDocument(e)).map((e) => e.ref),
    changed,
    edges: {
      added: [...newEdges.keys()].filter((k) => !oldEdges.has(k)).sort(compare), removed: [...oldEdges.keys()].filter((k) => !newEdges.has(k)).sort(compare),
      changed: [...newEdges].filter(([k, e]) => { const o = oldEdges.get(k); return o !== undefined && !equal([o.status, o.issues, o.order], [e.status, e.issues, e.order]); }).map(([k]) => k).sort(compare),
    },
    invalidated: [...invalidated].map(([ref, because]) => ({ ref, because })).sort((a, b) => compare(a.ref, b.ref)),
  });
}

/** Revisions at which one identity was seen with the same content. `to` is null while the last supplied revision still has it. */
export interface Interval { readonly digest: string; readonly from: number; readonly to: number | null }
/**
 * Validity of every document identity over the supplied revisions. `to` is the
 * first supplied revision without that content: the change happened somewhere
 * after the previous one, and revisions that were not supplied stay unknown.
 */
export function timeline(graphs: readonly ExperienceGraph[]): ReadonlyMap<string, readonly Interval[]> {
  const out = new Map<string, { digest: string; from: number; to: number | null }[]>();
  graphs.forEach((g, i) => {
    if (i) compareGraphs(graphs[i - 1]!, g);
    const seen = new Set<string>();
    for (const e of readGraph(g).entities.filter(inDocument)) {
      seen.add(e.ref);
      const list = out.get(e.ref) ?? [], last = list.at(-1);
      if (last?.to === null && last.digest === e.digest) continue;
      if (last?.to === null) last.to = g.revision;
      list.push({ digest: e.digest, from: g.revision, to: null });
      out.set(e.ref, list);
    }
    for (const [ref, list] of out) { const last = list.at(-1)!; if (!seen.has(ref) && last.to === null) last.to = g.revision; }
  });
  return deepFreeze(new Map([...out].sort((a, b) => compare(a[0], b[0]))));
}
