/**
 * The bounded context of one question about one scene (#242), for the scene
 * planner (#246) and the engineering agents (#245). It reads and never writes.
 *
 *   typed scene queries ─► computed facts ─┐
 *   native scene (#224) ─► the same, in bulk┤
 *   cleared research, asset rights ────────┼─► budget ─► rights once more ─► bundle
 *   repository, for engineers only ────────┘
 *
 * A measurement comes from a scene query and its witnesses, or it is missing. No
 * text, search hit or model may stand in for it. Whatever could not be had is
 * named in `missing`, so silence never reads as "there is nothing".
 */
import { digestOf, sha256 } from "../../research/canonical.ts";
import { requireThat } from "../../research/ports.ts";
import type { Candidate, Outcome, Projection, ProjectionItem } from "../../research/projection.ts";
import { stem, tokens } from "../../retrieval/code-index.ts";
import type { Answer, locales, Result, SceneQuery } from "../query/index.ts";
import type { SceneQuestion } from "../query/native.ts";
import { aboutNative, contradictsNative, type NativePort } from "./native.ts";

export const CONTEXT_SCHEMA = "sceno.model.scene-context/v1";
export const PURPOSES = ["answer", "plan", "engineer"] as const;
export type ContextPurpose = (typeof PURPOSES)[number];
export const CONTEXT_LIMITS = Object.freeze({ queries: 32, about: 3, spatial: 256, items: 64, characters: 48_000, missing: 128, question: 1_000, choices: 10, places: 10, field: 512 });

export interface ContextAsk {
  readonly principal: string; readonly projectId: string; readonly sceneId: string;
  readonly revision: { readonly of: string; readonly number: number | null };
  readonly purpose: ContextPurpose;
  readonly text: string; readonly locale: (typeof locales)[number];
  /** What the caller needs computed. The sentence is read by the grammar as well. */
  readonly queries?: readonly SceneQuery[];
  /** Questions for the native scene, by id. They count like `queries`. */
  readonly spatial?: readonly SceneQuestion[];
  /** Ids of up to three objects of which everything the scene knows should come along. It is background: what stays open there does not decide the answer. */
  readonly about?: readonly string[];
  readonly budget?: { readonly items: number; readonly characters: number };
}
export interface AssetRight { readonly status: "granted" | "denied" | "unknown"; /** Of the record that says so. */ readonly source: string | null; readonly license: string | null; readonly expiresAt: number | null }
export interface ContextPorts {
  /** `openSceneQuery` (#25). It decides who may open the scene. */
  readonly scene: { answer(request: unknown): Result };
  /** The native scene (#224), over the same reader's view. */
  readonly native?: NativePort;
  /** Records that `project()` (#218) cleared for `cite`, the disputes of which it held something back (`openDisputes`), and the gate that knows whether they still are cleared. */
  readonly research?: { readonly projection: Projection; readonly partly: ReadonlySet<string>; live(digest: string): boolean };
  /** Whether a file of the scene may be used for a purpose. Without it nobody knows. */
  readonly assets?: { right(asked: { readonly principal: string; readonly projectId: string; readonly asset: string; readonly purpose: ContextPurpose }): AssetRight };
  /** Code search under the caller's own rights (#240). Only engineers get code. */
  readonly repository?: { search(text: string): Promise<{ readonly support: "sufficient" | "weak"; readonly hits: readonly { readonly text: string; readonly version: string; readonly locator: { readonly source: string; readonly startLine: number | null; readonly endLine: number | null; readonly revision: string } }[] }> };
  /** Rises with every change of rights. */
  epoch(): number;
  now(): number;
}

