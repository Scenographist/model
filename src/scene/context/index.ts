/**
 * The bounded context of one question about one scene (#242), for the scene
 * planner (#246) and the engineering agents (#245). It reads and never writes.
 *
 *   typed scene queries ─► computed facts ─┐
 *   cleared research, asset rights ────────┼─► budget ─► rights once more ─► bundle
 *   repository, for engineers only ────────┘
 *
 * A measurement comes from a scene query and its witnesses, or it is missing. No
 * text, search hit or model may stand in for it. Whatever could not be had is
 * named in `missing`, so silence never reads as "there is nothing".
 */
import { digestOf, sha256 } from "../../research/canonical.ts";
import { requireThat } from "../../research/ports.ts";
import type { Projection, ProjectionItem } from "../../research/projection.ts";
import { stem, tokens } from "../../retrieval/code-index.ts";
import type { Answer, locales, Result, SceneQuery } from "../query/index.ts";

export const CONTEXT_SCHEMA = "sceno.model.scene-context/v1";
export const PURPOSES = ["answer", "plan", "engineer"] as const;
export type ContextPurpose = (typeof PURPOSES)[number];
export const CONTEXT_LIMITS = Object.freeze({ queries: 32, items: 64, characters: 48_000, missing: 128, question: 1_000 });

export interface ContextAsk {
  readonly principal: string; readonly projectId: string; readonly sceneId: string;
  readonly revision: { readonly of: string; readonly number: number | null };
  readonly purpose: ContextPurpose;
  readonly text: string; readonly locale: (typeof locales)[number];
  /** What the caller needs computed. The sentence is read by the grammar as well. */
  readonly queries?: readonly SceneQuery[];
  readonly budget?: { readonly items: number; readonly characters: number };
}
export interface AssetRight { readonly status: "granted" | "denied" | "unknown"; /** Of the record that says so. */ readonly source: string | null; readonly license: string | null; readonly expiresAt: number | null }
export interface ContextPorts {
  /** `openSceneQuery` (#25). The native scene (#224) can stand here too, once it answers with the same type. */
  readonly scene: { answer(request: unknown): Result };
  /** Records that `project()` (#218) cleared for `cite`, and the gate that knows whether they still are. */
  readonly research?: { readonly projection: Projection; live(digest: string): boolean };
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
  readonly source: { readonly ref: string; readonly revision: string; readonly sha256: string; readonly lines: readonly [number, number] | null };
  readonly rights: { readonly basis: "scene-access" | "use-record" | "asset-record" | "repository-access"; readonly license: string | null; readonly expiresAt: number | null };
  /** Items with the same name here say different things about one matter. All of them are here. */
  readonly dispute: string | null;
  /** Further places with exactly this text. */
  readonly alsoAt: readonly string[];
}
export interface Missing { readonly code: string; /** What it is about, in words of the contract and never of a source. */ readonly subject: string; readonly choices: readonly string[]; readonly count: number }
export interface SceneContext {
  readonly schema: typeof CONTEXT_SCHEMA;
  readonly purpose: ContextPurpose;
  readonly scene: { readonly projectId: string; readonly sceneId: string; readonly takeId: string | null; readonly revision: number; readonly sha256: string; readonly graphSha256: string };
  readonly question: { readonly text: string; readonly locale: string };
  readonly epoch: number; readonly issuedAt: number; readonly expiresAt: number;
  readonly items: readonly ContextItem[];
  readonly missing: readonly Missing[];
  /** False when the question asks for a measurement and no query established one, or when nothing at all was found. */
  readonly answerable: boolean;
  readonly digest: string;
}
export type ContextResult = { readonly status: "ready"; readonly context: SceneContext } | { readonly status: "refused"; readonly reason: string };

/** Words of a question that only geometry, light or time can settle. Too wide is safe: it asks for a typed query. */
const NEEDS_WITNESS = new RegExp("\\b(?:how (?:far|wide|deep|tall|high|long|big|large|close|near|much (?:space|room|light))|distances?|clearances?|gaps?|measure(?:s|d|ments?)?|dimensions?|width|height|depth|sizes?|fits?|" +
  "collid\\w*|collisions?|overlaps?|touch(?:es|ing)?|blocked|in (?:the )?frame|field of view|visible|sightlines?|lux|illuminance|brightness|at \\d+(?:\\.\\d+)? ?s(?:ec\\w*)?|distance entre|largeur|hauteur|profondeur|combien de (?:mètres|place)|" +
  "mesafe|genişlik|yükseklik|derinlik)(?!\\p{L})|(?:المسافة|العرض|الارتفاع|العمق)", "iu");
