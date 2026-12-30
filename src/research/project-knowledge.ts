/**
 * The private evidence of one product project, as candidates for `project()` (#218).
 *
 *   product search for one use ─► statements that hold now ─► project() ─► worker
 *                                          └── asked again before each release
 *
 * The product owns sources, versions, statements, approvals and disputes
 * (`shared/project-evidence.ts`, Scenographist/scenographist#1614). Nothing is stored
 * here, and nothing here grants anything: admission, policy and a use record are
 * needed as for any other text. A confirmed size is a person's reading of a drawing.
 * It keeps its unit, its scale and its place, and it never becomes a measurement of
 * the scene.
 */
import { chunk, subjectOf } from "../retrieval/corpus.ts";
import { byText } from "./canonical.ts";
import { requireThat, type Classification } from "./ports.ts";
import type { Candidate, UseRecords } from "./projection.ts";

/** One use as the product spells it out. An approval covers exactly these three. */
export interface KnowledgeUse { readonly purpose: string; readonly audience: string; readonly venue: string }
/** What the product says about one statement at this moment. */
export interface Standing {
  readonly version: number; readonly revision: number;
  /** Of the file it was read in. */
  readonly digest: string;
  /** When the approval for the use ends, or null when it has no end. */
  readonly until: number | null;
}
export interface KnowledgePort {
  /** Null when the statement isn't confirmed and current, its file is gone, or its source isn't approved for exactly this use. */
  standing(project: string, evidenceId: string, use: KnowledgeUse): Standing | null;
}

/** An authorized product determination for this exact dimension and use. */
export interface DimensionStatus extends Standing {
  readonly state: "resolved" | "disputed";
  readonly axis: Size["axis"];
  readonly metres: number;
}

export interface PlanningKnowledge {
  /** Null when the product has no current structured determination for the given scope. */
  dimensionStatus(project: string, evidenceId: string, use: KnowledgeUse): DimensionStatus | null;
}

export interface Size {
  readonly axis: "width" | "depth" | "height";
  readonly metres: number;
  /** The number as the drawing states it, in the drawing's unit. */
  readonly stated: number;
  /** The scale that a person set. Without one a size isn't read at all. */
  readonly metresPerUnit: number;
  /** Always a reading. Only a scene query measures. */
  readonly basis: "confirmed-reading";
}
export interface Statement {
  readonly evidenceId: string; readonly sourceId: string; readonly sourceName: string;
  readonly version: number; readonly revision: number; readonly digest: string;
  readonly place: string; readonly words: string; readonly size: Size | null;
  readonly confidence: "unverified" | "designer-attested"; readonly outputs: readonly string[];
}
export const HELD_BACK = ["not-confirmed", "outdated", "corrected", "file-gone", "not-approved", "no-scale", "contradictory", "dimension-unsettled"] as const;
export type HeldBack = (typeof HELD_BACK)[number];
export interface ProjectKnowledge {
  readonly candidates: readonly Candidate[];
  /** By the id of the chunk. */
  readonly statements: ReadonlyMap<string, Statement>;
  /** Private, like the outcomes of `project()`: never for a model or a user of another project. */
  readonly held: readonly { readonly evidenceId: string; readonly reason: HeldBack }[];
  /** Disputes of which one side isn't here. An answer may not settle on the other. */
  readonly partly: ReadonlySet<string>;
  /** The product found more than it gave. How many isn't said. */
  readonly more: boolean;
  /** The use records of the operator, for as long as the product stands behind the statement. Give this to `project()`. */
  records(own: UseRecords): UseRecords;
}

type Fields = Readonly<Record<string, unknown>>;
const HEX = /^[0-9a-f]{64}$/, NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
function shape(ok: unknown): asserts ok { requireThat(ok, "knowledge-shape"); }
/** Exactly these fields. A new one in the product is looked at before it is let through. */
function closed(value: unknown, ...names: string[]): Fields {
  shape(typeof value === "object" && value !== null && !Array.isArray(value));
  const own = Object.keys(value);
  shape(own.length === names.length && names.every((n) => own.includes(n)));
  return value as Fields;
}
function text(value: unknown, most: number): string { shape(typeof value === "string" && value.trim() !== "" && value.length <= most && value.isWellFormed()); return value; }
function name(value: unknown): string { shape(typeof value === "string" && NAME.test(value)); return value; }
function digest(value: unknown): string { shape(typeof value === "string" && HEX.test(value)); return value; }
function count(value: unknown): number { shape(Number.isSafeInteger(value) && (value as number) >= 1); return value as number; }
function amount(value: unknown): number { shape(typeof value === "number" && value > 0 && value <= 1000); return value; }
function list(value: unknown, most: number): readonly unknown[] { shape(Array.isArray(value) && value.length <= most); return value; }
function one<T extends string>(value: unknown, of: readonly T[]): T { shape(of.includes(value as T)); return value as T; }
const optional = <T>(value: unknown, read: (v: unknown) => T): T | null => (value === null ? null : read(value));