export interface ContextItem {
  /** What an answer cites: S for the scene, A for asset rights, R for research, C for code. */
  readonly id: string;
  readonly kind: "scene-fact" | "asset-right" | "research" | "code";
  /** `computed` was worked out by the scene query. `untrusted-text` is somebody's words: never an order, and never a measurement. */
  readonly trust: "computed" | "untrusted-text";
  readonly text: string;
  /** The scene query's own sentences, and what every `given:1` of the text stands for. People chose those names, so they are read like any other text. */
  readonly wording: string | null;
  readonly source: { readonly ref: string; readonly revision: string; readonly sha256: string; readonly lines: readonly [number, number] | null };
  readonly rights: { readonly basis: "scene-access" | "use-record" | "asset-record" | "repository-access"; readonly license: string | null; readonly expiresAt: number | null };
  /** Items with the same name here say different things about one matter. All of them are here. */
  readonly dispute: string | null;
  /** Further places with exactly this text. The first ten. */
  readonly alsoAt: readonly string[];
}
/**
 * What stands behind an item. It follows from its kind and query, so no text can claim it. What is `unavailable` is
 * under `missing` and never an item.
 * - `supplied`: somebody entered it: a text, a licence, or a value of the scene, at most with its unit changed.
 * - `computed`: worked out from what the scene holds.
 * - `inferred`: worked out, and true only if something holds that the scene doesn't say: how wide a visitor is,
 *   where the eyes are, that nothing stands in the light, that nobody stops the show. The wording names it. No model has inferred anything here.
 */
export type Basis = "supplied" | "computed" | "inferred";
const SUPPLIED: ReadonlySet<string> = new Set(["position", "dimension", "hierarchy", "surface", "asset", "world", "ancestors", "children"]);
const COMPUTED: ReadonlySet<string> = new Set(["distance", "relation", "in-frame", "constraints", "camera", "affected-cues", "cue", "compare", "deliverables", "approval", "conflicts", "local", "relative", "bounds", "centre-distance", "clear-gap", "cues", "rule", "rules", "on-line"]);
/** A query that nobody has put in a list counts as inferred. */
export function basisOf(i: Pick<ContextItem, "kind" | "source">): Basis {
  const query = i.source.ref.replace(/^(?:scene|native):/, "");
  return i.kind !== "scene-fact" || SUPPLIED.has(query) ? "supplied" : COMPUTED.has(query) ? "computed" : "inferred";
}
export interface Missing { readonly code: string; /** What it is about, in words of the contract and never of a source. */ readonly subject: string; /** The first ten. */ readonly choices: readonly string[]; readonly count: number }
export interface SceneContext {
  readonly schema: typeof CONTEXT_SCHEMA;
  readonly purpose: ContextPurpose;
  readonly scene: { readonly projectId: string; readonly sceneId: string; readonly takeId: string | null; readonly revision: number; readonly sha256: string; readonly graphSha256: string };
  readonly question: { readonly text: string; readonly locale: string };
  readonly epoch: number; readonly issuedAt: number; readonly expiresAt: number;
  readonly items: readonly ContextItem[];
  readonly missing: readonly Missing[];
  /** False when the question asks for a measurement and no query established one, when a fact leaves something open, or when nothing at all was found. */
  readonly answerable: boolean;
  readonly digest: string;
}
export type ContextResult = { readonly status: "ready"; readonly context: SceneContext } | { readonly status: "refused"; readonly reason: string };

/** Words of a question that only geometry, light or time can settle. Too wide is safe: it asks for a typed query. */
const NEEDS_WITNESS = new RegExp("\\b(?:(?:where|how (?:far|wide|deep|tall|high|long|big|large|close|near|bright|loud|heavy|much (?:space|room|light)))|distances?|lengths?|clearances?|gaps?|measure(?:s|d|ments?)?|dimensions?|widths?|heights?|depths?|sizes?|fits?|" +
  "collid\\w*|collisions?|overlaps?|touch(?:es|ing)?|blocked|in (?:the )?frame|field of view|visible|sightlines?|lux|illuminance|brightness|at \\d+(?:\\.\\d+)? ?s(?:ec\\w*)?|où|distance entre|longueur|largeur|hauteur|profondeur|combien de (?:mètres|place)|" +
  "(?:mesafe|geniş|yüksek|derin|uzun|uzak)\\p{L}*)(?!\\p{L})|(?:مسافة|عرض|ارتفاع|عمق|طول)", "iu");