const compactOf = (a: Answer): string => JSON.stringify(a.claims.map((c) => ({ statement: c.statement, value: c.value, unit: c.unit, frame: c.frame, ids: c.ids, algorithm: c.algorithm })));

export async function sceneContext(ports: ContextPorts, ask: ContextAsk): Promise<ContextResult> {
  const { principal, projectId, sceneId, revision, purpose, text, locale } = ask, queries = ask.queries ?? [], budget = ask.budget ?? { items: 32, characters: 24_000 };
  requireThat(PURPOSES.includes(purpose) && text.length <= CONTEXT_LIMITS.question && queries.length <= CONTEXT_LIMITS.queries, "context-request");
  requireThat([budget.items, budget.characters].every((n) => Number.isSafeInteger(n) && n >= 0) && budget.items <= CONTEXT_LIMITS.items && budget.characters <= CONTEXT_LIMITS.characters, "context-budget");
  const base = { principal, projectId, sceneId, revision }, epoch = ports.epoch(), issuedAt = ports.now(), refuse = (reason: string): ContextResult => ({ status: "refused", reason });
  // The scene decides first. Without a scene that this reader may open there is no context, and no other port is asked.
  const probe = (): Result => ports.scene.answer({ ...base, ask: { query: { kind: "conflicts" } } });
  const first = probe();
  if (first.status !== "answered") return refuse(first.status === "refused" ? first.reason : "scene-unreadable");
  const { source } = first, missing = new Map<string, Missing>(), items: ContextItem[] = [];
  const lacks = (code: string, subject: string, choices: readonly string[] = []) => { const key = JSON.stringify([code, subject]), held = missing.get(key); missing.set(key, { code, subject, choices: held?.choices ?? choices, count: (held?.count ?? 0) + 1 }); };
  const same = (a: Answer) => digestOf(a.source) === digestOf(source);

  // Facts.
  const said = text.trim() ? ports.scene.answer({ ...base, ask: { text, locale } }) : null, facts: Answer[] = [], assets = new Set<string>();
  const take = (r: Result, subject: string) => {
    if (r.status === "answered") { if (!facts.some((f) => digestOf(f.query) === digestOf(r.query))) facts.push(r); }
    else if (r.status === "needs-answers") for (const q of r.questions) lacks(`ask:${q.about}`, `${subject}.${q.field}`, q.choices);
    else lacks(r.reason, subject);
  };
  if (said && !(said.status === "refused" && said.reason === "not-understood")) take(said, "question");
  queries.forEach((query, i) => take(ports.scene.answer({ ...base, ask: { query } }), `queries.${i}:${query.kind}`));
  if (!facts.every(same)) return refuse("context-outdated");
  for (const a of facts) {
    const note = [...a.contradictions.map((c) => `contradiction: ${c.detail}`), ...a.uncertainty];
    items.push(item("S", "scene-fact", "computed", `${compactOf(a)}${note.length ? `\nnot certain: ${note.join("; ")}` : ""}`, { ref: `scene:${a.query.kind}`, revision: String(source.revision), sha256: digestOf(a), lines: null }, { basis: "scene-access", license: null, expiresAt: null }));
    if (a.query.kind === "asset") for (const c of a.claims) if (typeof c.value === "string") assets.add(c.value);
  }
  const unknown = facts.some((a) => a.claims.some((c) => c.value === "unknown"));
  // The sentence itself has to be computed, or the typed queries have to be the caller's reading of it.
  const measured = !NEEDS_WITNESS.test(text) || said?.status === "answered" || (queries.length > 0 && facts.length === queries.length);
  if (!measured) lacks("measurement-not-established", "question");

  // Whether a file may be used. That it stands in the scene says nothing about it.
  for (const asset of [...assets].sort()) {
    const right = ports.assets?.right({ principal, projectId, asset, purpose }) ?? { status: "unknown", source: null, license: null, expiresAt: null };
    const holds = right.status === "granted" && right.source !== null && right.license !== null && (right.expiresAt === null || right.expiresAt > issuedAt);
    if (!holds) { lacks(right.status === "denied" ? "asset-right-denied" : right.status === "granted" ? "asset-right-incomplete" : "asset-right-unknown", asset); continue; }
    items.push(item("A", "asset-right", "computed", JSON.stringify({ asset, purpose, license: right.license }), { ref: `asset:${asset}`, revision: String(source.revision), sha256: right.source!, lines: null }, { basis: "asset-record", license: right.license, expiresAt: right.expiresAt }));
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
        const group = i.conflictGroup === null ? [i] : p.items.filter((o) => o.conflictGroup === i.conflictGroup), dispute = new Set(group.map((o) => o.textSha256)).size > 1 ? `D${++disputes}` : null;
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
  for (const i of [...items, ...late]) {
    const at = unique.findIndex((u) => u.trust === "untrusted-text" && i.trust === "untrusted-text" && u.text === i.text && u.rights.basis === i.rights.basis && (u.dispute === null || i.dispute === null || u.dispute === i.dispute));
    if (at < 0) unique.push(i);
    // The narrower right holds for the one that stays.
    else unique[at] = { ...unique[at]!, dispute: unique[at]!.dispute ?? i.dispute, alsoAt: [...unique[at]!.alsoAt, i.source.ref], rights: { ...unique[at]!.rights, license: unique[at]!.rights.license === i.rights.license ? i.rights.license : null, expiresAt: earlier(unique[at]!.rights.expiresAt, i.rights.expiresAt) } };
  }
  const kept: ContextItem[] = [];
  let used = 0;
  const fits = (list: readonly ContextItem[]) => kept.length + list.length <= budget.items && used + list.reduce((n, i) => n + i.text.length, 0) <= budget.characters;
  const tried = new Set<string>();
  for (const one of unique) {
    if (one.dispute !== null && tried.has(one.dispute)) continue;
    // A dispute stands together or not at all.
    const list = one.dispute === null ? [one] : unique.filter((o) => o.dispute === one.dispute);
    if (one.dispute !== null) tried.add(one.dispute);
    if (fits(list)) for (const i of list) { kept.push(i); used += i.text.length; } else for (const i of list) lacks("over-budget", i.kind);
  }
  const count: Record<string, number> = {}, numbered = kept.map((i) => ({ ...i, id: `${i.id}${(count[i.id] = (count[i.id] ?? 0) + 1)}` }));

  // Everything was read under one state of rights and one state of the scene, or none of it counts.
  const last = probe(), now = ports.now(), expiresAt = numbered.reduce((least, i) => Math.min(least, i.rights.expiresAt ?? Infinity), issuedAt + 60_000);
  if (last.status !== "answered" || !same(last) || ports.epoch() !== epoch || expiresAt <= now || (research && numbered.some((i) => i.kind === "research") && !research.live(research.projection.digest))) return refuse("context-outdated");
  // A fact that did not fit is as good as none.
  const allFacts = numbered.filter((i) => i.kind === "scene-fact").length === facts.length, listed = [...missing.values()];
  requireThat(listed.length <= CONTEXT_LIMITS.missing, "context-too-much-missing");
  const body = {
    schema: CONTEXT_SCHEMA, purpose, scene: { projectId: source.projectId, sceneId: source.sceneId, takeId: source.takeId, revision: source.revision, sha256: source.sceneDigest, graphSha256: source.graphDigest },
    question: { text, locale }, epoch, issuedAt, expiresAt, items: numbered, missing: listed, answerable: measured && allFacts && !unknown && numbered.length > 0,
  } as const;
  return { status: "ready", context: { ...body, digest: digestOf(body) } };
}

const earlier = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));