function readUse(value: unknown): KnowledgeUse {
  const u = closed(value, "purpose", "audience", "venue");
  return { purpose: text(u.purpose, 80), audience: text(u.audience, 80), venue: text(u.venue, 80) };
}

/** The place in words, with the file it is in. A photo has a place and no scale. */
function readPlace(value: unknown): { kind: "pdf" | "image" | "glb"; file: string; words: string } {
  shape(typeof value === "object" && value !== null);
  const kind = one((value as Fields).kind, ["pdf", "image", "glb"]);
  if (kind === "glb") {
    const l = Object.hasOwn(value, "node") ? closed(value, "kind", "fileId", "frame", "node") : closed(value, "kind", "fileId", "frame"), f = closed(l.frame, "up", "handedness", "unit");
    shape(f.up === "Y" && f.handedness === "right" && f.unit === "m" && (l.node === undefined || (Number.isSafeInteger(l.node) && (l.node as number) >= 0)));
    return { kind, file: digest(l.fileId), words: l.node === undefined ? "the model" : `node ${l.node as number}` };
  }
  const l = kind === "pdf" ? closed(value, "kind", "fileId", "page", "region") : closed(value, "kind", "fileId", "region"), r = closed(l.region, "left", "top", "right", "bottom");
  const [left, top, right, bottom] = [r.left, r.top, r.right, r.bottom].map((v) => { shape(typeof v === "number" && v >= 0 && v <= 1); return v; }) as [number, number, number, number];
  shape(right > left && bottom > top);
  const percent = (v: number): string => `${Number((v * 100).toFixed(1))}%`;
  return { kind, file: digest(l.fileId), words: `${kind === "pdf" ? `page ${count(l.page)}` : "the image"}, from ${percent(left)} ${percent(top)} to ${percent(right)} ${percent(bottom)}` };
}

const plain = (value: number): string => String(Number(value.toPrecision(12)));

function readItem(value: unknown) {
  const i = closed(value, "id", "sourceId", "version", "text", "decision", "status", "rationale", "revision", "corrects", "createdAt", "updatedAt");
  const d = closed(i.decision, "locator", "intent", "outputIds", "confidence"), place = readPlace(d.locator);
  shape(typeof d.intent === "object" && d.intent !== null);
  const role = one((d.intent as Fields).role, ["dimension", "palette", "context"]);
  let size: Size | null = null;
  if (role === "dimension") {
    const n = closed(d.intent, "role", "axis", "metres", "metresPerUnit"), metres = amount(n.metres), metresPerUnit = optional(n.metresPerUnit, amount), axis = one(n.axis, ["width", "depth", "height"]);
    // The product refuses to confirm these. If one arrives all the same, it isn't a size.
    if (metresPerUnit !== null && place.kind !== "image") size = { axis, metres, stated: Number((metres / metresPerUnit).toPrecision(12)), metresPerUnit, basis: "confirmed-reading" };
  } else text(closed(d.intent, "role", "description").description, 160);
  optional(i.rationale, (v) => text(v, 300)); optional(i.corrects, name);
  const outputs = list(d.outputIds, 12).map(name);
  shape(outputs.length > 0);
  return {
    evidenceId: name(i.id), sourceId: name(i.sourceId), version: count(i.version), revision: count(i.revision), words: text(i.text, 2000), place, role, size, outputs,
    description: role === "dimension" ? null : (d.intent as { description: string }).description, status: one(i.status, ["suggested", "needs-review", "confirmed", "dismissed"]), confidence: one(d.confidence, ["unverified", "designer-attested"]),
  };
}