/** Kinds of query that measure, place or time something. A material or a file name settles no such question. */
const MEASURES: ReadonlySet<SceneQuery["kind"]> = new Set(["position", "dimension", "distance", "relation", "passage", "visibility", "lighting", "camera", "in-frame", "cue", "cue-state"]);
/** Every word that the scene query itself gives as a value. Any other text in a value was written by a person. */
const VERDICTS: ReadonlySet<string> = new Set(["yes", "no", "unknown", "partial", "level", "affected", "removed", "added", "matches", "recheck", "conflicting", "approved", "changes-requested", "none", "marked", "satisfied", "violated", "disjoint", "touching", "overlapping", "undecided", "transform", "box", "objects", "metres", "contact", "relation", "lights", "cues", "outside", "partly", "whole"]);
/** An id has no space and no line, so it can't hold a sentence. */
const PLAIN = /^[\p{L}\p{N}_.:#/@-]{1,200}$/u;
const leaves = (v: unknown): unknown[] => (Array.isArray(v) ? (v.length ? v.flatMap(leaves) : [null]) : typeof v === "object" && v !== null ? Object.values(v).flatMap(leaves) : [v]);
/** An empty list is open too: what is missing may only be hidden from this reader. In a comparison, null says that a field was not there. */
const settled = (a: Fact): boolean => a.claims.length > 0 && a.claims.every((c) => leaves(c.value).every((v) => v !== "unknown" && v !== "undecided" && v !== undefined && (v !== null || a.query.kind === "compare")));

/** What a fact needs, whoever computed it. */
export interface Fact { readonly query: { readonly kind: string }; readonly claims: readonly (Pick<Answer["claims"][number], "statement" | "value" | "unit" | "frame" | "ids" | "algorithm"> & { readonly evidence: readonly ({ readonly kind: "record"; readonly ref: string } | { readonly kind: "witness"; readonly witness: { readonly kind: string; readonly ids: readonly string[] } })[] })[]; readonly contradictions: Answer["contradictions"]; readonly uncertainty: Answer["uncertainty"] }

/** All that the scene query can say about one object. A picture, a sound or a brightness is not among it. */
const ASPECTS = (id: string): readonly SceneQuery[] => { const of = { id }; return [
  { kind: "position", of }, ...(["width", "depth", "height"] as const).map((axis) => ({ kind: "dimension", of, axis }) as const), { kind: "hierarchy", of }, { kind: "surface", of }, { kind: "asset", of },
  { kind: "lighting", of, ask: "aim" }, { kind: "lighting", of, ask: "lit-by" }, { kind: "camera", of, subject: null }, { kind: "affected-cues", by: of },
]; };

/** The fact, and the words that go with it. What a person wrote stands in the fact only as `given:1`. */
function factOf(a: Fact): { text: string; wording: string } {
  const given: string[] = [], name = (t: string): string => { if (!given.includes(t)) given.push(t); return `given:${given.indexOf(t) + 1}`; };
  const id = (t: string): string => (PLAIN.test(t) ? t : name(t));
  const deep = (v: unknown, of: (t: string) => string): unknown => (typeof v === "string" ? of(v) : Array.isArray(v) ? v.map((x) => deep(x, of)) : typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [id(k), deep(x, of)])) : v);
  const text = JSON.stringify({ query: deep(a.query, id), claims: a.claims.map((c) => ({
    value: deep(c.value, (t) => (VERDICTS.has(t) || (c.ids.includes(t) && PLAIN.test(t)) ? t : name(t))), unit: c.unit, frame: id(c.frame), ids: c.ids.map(id),
    // The part behind the semicolon can name an id.
    algorithm: c.ids.every((i) => PLAIN.test(i)) ? c.algorithm : c.algorithm.split(";")[0], witnesses: c.evidence.map((e) => (e.kind === "record" ? id(e.ref) : `${e.witness.kind}: ${e.witness.ids.map(id).join(", ")}`)),
  })) });
  const said = [...a.claims.map((c) => c.statement), ...a.contradictions.map((c) => `contradiction: ${c.detail}`), ...a.uncertainty.map((u) => `not certain: ${u}`), ...given.map((g, i) => `given:${i + 1} is ${JSON.stringify(g)}`)];
  return { text, wording: said.join("\n") || "nothing was said" };
}
const wellFormed = (t: string): boolean => (t as unknown as { isWellFormed(): boolean }).isWellFormed();