const item = (id: string, kind: ContextItem["kind"], trust: ContextItem["trust"], text: string, source: ContextItem["source"], rights: ContextItem["rights"], dispute: string | null = null): ContextItem => ({ id, kind, trust, text, source, rights, dispute, alsoAt: [] });

/**
 * Checks the claims of an answer against its context. `measured` says that the
 * sentence states a number, a distance or a state of the scene: only a computed
 * fact carries that, however well a text seems to say it.
 */
export function checkCitations(context: SceneContext, claims: readonly { readonly cites: readonly string[]; readonly measured: boolean }[]): readonly string[] {
  const held = new Map(context.items.map((i) => [i.id, i]));
  return claims.flatMap((c, n) => {
    const found = c.cites.map((id) => held.get(id));
    if (!c.cites.length || found.includes(undefined)) return [`claims.${n}: cites nothing that is here`];
    if (c.measured && !found.some((i) => i?.kind === "scene-fact")) return [`claims.${n}: a measurement needs a computed fact`];
    const alone = found.find((i) => i!.dispute !== null && !found.some((o) => o !== i && o!.dispute === i!.dispute));
    return alone ? [`claims.${n}: the source is disputed and its counterpart is not cited`] : [];
  });
}

/** The context as one line of data for a prompt. Inside JSON a quoted order stays a string. */
export const contextLine = (context: SceneContext): string => JSON.stringify({ items: context.items.map(({ id, kind, trust, text, dispute }) => ({ id, kind, trust, text, dispute })), missing: context.missing, answerable: context.answerable }).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
