/** What one reader may see of one revision, and which thing they mean by a name. */
import { compare } from "../../product/index.ts";
import type { Edge, Entity, ExperienceGraph } from "../graph/index.ts";
import type { ReadAuthority, Referent } from "./types.ts";

/** A fact of these kinds says something about its target, so it is hidden with it. */
const SPEAKS_OF = new Set(["represents", "is", "constrains", "evaluates", "about", "targets", "approves", "requests-changes", "rehearses", "marks-approved"]);

export interface View {
  readonly graph: ExperienceGraph;
  /** Visible entities only. */
  readonly entities: ReadonlyMap<string, Entity>;
  readonly edges: readonly Edge[];
  readonly partial: boolean;
  /** For things a plan names and the scene does not. */
  mayName(kind: string, key: string): boolean;
  one(kind: string, key: string): Entity | undefined;
  from(ref: string, ...kinds: string[]): Edge[];
  to(ref: string, ...kinds: string[]): Edge[];
}

export function openView(graph: ExperienceGraph, principal: string, authority: ReadAuthority): View {
  const allowed = (kind: string, key: string) => authority.mayRead({ principal, projectId: graph.projectId, sceneId: graph.sceneId, take: graph.takeId, kind, key }) === true;
  const hidden = new Set<string>();
  for (const e of graph.entities) if (e.status === "withheld" || ["denied", "revoked", "expired"].includes(e.grant.status) || !allowed(e.kind, e.nativeKey)) hidden.add(e.ref);
  for (let size = -1; size !== hidden.size; ) {
    size = hidden.size;
    for (const e of graph.edges) if (hidden.has(e.to) && SPEAKS_OF.has(e.kind) && !e.from.includes("#scene:")) hidden.add(e.from);
    for (const e of graph.entities) if (e.derivation?.inputs.some((i) => hidden.has(i))) hidden.add(e.ref);
  }
  const entities = new Map(graph.entities.filter((e) => !hidden.has(e.ref)).map((e) => [e.ref, e]));
  const edges = graph.edges.filter((e) => entities.has(e.from) && entities.has(e.to) && e.status !== "withheld" && !e.derivation?.inputs.some((i) => hidden.has(i)));
  const scope = `${encodeURIComponent(graph.projectId)}/${encodeURIComponent(graph.sceneId)}`;
  return {
    graph, entities, edges, partial: hidden.size > 0,
    mayName: (kind, key) => { const e = graph.entities.find((x) => x.kind === kind && x.nativeKey === key); return e ? !hidden.has(e.ref) : allowed(kind, key); },
    one: (kind, key) => entities.get(`${scope}#${kind}:${encodeURIComponent(key)}`),
    from: (ref, ...kinds) => edges.filter((e) => e.from === ref && kinds.includes(e.kind)),
    to: (ref, ...kinds) => edges.filter((e) => e.to === ref && kinds.includes(e.kind)),
  };
}

const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
export type Found = { readonly entity: Entity } | { readonly choices: readonly string[] };
/** An id first, then an exact name. Similar names are not offered: closeness is not identity. */
export function find(view: View, referent: Referent, kinds: readonly string[]): Found {
  const of = (test: (e: Entity) => boolean) => [...view.entities.values()].filter((e) => kinds.includes(e.kind) && test(e)).sort((a, b) => compare(a.nativeKey, b.nativeKey));
  const wanted = "id" in referent ? referent.id : referent.name;
  const byId = of((e) => e.nativeKey === wanted), named = "id" in referent ? [] : of((e) => e.label !== null && plain(e.label) === plain(wanted));
  const all = [...new Set([...byId, ...named])];
  // An id that is also somebody else's name is two readings, unless the asker said it is an id.
  return all.length === 1 ? { entity: all[0]! } : { choices: all.map((e) => e.nativeKey) };
}