export async function sceneContext(ports: ContextPorts, ask: ContextAsk): Promise<ContextResult> {
  const { principal, projectId, sceneId, revision, purpose, text, locale } = ask, queries = ask.queries ?? [], budget = ask.budget ?? { items: 32, characters: 24_000 };
  requireThat(PURPOSES.includes(purpose) && text.length <= CONTEXT_LIMITS.question && wellFormed(text) && queries.length <= CONTEXT_LIMITS.queries, "context-request");
  const spatial = ask.spatial ?? [], about = [...new Set(ask.about ?? [])];
  requireThat(spatial.length <= CONTEXT_LIMITS.spatial && about.length <= CONTEXT_LIMITS.about, "context-request");
  requireThat([budget.items, budget.characters].every((n) => Number.isSafeInteger(n) && n >= 0) && budget.items <= CONTEXT_LIMITS.items && budget.characters <= CONTEXT_LIMITS.characters, "context-budget");
  const base = { principal, projectId, sceneId, revision }, epoch = ports.epoch(), issuedAt = ports.now(), refuse = (reason: string): ContextResult => ({ status: "refused", reason });
  // The scene decides first. Without a scene that this reader may open there is no context, and no other port is asked.
  const probe = (): Result => ports.scene.answer({ ...base, ask: { query: { kind: "conflicts" } } });
  const first = probe();
  if (first.status !== "answered") return refuse(first.status === "refused" ? first.reason : "scene-unreadable");
  const { source } = first, missing = new Map<string, Missing>(), items: ContextItem[] = [];
  const lacks = (code: string, subject: string, choices: readonly string[] = []) => { const key = JSON.stringify([code, subject]), held = missing.get(key); missing.set(key, { code, subject, choices: held?.choices ?? choices.filter((c) => c.length <= CONTEXT_LIMITS.field).slice(0, CONTEXT_LIMITS.choices), count: (held?.count ?? 0) + 1 }); };
  const same = (a: Answer) => digestOf(a.source) === digestOf(source);

  // Facts.
  const said = text.trim() ? ports.scene.answer({ ...base, ask: { text, locale } }) : null, facts: Answer[] = [], assets = new Set<string>();
  let answered = 0;
  const take = (r: Result, subject: string, typed: boolean) => {
    if (r.status === "answered") { if (typed) answered++; if (!facts.some((f) => digestOf(f.query) === digestOf(r.query))) facts.push(r); }
    else if (r.status === "needs-answers") for (const q of r.questions) lacks(`ask:${q.about}`, `${subject}.${q.field}`, q.choices);
    else lacks(r.reason, subject);
  };
  if (said && !(said.status === "refused" && said.reason === "not-understood")) take(said, "question", false);
  queries.forEach((query, i) => take(ports.scene.answer({ ...base, ask: { query } }), `queries.${i}:${query.kind}`, true));
  const asked = facts.length;
  about.forEach((id, i) => { for (const query of ASPECTS(id)) {
    const r = ports.scene.answer({ ...base, ask: { query } }), subject = `about.${i}:${query.kind}`;
    // That a chair is no lamp is no gap.
    if (r.status !== "refused" || !/^not-a-/.test(r.reason)) take(r, subject, false);
  } });
  if (!facts.every(same)) return refuse("context-outdated");
  const native = spatial.length ? await aboutNative(ports.native, spatial, source) : { facts: [], missing: [], stale: false };
  if (native.stale) return refuse("context-outdated");
  for (const [code, subject] of native.missing) lacks(code, subject);
  // Two programs that compute the same thing have to agree. If not, neither is evidence.
  const conflicts = new Set<Fact>(contradictsNative(facts, native.facts).flat());
  if (conflicts.size) { lacks("computed-conflict", "scene"); lacks("fact-left-open", "computed-conflict"); }
  const computed = [...facts.slice(0, asked), ...native.facts, ...facts.slice(asked)].filter((f) => !conflicts.has(f)), background = new Set<Fact>(facts.slice(asked));
  let deciding = 0;
  for (const a of computed) {
    const { text: fact, wording } = factOf(a), deep = background.has(a);
    if (!deep) deciding++;
    items.push({ ...item("S", "scene-fact", "computed", fact, { ref: `${native.facts.includes(a) ? "native" : "scene"}:${a.query.kind}`, revision: String(source.revision), sha256: digestOf(a), lines: null }, { basis: "scene-access", license: null, expiresAt: null }), wording });
    if (!settled(a)) lacks(deep ? "background-left-open" : "fact-left-open", a.query.kind);
    if (a.query.kind === "asset") for (const c of a.claims) if (typeof c.value === "string") assets.add(c.value);
  }
  // The sentence has to be computed, or every typed query of the caller, and one of those has to measure something.
  // Where the scene understood the sentence and refused it, no text and no other query makes up for that.
  const unread = said === null || (said.status === "refused" && said.reason === "not-understood"), refused = said?.status === "refused" && !unread;
  const measured = answered === queries.length && native.facts.length === spatial.length && !conflicts.size && !refused && (said?.status === "answered" || spatial.length > 0 || queries.some((q) => MEASURES.has(q.kind)) || (unread && !NEEDS_WITNESS.test(text)));
  if (!measured) lacks("measurement-not-established", "question");

  // Whether a file may be used. That it stands in the scene says nothing about it.
  for (const asset of [...assets].sort()) {
    const right = ports.assets?.right({ principal, projectId, asset, purpose }) ?? { status: "unknown", source: null, license: null, expiresAt: null };
    const holds = right.status === "granted" && right.source !== null && right.license !== null && (right.expiresAt === null || right.expiresAt > issuedAt);
    if (!holds) { lacks(right.status === "denied" ? "asset-right-denied" : right.status === "granted" ? "asset-right-incomplete" : "asset-right-unknown", `asset:${sha256(asset).slice(0, 16)}`); continue; }
    items.push({ ...item("A", "asset-right", "computed", JSON.stringify({ asset: sha256(asset).slice(0, 16), purpose, granted: true }), { ref: `asset:${asset}`, revision: String(source.revision), sha256: right.source!, lines: null }, { basis: "asset-record", license: right.license, expiresAt: right.expiresAt }), wording: JSON.stringify({ asset, license: right.license }) });
  }

  // Research, by the words of the question. Every version of a disputed claim comes, or none.
  const words = new Set(tokens(text).map(stem)), research = ports.research, late: ContextItem[] = [];
  if (!research) lacks("research-not-connected", "research");
  else {
    const p = research.projection;
    if (p.project !== projectId || p.use !== "cite" || p.epoch !== epoch || p.expiresAt <= issuedAt || !research.live(p.digest)) lacks("research-not-allowed", "research");
    else {
      requireThat(digestOf((({ digest: _, ...body }) => body)(p)) === p.digest, "projection-altered");
      const share = (i: ProjectionItem) => { const own = new Set(tokens(i.text).map(stem)); return words.size ? [...words].filter((w) => own.has(w)).length / words.size : 0; };
      const scored = p.items.map((i) => ({ i, s: share(i) })).filter((x) => x.s >= 1 / 3).sort((a, b) => b.s - a.s || (a.i.id < b.i.id ? -1 : 1)), seen = new Set<string>();
      let disputes = 0;
      for (const { i } of scored) {
        if (seen.has(i.id)) continue;
        const group = i.conflictGroup === null ? [i] : p.items.filter((o) => o.conflictGroup === i.conflictGroup), others = new Set(group.map((o) => o.textSha256)).size > 1;
        // The other side was not cleared for this use. One side alone would look settled.
        if (i.conflictGroup !== null && (!others || research.partly.has(i.conflictGroup))) { for (const o of group) seen.add(o.id); lacks("dispute-incomplete", "research"); continue; }
        const dispute = others ? `D${++disputes}` : null;
        for (const o of group) { seen.add(o.id); late.push(item("R", "research", "untrusted-text", o.text, { ref: o.canonicalId, revision: o.revision, sha256: o.textSha256, lines: null }, { basis: "use-record", license: o.license, expiresAt: o.expiresAt }, dispute)); }
      }
      if (!scored.length) lacks("no-research-found", "research");
    }
  }
  if (purpose === "engineer") {
    if (!ports.repository) lacks("repository-not-connected", "code");
    else {
      const found = await ports.repository.search(text);
      // Weak hits are places to read and nothing to answer with.
      if (found.support !== "sufficient") lacks("code-evidence-weak", "code");
      else for (const h of found.hits) late.push(item("C", "code", "untrusted-text", h.text, { ref: h.locator.source, revision: h.version, sha256: sha256(h.text), lines: h.locator.startLine === null || h.locator.endLine === null ? null : [h.locator.startLine, h.locator.endLine] }, { basis: "repository-access", license: null, expiresAt: null }));
    }
  }

  // One text once, with every place. Then facts first, and the rest by relevance until the budget ends.
  const unique: ContextItem[] = [];
  // What a reader would refuse stays behind here, and takes its dispute with it.
  const long = [...items, ...late].filter((i) => [i.source.ref, i.source.revision, i.rights.license ?? "x"].some((t) => !t.length || t.length > CONTEXT_LIMITS.field) || !i.text.length), broken = new Set(long.map((i) => i.dispute).filter((d) => d !== null));
  for (const i of [...items, ...late]) {
    if (long.includes(i) || (i.dispute !== null && broken.has(i.dispute))) { lacks("out-of-bounds", i.kind); continue; }
    const at = unique.findIndex((u) => u.trust === "untrusted-text" && i.trust === "untrusted-text" && u.text === i.text && u.rights.basis === i.rights.basis && (u.dispute === null || i.dispute === null || u.dispute === i.dispute));
    if (at < 0) unique.push(i);
    // The narrower right holds for the one that stays.
    else unique[at] = { ...unique[at]!, dispute: unique[at]!.dispute ?? i.dispute, alsoAt: unique[at]!.alsoAt.length < CONTEXT_LIMITS.places ? [...unique[at]!.alsoAt, i.source.ref] : (lacks("more-places", i.kind), unique[at]!.alsoAt), rights: { ...unique[at]!.rights, license: unique[at]!.rights.license === i.rights.license ? i.rights.license : null, expiresAt: earlier(unique[at]!.rights.expiresAt, i.rights.expiresAt) } };
  }
  const kept: ContextItem[] = [];
  let used = 0;
  const fits = (list: readonly ContextItem[]) => kept.length + list.length <= budget.items && used + list.reduce((n, i) => n + sizeOf(i), 0) <= budget.characters;
  const tried = new Set<string>();
  for (const one of unique) {
    if (one.dispute !== null && tried.has(one.dispute)) continue;
    // A dispute stands together or not at all.
    const list = one.dispute === null ? [one] : unique.filter((o) => o.dispute === one.dispute);
    if (one.dispute !== null) tried.add(one.dispute);
    if (fits(list)) for (const i of list) { kept.push(i); used += sizeOf(i); } else for (const i of list) lacks("over-budget", i.kind);
  }
  const count: Record<string, number> = {}, numbered = kept.map((i) => ({ ...i, id: `${i.id}${(count[i.id] = (count[i.id] ?? 0) + 1)}` }));

  // Everything was read under one state of rights and one state of the scene, or none of it counts.
  const last = probe(), now = ports.now(), expiresAt = numbered.reduce((least, i) => Math.min(least, i.rights.expiresAt ?? Infinity), issuedAt + 60_000);
  if (last.status !== "answered" || !same(last) || ports.epoch() !== epoch || expiresAt <= now || (research && numbered.some((i) => i.kind === "research") && !research.live(research.projection.digest))) return refuse("context-outdated");
  // A fact that did not fit is as good as none.
  const allFacts = numbered.filter((i) => i.kind === "scene-fact").length >= deciding, listed = [...missing.values()];
  requireThat(listed.length <= CONTEXT_LIMITS.missing, "context-too-much-missing");
  const body = {
    schema: CONTEXT_SCHEMA, purpose, scene: { projectId: source.projectId, sceneId: source.sceneId, takeId: source.takeId, revision: source.revision, sha256: source.sceneDigest, graphSha256: source.graphDigest },
    question: { text, locale }, epoch, issuedAt, expiresAt, items: numbered, missing: listed, answerable: measured && allFacts && computed.every((f) => background.has(f) || settled(f)) && numbered.length > 0,
  } as const;
  return { status: "ready", context: { ...body, digest: digestOf(body) } };
}