const STATES = ["current", "superseded", "corrected", "not-confirmed", "missing", "withdrawn"] as const;
const WHY: Readonly<Record<Exclude<(typeof STATES)[number], "current">, HeldBack>> = { superseded: "outdated", corrected: "corrected", "not-confirmed": "not-confirmed", missing: "file-gone", withdrawn: "file-gone" };

/** The words as they are, then what a reader has to know about a size: its unit, its scale and who read it where. */
function wording(s: Statement): string {
  const about = s.outputs.join(", "), from = `Read in ${JSON.stringify(s.sourceName)}, version ${s.version}, ${s.place}.`;
  if (!s.size) return `${s.words}\nAbout: ${about}. ${from}`;
  const { axis, metres, stated, metresPerUnit } = s.size;
  return `${s.words}\nStated ${axis} of ${about}: ${plain(metres)} m (${plain(stated)} in the drawing's unit, 1 unit = ${plain(metresPerUnit)} m). ${from} A person confirmed the reading (${s.confidence}). It is not a measurement of the scene or the venue.`;
}

/** A citation belongs to one statement, file and project, or it says nothing. */
function readPair(value: unknown, project: string) {
  const { item, citation } = value as Fields, i = readItem(item);
  const c = closed(citation, "evidenceId", "sourceId", "sourceName", "version", "digest", "locator", "state", "replacedBy", "url"), state = one(c.state, STATES), place = readPlace(c.locator), file = digest(c.digest);
  const same = c.evidenceId === i.evidenceId && c.sourceId === i.sourceId && c.version === i.version && place.words === i.place.words && place.file === file && i.place.file === file
    && (c.url === null || c.url === `/api/projects/${project}/files/${file}`);
  return { i, state, file, sourceName: text(c.sourceName, 200), same };
}

/**
 * The standing of a statement, from what the product answers now: its citation with the statement, and its source with
 * all approvals. Both are needed, because a citation stays current when only the approval is withdrawn.
 */
export function standingOf(cited: unknown, source: unknown, o: { readonly project: string; readonly use: KnowledgeUse }): Standing | null {
  shape(typeof cited === "object" && cited !== null && typeof source === "object" && source !== null);
  const { item, ...citation } = cited as Fields, { i, state, file, same } = readPair({ item, citation }, o.project), s = source as Fields, use = readUse(o.use);
  if (!same || state !== "current" || i.status !== "confirmed" || s.id !== i.sourceId || s.version !== i.version || s.fileId !== file || s.state !== "ready") return null;
  const approval = list(s.approvals, 10_000).map((v) => closed(v, "version", "outcome", "expiresAt", "note", "createdAt", "current", "purpose", "audience", "venue"))
    .find((v) => v.current === true && v.outcome === "approved" && v.version === i.version && v.purpose === use.purpose && v.audience === use.audience && v.venue === use.venue);
  if (!approval) return null;
  const until = optional(approval.expiresAt, (v) => { const at = Date.parse(text(v, 40)); shape(Number.isSafeInteger(at)); return at; });
  return { version: i.version, revision: i.revision, digest: file, until };
}

/**
 * Reads what the product's `findEvidence` answered for one use, or refuses all of it. `project` and `use` come from the
 * signed-in request. A search without a use is for the owner's own screen and has suggestions in it, so it is refused.
 */