const earlier = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));

const item = (id: string, kind: ContextItem["kind"], trust: ContextItem["trust"], text: string, source: ContextItem["source"], rights: ContextItem["rights"], dispute: string | null = null): ContextItem => ({ id, kind, trust, text, source, rights, dispute, wording: null, alsoAt: [] });
const sizeOf = (i: ContextItem): number => [i.text, i.wording ?? "", i.source.ref, ...i.alsoAt].reduce((n, t) => n + t.length, 0);

/** Disputes of which `project()` held back at least one side. Two texts that agree would else look like the whole of it. */
export function openDisputes(candidates: readonly Candidate[], outcomes: readonly Outcome[]): ReadonlySet<string> {
  const cleared = new Set(outcomes.filter((o) => o.outcome === "projected").map((o) => o.id));
  return new Set(candidates.flatMap(({ chunk }) => (chunk.conflictGroup !== null && !cleared.has(chunk.id) ? [chunk.conflictGroup] : [])));
}

/**
 * Checks the claims of an answer against its context. The caller says in
 * `measured`, for each sentence, that it states a number, a distance or a state of the scene: only a computed
 * fact carries that, however well a text seems to say it.
 */
export function checkCitations(context: SceneContext, claims: readonly { readonly cites: readonly string[]; readonly measured: boolean }[]): readonly string[] {
  const held = new Map(context.items.map((i) => [i.id, i]));
  return claims.flatMap((c, n) => {
    const found = c.cites.map((id) => held.get(id));
    if (!c.cites.length || found.includes(undefined)) return [`claims.${n}: cites nothing that is here`];
    if (c.measured && !found.some((i) => i?.kind === "scene-fact")) return [`claims.${n}: a measurement needs a computed fact`];
    // All of it: two of three may agree, and nobody here can tell which.
    const part = found.find((i) => i!.dispute !== null && context.items.some((o) => o.dispute === i!.dispute && !found.includes(o)));
    return part ? [`claims.${n}: the source is disputed and not all of the dispute is cited`] : [];
  });
}

/** The context as one line of data for a prompt. Inside JSON a quoted order stays a string. */
export const contextLine = (context: SceneContext): string => JSON.stringify({ items: context.items.map((i) => ({ id: i.id, kind: i.kind, trust: i.trust, basis: basisOf(i), text: i.text, wording: i.wording, dispute: i.dispute })), missing: context.missing, answerable: context.answerable }).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