export function projectKnowledge(answer: unknown, o: {
  readonly project: string; readonly use: KnowledgeUse; readonly port: KnowledgePort; readonly classification: readonly Classification[];
  /** Of a source version, if somebody recorded one. The product doesn't. Without it `project()` allows citing and nothing else. */
  readonly license?: (sourceId: string, version: number) => string | null;
  /** Required when preparing knowledge for automated planning. Omitted for advisory research citations. */
  readonly planning?: PlanningKnowledge;
  readonly clock: () => number;
}): ProjectKnowledge {
  const a = closed(answer, "projectId", "use", "search"), use = readUse(a.use), wanted = readUse(o.use);
  requireThat(a.projectId === o.project && use.purpose === wanted.purpose && use.audience === wanted.audience && use.venue === wanted.venue, "knowledge-scope");
  // What the owner approved for showing, handing over or training says nothing about answering with it.
  requireThat(use.purpose === "planning", "use-not-served");
  const s = closed(a.search, "results", "more", "conflicts", "outdatedPins");
  shape(typeof s.more === "boolean");
  list(s.outdatedPins, 200);
  const held: { evidenceId: string; reason: HeldBack }[] = [], kept: Statement[] = [], seen = new Set<string>();
  const standing = (id: string): Standing | null => { try { return o.port.standing(o.project, id, use); } catch { return null; } };
  const stands = (of: Pick<Statement, "evidenceId" | "version" | "revision" | "digest">, now: number): Standing | null => {
    const got = standing(of.evidenceId);
    return got && got.version === of.version && got.revision === of.revision && got.digest === of.digest && (got.until === null || (Number.isSafeInteger(got.until) && got.until > now)) ? got : null;
  };
  for (const r of list(s.results, 20)) {
    const { i, state, file, sourceName, same } = readPair(closed(r, "item", "citation"), o.project);
    shape(!seen.has(i.evidenceId));
    seen.add(i.evidenceId);
    const found = { evidenceId: i.evidenceId, sourceId: i.sourceId, sourceName, version: i.version, revision: i.revision, digest: file, place: i.place.words, words: i.words, size: i.size, confidence: i.confidence, outputs: i.outputs };
    const reason: HeldBack | null = !same ? "contradictory" : state !== "current" ? WHY[state] : i.status !== "confirmed" ? "not-confirmed" : i.role === "dimension" && !i.size ? "no-scale" : !stands(found, o.clock()) ? "not-approved" : null;
    if (reason) held.push({ evidenceId: i.evidenceId, reason });
    else kept.push(i.description === null ? found : { ...found, words: `${i.words}\n${i.description}` });
  }

  // Everything that disagrees, directly or by way of another statement, is one dispute.
  const group = new Map<string, Set<string>>();
  for (const value of list(s.conflicts, 5_000)) {
    const c = closed(value, "evidence", "axis", "valuesMetres", "outputs"), pair = list(c.evidence, 2).map(name);
    shape(pair.length === 2 && pair[0] !== pair[1]);
    const all = new Set(pair.flatMap((id) => [id, ...(group.get(id) ?? [])]));
    for (const id of all) group.set(id, all);
  }
  const canPlan = (k: Statement, now: number): boolean => {
    if (!o.planning || !k.size) return true;
    if (group.has(k.evidenceId)) return false;
    try {
      const decision = o.planning.dimensionStatus(o.project, k.evidenceId, use);
      return decision?.state === "resolved" && decision.version === k.version && decision.revision === k.revision && decision.digest === k.digest
        && decision.axis === k.size.axis && decision.metres === k.size.metres
        && (decision.until === null || (Number.isSafeInteger(decision.until) && decision.until > now));
    } catch { return false; }
  };
  const cleared = kept.filter((k) => {
    if (canPlan(k, o.clock())) return true;
    held.push({ evidenceId: k.evidenceId, reason: "dimension-unsettled" });
    return false;
  });
  const here = new Set(cleared.map((k) => k.evidenceId)), partly = new Set<string>(), statements = new Map<string, Statement>(), bySubject = new Map<string, Statement>();
  const candidates = cleared.map((k): Candidate => {
    const all = group.get(k.evidenceId);
    // Named after a side that is here: the id of a hidden one would say that it exists.
    const dispute = all ? `knowledge:${[...all].filter((id) => here.has(id)).sort(byText)[0]}` : null;
    if (dispute && [...all!].some((id) => !here.has(id))) partly.add(dispute);
    const made = chunk({
      kind: "claim", project: o.project, domain: "project-knowledge", keys: [...new Set([k.evidenceId, k.sourceId, k.sourceName, ...k.outputs])], text: wording(k), classification: o.classification,
      locator: { source: `knowledge:${k.evidenceId}`, startLine: null, endLine: null, revision: k.digest }, version: `${k.version}.${k.revision}`, commit: null, license: o.license?.(k.sourceId, k.version) ?? null, conflictGroup: dispute,
    });
    statements.set(made.id, k);
    bySubject.set(subjectOf(made), k);
    return { chunk: made, population: "project-knowledge", sources: [k.digest], corrections: [] };
  });
  return {
    candidates, statements, held, partly, more: s.more,
    records: (own) => (project, subject) => {
      const statement = bySubject.get(subject);
      if (!statement || project !== o.project) return null;
      const now = o.clock(), still = stands(statement, now), record = still && canPlan(statement, now) && own(project, subject);
      return record ? { uses: record.uses, expiresAt: Math.min(record.expiresAt, still.until ?? Number.MAX_SAFE_INTEGER) } : null;
    },
  };
}
