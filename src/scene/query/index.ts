/**
 * Answers typed questions about one revision of one scene (#25).
 *
 * Order matters: who asks, which revision, which thing, whose left, which unit.
 * Only then is anything computed. Every claim names its evidence, and anything
 * that cannot be established comes back as a question or a refusal.
 */
import { Refusal as CoreRefusal } from "../../core/refusal.ts";
import { compare, deepFreeze, Refusal } from "../../product/index.ts";
import type { SceneContract } from "../contract/index.ts";
import { compareGraphs, readGraph, staleReasons, type CurrentState, type Entity, type ExperienceGraph } from "../graph/index.ts";
import type { Draft, Proposal, Proposer } from "../proposals/index.ts";
import { factsAbout, type PlaybackCode } from "./facts.ts";
import { clearance, outlineOf, PlanChecks, round, tightest } from "./plan.ts";
import { readQuestion } from "./read.ts";
import { QUERY_CONTRACT, querySchema, requestSchema, type Answer, type Claim, type Evidence, type Question, type ReadAuthority, type Referent, type Result, type RevisionRecord, type SceneQuery, type Workspace } from "./types.ts";
import { find, openView, type View } from "./view.ts";

export * from "./types.ts";
export { readQuestion } from "./read.ts";

export const ALGORITHM = "scene-query/v1";
const TIE_M = 1e-9;
interface Vec { readonly x: number; readonly y: number; readonly z: number }
interface Meaning {
  MEANING_VERSION: string;
  readLength(q: { text: string; locale: string }): { ok: true; metres: number } | { ok: false; reason: string };
  resolveMeaning(scene: unknown, input: unknown): { state: "clarify"; questions: { about: string; field: string }[] } | { state: string; meaning: { world: Vec } };
}

class Ask extends Error { readonly questions: readonly Question[]; constructor(questions: readonly Question[]) { super("needs answers"); this.questions = questions; } }
class Stop extends Error { readonly reason: string; constructor(reason: string, detail: string) { super(detail); this.reason = reason; } }
const ask = (about: string, field: string, choices: readonly string[] = []): never => { throw new Ask([{ about, field, choices }]); };
const stop = (reason: string, detail: string): never => { throw new Stop(reason, detail); };

type Body = Pick<Answer, "claims"> & Partial<Pick<Answer, "contradictions" | "uncertainty" | "invalidatedBy">>;
export interface SceneAssistant {
  answer(request: unknown): Result;
  /** A draft edit to go with an answer about the live scene, checked by #22 on its own. Never executed. */
  draftFor(answer: Answer, principal: string, editRequest: unknown): Proposal;
}

export async function openSceneQuery(contract: SceneContract, workspace: Workspace, authority: ReadAuthority, proposer?: Proposer): Promise<SceneAssistant> {
  const [meaning, playback] = await Promise.all([contract.modules.load<Meaning>("shared/spatial-meaning.ts"), contract.modules.load<PlaybackCode>("shared/playback/engine.ts")]), said = `shared/spatial-meaning.ts ${meaning.MEANING_VERSION}`;
  // A frozen take keeps its revision. The rights and records around it do not stand still.
  const changes = (graph: ExperienceGraph, now: CurrentState) =>
    staleReasons(graph, now).filter((r) => graph.takeId === null || (r !== "scene-revision" && r !== "scene-content"));

  /** "No such revision" and "not yours to read" are the same answer. */
  function open(principal: string, projectId: string, sceneId: string, of: string, rights = authority): { view: View; record: RevisionRecord } | null {
    const record = workspace.revisions.find(({ graph: g }) => g.projectId === projectId && g.sceneId === sceneId && (g.takeId ?? "live") === of);
    if (!record) return null;
    const { takeId } = record.graph;
    if (rights.mayRead({ principal, projectId, sceneId, take: takeId, kind: "scene", key: sceneId }) !== true || (takeId !== null && rights.mayRead({ principal, projectId, sceneId, take: takeId, kind: "take", key: takeId }) !== true)) return null;
    const graph = readGraph(record.graph), stale = changes(graph, workspace.current());
    if (stale.length) stop("stale-evidence", `the graph was built before a change of ${stale.join(", ")}`);
    return { view: openView(graph, principal, rights), record };
  }

  const record = (e: Entity): Evidence => ({ kind: "record", ref: e.ref, revision: e.revision, locator: e.source });
  const claim = (statement: string, value: unknown, ids: readonly string[], evidence: readonly Evidence[], more: Partial<Claim> = {}): Claim => ({ statement, value, unit: null, frame: "none", ids, evidence, algorithm: ALGORITHM, ...more });
  const label = (e: Entity) => (e.label !== null && e.label !== e.nativeKey ? `${e.label} (${e.nativeKey})` : e.nativeKey);

  function respond(q: SceneQuery, view: View, rec: RevisionRecord, older: () => View[], openTake: (id: string) => { view: View } | null): Body {
    const referent = (r: Referent, field: string, kinds: readonly string[] = ["object"]): Entity => {
      const found = find(view, r, kinds);
      if ("entity" in found) return found.entity;
      if (found.choices.length) return ask("ambiguous-name", field, found.choices);
      const was = older().map((v) => ({ v, f: find(v, r, kinds) })).filter((x) => "entity" in x.f && !view.graph.entities.some((e) => e.ref === (x.f as { entity: Entity }).entity.ref)).at(0);
      if (was && "entity" in was.f) return stop("deleted-target", `${was.f.entity.nativeKey} is not in revision ${view.graph.revision}; revision ${was.v.graph.revision} had it`);
      return ask("unknown-object", field);
    };
    const shape = (o: Entity): Entity => view.one("geometry", o.nativeKey) ?? stop("no-geometry", `${o.nativeKey} has no geometry you can read`);
    const position = (g: Entity) => g.properties.position as Vec;
    const doubts = (...g: Entity[]) => g.flatMap((x) => x.issues.map((i) => `${x.nativeKey}: ${i}`));
    const plan = (): PlanChecks => {
      const p = rec.plan;
      if (!p) return stop("no-plan", "a scene stores no rooms or doorways, and no plan was supplied for this revision");
      if (p.sceneDigest !== view.graph.sceneDigest || p.plan.revision !== view.graph.revision) return stop("stale-plan", "the plan was drawn for other scene content");
      if (p.plan.units === null) return stop("missing-scale", "the plan has no scale, so no distance can be read off it");
      return new PlanChecks({
        ...p,
        // The checks throw on a plan or point they cannot use, and say which ids. Those may be hidden, so only the code is passed on.
        assess: (scene, question) => { try { return p.assess(scene, question); } catch (error) { if (error instanceof CoreRefusal) return stop("plan-refused", `the geometry checks cannot use this plan or question: ${error.code}`); throw error; } },
      }, view);
    };
    /** A plan that disagrees with the scene cannot decide anything about the scene. */
    const settle = (checks: PlanChecks, claims: Claim[], assumptions: readonly string[]): Body => {
      const { shown, hidden } = checks.differences();
      if (hidden) return stop("evidence-withheld", "the answer depends on something you may not read");
      return {
        claims: shown.length ? claims.map((c) => ({ ...c, value: "unknown", statement: `Not established, because the plan and the scene disagree. The plan alone gives: ${c.statement}` })) : claims,
        contradictions: shown, uncertainty: [...assumptions, ...checks.evidence.knownDifferences.filter((d) => checks.mayNameSolid(d.id)).map((d) => `${d.id}: ${d.reason}`), "accessibility, egress, crowd behaviour and safety are not assessed"],
        invalidatedBy: ["any change to the plan the witness names by digest"],
      };
    };

    switch (q.kind) {
      case "judgement": return stop("not-assessed", `"${q.topic}" is a judgement for a qualified person; nothing here can support it`);
      case "position": {
        const o = referent(q.of, "of"), g = shape(o), p = position(g);
        return { claims: [claim(`The centre of ${label(o)} is at x ${p.x}, y ${p.y}, z ${p.z} m.`, p, [o.nativeKey], [record(g)], { unit: "m", frame: "scene-world" })], uncertainty: doubts(g) };
      }
      case "dimension": {
        const o = referent(q.of, "of"), g = shape(o), v = (g.properties.size as Record<string, number>)[q.axis]!;
        return { claims: [claim(`The ${q.axis} of ${label(o)} is ${v} m.`, v, [o.nativeKey], [record(g)], { unit: "m" })], uncertainty: [...doubts(g), "this is the object's own box, before rotation"] };
      }
      case "distance": {
        const pair = q.between.map((r, i) => referent(r, `between.${i}`)) as [Entity, Entity];
        if (pair[0] === pair[1]) return ask("anchor-is-subject", "between.1");
        if (q.measure === null) return ask("unknown-measure", "measure", ["centres", "clear-gap"]);
        const [a, b] = pair.map(shape) as [Entity, Entity], ids = pair.map((e) => e.nativeKey), evidence = [record(a), record(b)];
        if (q.measure === "centres") {
          const d = round(Math.hypot(position(a).x - position(b).x, position(a).y - position(b).y, position(a).z - position(b).z));
          return { claims: [claim(`The centres of ${label(pair[0])} and ${label(pair[1])} are ${d} m apart.`, d, ids, evidence, { unit: "m", frame: "scene-world" })], uncertainty: doubts(a, b) };
        }
        if ([a, b].some((g) => { const r = g.properties.rotation as Vec; return r.x % 360 !== 0 || r.z % 360 !== 0 || r.y % 90 !== 0; })) return stop("unsupported-geometry", "the clear gap is only worked out between boxes that are square to the scene axes");
        const [s, t] = [a, b].map((g) => { const o = outlineOf(g)!, h = (g.properties.size as { height: number }).height / 2, y = position(g).y; return { min: [Math.min(...o.map((p) => p[0])), y - h, Math.min(...o.map((p) => p[1]))], max: [Math.max(...o.map((p) => p[0])), y + h, Math.max(...o.map((p) => p[1]))] }; }) as [{ min: number[]; max: number[] }, { min: number[]; max: number[] }];
        const gap = round(Math.hypot(...[0, 1, 2].map((i) => Math.max(0, s.min[i]! - t.max[i]!, t.min[i]! - s.max[i]!))));
        return { claims: [claim(`The shortest clear distance between the boxes of ${label(pair[0])} and ${label(pair[1])} is ${gap} m.`, gap, ids, evidence, { unit: "m", frame: "scene-world" })], uncertainty: doubts(a, b) };
      }
      case "relation": {
        const o = referent(q.subject, "subject"), anchor = referent(q.anchor, "anchor");
        if (o === anchor) return ask("anchor-is-subject", "anchor");
        const [a, b] = [shape(o), shape(anchor)] as const;
        let d: Vec, words: string;
        if (typeof q.direction === "object") {
          const axis = q.direction.world, sign = axis[0] === "-" ? -1 : 1;
          d = { x: axis[1] === "x" ? sign : 0, y: axis[1] === "y" ? sign : 0, z: axis[1] === "z" ? sign : 0 }; words = `on the world ${axis} side of`;
        } else {
          // The product decides what "left" is. The one metre only makes it a complete sentence.
          const r = meaning.resolveMeaning(rec.snapshot, { kind: "offset", original: { text: "relation", locale: "en" }, subject: o.nativeKey, basis: "stated", plusMinus: null, distance: { text: "1 m", locale: "en" }, direction: q.direction, observer: q.viewpoint, anchor: anchor.nativeKey, measure: "centres" });
          if (!("meaning" in r)) throw new Ask((r as { questions: { about: string; field: string }[] }).questions.map((x) => ({ about: x.about, field: x.field === "observer" ? "viewpoint" : x.field, choices: x.field === "observer" ? ["audience", "performer", "object"] : [] })));
          d = r.meaning.world; words = `${q.direction}${q.viewpoint && ["left", "right", "front", "behind"].includes(q.direction) ? ` (as the ${q.viewpoint} has it)` : ""} of`;
        }
        const p = position(a), at = position(b), along = round((p.x - at.x) * d.x + (p.y - at.y) * d.y + (p.z - at.z) * d.z), value = Math.abs(along) <= TIE_M ? "level" : along > 0 ? "yes" : "no";
        return {
          claims: [claim(value === "level" ? `${label(o)} is level with ${label(anchor)} in that direction.` : `${label(o)} is ${value === "yes" ? "" : "not "}${words} ${label(anchor)}: its centre is ${Math.abs(along)} m to ${value === "yes" ? "that" : "the opposite"} side.`, value, [o.nativeKey, anchor.nativeKey], [record(a), record(b)], { frame: "scene-world", algorithm: typeof q.direction === "object" ? ALGORITHM : `${ALGORITHM}; ${said}` })],
          uncertainty: [...doubts(a, b), "centres are compared; the boxes may still overlap in that direction"],
        };
      }
      case "passage": {
        const checks = plan(), scene = checks.evidence.plan;
        const length = (x: { text: string; locale: string } | null | undefined, field: string) => { if (!x) return 0; const r = meaning.readLength(x); return r.ok ? r.metres : ask(r.reason, field); };
        if (q.body === null) return ask("body-width", "body.diameter");
        const diameter = length(q.body.diameter, "body.diameter"), margin = length(q.body.margin, "body.margin");
        if (!(diameter > 0) || margin < 0) return ask("body-width", "body.diameter");
        const place = (p: typeof q.from, field: string) => {
          if (!("room" in p)) return { at: checks.toPlan(p), room: checks.roomOf(checks.toPlan(p)) };
          const room = scene.rooms.find((r) => r.id.toLowerCase() === p.room.toLowerCase());
          if (!room || !view.mayName("room", room.id)) return ask("unknown-room", field);
          return { at: checks.standingPoint(room.id) ?? ask("start-point", field), room: room.id };
        };
        const from = place(q.from, "from"), to = place(q.to, "to"), between = `from ${from.room ?? "the start"} to ${to.room ?? "the end"}`;
        for (const p of [from, to]) if (p.room !== null && !view.mayName("room", p.room)) return stop("evidence-withheld", "the answer depends on something you may not read");
        const doors = scene.portals.filter((p) => p.rooms.includes(from.room ?? "") && p.rooms.includes(to.room ?? "") && from.room !== to.room);
        if (doors.some((p) => !view.mayName("opening", p.id)) && q.through === null) return stop("evidence-withheld", "the answer depends on something you may not read");
        const chosen = q.through === null ? doors : doors.filter((p) => p.id === q.through && view.mayName("opening", p.id));
        if (q.through !== null && !chosen.length) return ask("unknown-opening", "through", doors.filter((p) => view.mayName("opening", p.id)).map((p) => p.id));

        const any = checks.travel(from.at, to.at, diameter, margin), overall = clearance(any), reports = [any], claims: Claim[] = [], body = `${diameter} m wide body${margin ? ` with ${margin} m more on each side` : ""}`;
        const verdict = (a: string) => (a === "yes" ? "fits" : a === "no" ? "does not fit" : "may or may not fit");
        const assumptions = new Set(overall.assumptions);
        for (const door of chosen) {
          const only = { ...scene, portals: [door] }, report = checks.travel(from.at, to.at, diameter, margin, only), c = clearance(report), room = tightest(c.witnesses);
          reports.push(report);
          const causes = c.answer === "no" ? checks.causes(from.at, to.at, diameter, margin, only) : [];
          if (causes.some((x) => !checks.mayNameSolid(x.id))) return stop("evidence-withheld", "the answer depends on something you may not read");
          const narrow = c.witnesses.some((w) => w.kind === "portal" && w.ids.includes(door.id));
          const why = causes.length ? ` Without ${causes.map((x) => checks.label(x.id)).join(" or ")} it would fit.` : narrow ? " The opening itself is too narrow." : "";
          claims.push({ ...checks.claim(report, c, `A ${body} ${verdict(c.answer)} ${between} through ${door.id}${room === null ? "" : `; the tightest place leaves ${round(room)} m beside it`}.${why}`, [door.id]) });
          for (const x of causes) claims.push({ ...claim(`${checks.label(x.id)} is what blocks ${door.id}.`, x.id, [door.id, x.id], [...checks.cite(report, c), ...checks.cite(x.report, clearance(x.report)), ...(view.one("geometry", x.id) ? [record(view.one("geometry", x.id)!)] : [])], { frame: "scene-floor", algorithm: `${report.schema}; same check with ${x.id} left out` }) });
        }
        claims.unshift(checks.claim(any, overall, `By any way, a ${body} ${verdict(overall.answer)} ${between}.`, [from.room, to.room].filter((r) => r !== null)));
        if (!checks.mayShow(reports.flatMap((r) => r.claims))) return stop("evidence-withheld", "the answer depends on something you may not read");
        return settle(checks, claims, [...assumptions, ...reports.flatMap((r) => clearance(r).unknowns.map((u) => `${u.code}: ${u.subject} ${u.detail}`))]);
      }
      case "visibility": {
        const checks = plan(), o = referent(q.target, "target");
        if (q.eye === null) return ask("eye-point", "eye");
        const g = shape(o), p = position(g), h = (g.properties.size as { height: number }).height / 2, ring = outlineOf(g), { origin } = checks.evidence;
        const points = [[p.x, p.y, p.z] as const, ...(ring ?? []).map(([x, z]) => [x, p.y + h, z] as const)].map(([x, y, z]) => [x - origin.x, y, z - origin.z] as const);
        const report = checks.evidence.assess(checks.evidence.plan, { revision: view.graph.revision, sight: { eye: [q.eye.x - origin.x, q.eye.y, q.eye.z - origin.z], target: { id: o.nativeKey, points } } }), c = report.claims.find((x) => x.claim === "visibility")!;
        if (!checks.mayShow([c])) return stop("evidence-withheld", "the answer depends on something you may not read");
        const what = { yes: "is in plain sight", no: "is hidden", partial: "is partly hidden", unknown: "may or may not be in sight" }[c.answer], by = [...new Set(c.witnesses.flatMap((w) => w.ids))].map(checks.label).join(", ");
        const base = checks.claim(report, c, `${label(o)} ${what} from x ${q.eye.x}, y ${q.eye.y}, z ${q.eye.z}${by ? `, behind ${by}` : ""}.`, [o.nativeKey]);
        return settle(checks, [{ ...base, frame: "scene-world", evidence: [...base.evidence, record(g)] }], [...c.assumptions, `${points.length} points of its box were tested: the centre${ring ? " and the top corners" : ""}`, ...c.unknowns.map((u) => `${u.code}: ${u.subject} ${u.detail}`)]);
      }
      case "constraints": {
        const about = q.about && referent(q.about, "about"), rules = [...view.entities.values()].filter((e) => e.kind === "requirement");
        const chosen = about ? rules.filter((r) => view.from(r.ref, "constrains").some((e) => e.to === about.ref)) : rules;
        return {
          claims: chosen.map((r) => {
            const v = view.entities.get(view.to(r.ref, "evaluates")[0]?.from ?? "") ?? stop("no-evidence", `${r.nativeKey} has no evaluation you can read`), p = v.properties as { outcome: string; required: number; actual: number | null };
            return claim(`"${r.label}" is ${p.outcome}: it asks for ${p.required} m and the scene has ${p.actual === null ? "no value" : `${round(p.actual)} m`}.`, p.outcome, [r.nativeKey, ...view.from(r.ref, "constrains").map((e) => view.entities.get(e.to)!.nativeKey)], [record(r), record(v)], { algorithm: v.derivation?.method ?? ALGORITHM });
          }),
          uncertainty: chosen.length ? [] : ["no authored requirement that you can read applies; that is not the same as being allowed"],
        };
      }
      case "affected-cues": {
        const o = referent(q.by, "by", ["object", "zone"]), hits = new Map<string, { cue: Entity; why: string[]; proof: Entity[] }>();
        const hit = (cue: Entity, why: string, ...proof: Entity[]) => { const h = hits.get(cue.ref) ?? { cue, why: [], proof: [] }; h.why.push(why); h.proof.push(...proof); hits.set(cue.ref, h); };
        const at = (ref: string) => view.entities.get(ref)!;
        // The object, what hangs on it, and the lights those are.
        const things = [o, ...view.to(o.ref, "mounted-on").map((e) => at(e.from))], targets = [...things, ...things.flatMap((t) => view.to(t.ref, "is").map((e) => at(e.from)))];
        for (const t of targets) for (const track of view.to(t.ref, "targets")) for (const c of view.to(track.from, "changes")) hit(at(c.from), `${at(track.from).nativeKey} drives ${t.nativeKey}`, at(track.from));
        const zones = o.kind === "zone" ? [o] : view.to(o.ref, "contains").map((e) => at(e.from)).filter((e) => e.kind === "zone");
        for (const z of zones) for (const c of view.to(z.ref, "triggered-by-entry")) hit(at(c.from), `it starts on entry to ${z.nativeKey}${z === o ? "" : `, where ${o.nativeKey} stands`}`, z);
        const claims = [...hits.values()].sort((a, b) => compare(a.cue.nativeKey, b.cue.nativeKey)).map((h) => claim(`${label(h.cue)} depends on ${label(o)}: ${[...new Set(h.why)].join("; ")}.`, "affected", [h.cue.nativeKey, o.nativeKey], [h.cue, ...h.proof].map(record)));
        return { claims, uncertainty: [...(claims.length ? [] : [`no cue you can read refers to ${o.nativeKey}`]), "only stored references are followed; whether a cue still looks or sounds right is not checked"] };
      }
      case "hierarchy": case "surface": case "lighting": case "camera": case "asset": case "in-frame": case "cue": case "cue-state":
        return factsAbout(q, { view, snapshot: rec.snapshot, playback, referent, shape, claim, record, label, ask, stop });
      case "compare": {
        const other = openTake(q.from) ?? ask("unknown-revision", "from");
        if (other.view.graph.revision > view.graph.revision) return ask("wrong-order", "from");
        const before = other.view, delta = compareGraphs(before.graph, view.graph), seen = (ref: string) => before.entities.has(ref) || view.entities.has(ref);
        const claims: Claim[] = [];
        for (const c of delta.changed) {
          const b = before.entities.get(c.ref), a = view.entities.get(c.ref);
          // Shown only if both sides are: "it changed" about a hidden side is already a leak.
          if (!a || !b || !["object", "geometry", "zone", "route", "cue", "track", "material", "requirement", "evaluation"].includes(a.kind)) continue;
          for (const f of c.fields.filter((x) => x === "label" || x.startsWith("properties."))) {
            const key = f.replace("properties.", ""), [x, y] = f === "label" ? [b.label, a.label] : [b.properties[key] ?? null, a.properties[key] ?? null], unit = a.units[key] === "m" ? "m" as const : null;
            claims.push(claim(`${a.kind} ${a.nativeKey}: ${key} was ${JSON.stringify(x)} and is ${JSON.stringify(y)}.`, { before: x, after: y }, [a.nativeKey], [record(b), record(a)], { unit, frame: a.frame === "scene-world" || a.frame === "scene-floor" ? a.frame : "none" }));
          }
        }
        const same = (e: Entity | undefined): e is Entity => e !== undefined && e.kind !== "geometry" && (e.source.record === "scene" || e.source.record === "take") && e.kind !== "scene";
        for (const t of delta.tombstones) { const e = before.entities.get(t.ref); if (same(e) && !view.graph.entities.some((x) => x.ref === t.ref)) claims.push(claim(`${e.kind} ${label(e)} was removed.`, "removed", [e.nativeKey], [record(e)])); }
        for (const r of delta.added.filter(seen)) { const e = view.entities.get(r); if (same(e)) claims.push(claim(`${e.kind} ${label(e)} was added.`, "added", [e.nativeKey], [record(e)])); }
        const partial = [...delta.invalidated].filter((i) => before.entities.has(i.ref));
        return { claims, uncertainty: [...partial.map((i) => `the earlier result ${before.entities.get(i.ref)!.kind} ${before.entities.get(i.ref)!.nativeKey} no longer holds`), ...(claims.length ? [] : ["no difference you can read"])], invalidatedBy: [`a change to the records of revision ${before.graph.revision}`] };
      }
      case "deliverables": {
        const claims = [...view.entities.values()].filter((e) => ["package", "publication", "rehearsal"].includes(e.kind)).map((e) => {
          const take = view.from(e.ref, "derived-from", "rehearses").map((l) => view.entities.get(l.to)!).find((t) => t.kind === "take"), digest = e.properties.takeDigest ?? e.properties.snapshotDigest ?? take?.properties.snapshotDigest ?? null;
          const value = digest === null ? "unknown" : digest === view.graph.sceneDigest ? "matches" : "recheck";
          const from = e.revision === null ? "an unknown revision" : `revision ${e.revision}`;
          return claim(`${e.kind} ${e.nativeKey} was made from ${from}${value === "recheck" ? `, and revision ${view.graph.revision} has other content: check it again` : value === "matches" ? ", which has the same content as this one" : ", and its source content is not known"}.`, value, [e.nativeKey], [record(e), ...(take ? [record(take)] : [])]);
        });
        return { claims, uncertainty: [claims.length ? "a difference means the source changed, not that the deliverable is wrong" : "no deliverable you can read was supplied"] };
      }
      case "approval": {
        const t = referent(q.take, "take", ["take"]), decisions = view.to(t.ref, "approves", "requests-changes").map((e) => ({ e, d: view.entities.get(e.from)! })), standing = decisions.filter((x) => !x.d.issues.length);
        const kinds = new Set(standing.map((x) => x.e.kind)), value = kinds.size > 1 ? "conflicting" : kinds.has("approves") ? "approved" : kinds.has("requests-changes") ? "changes-requested" : "none", mark = view.to(t.ref, "marks-approved");
        const marked = mark.length && value !== "approved";
        return {
          claims: [
            claim(`Take ${t.nativeKey} has ${value === "none" ? "no standing review decision" : value === "conflicting" ? "review decisions that disagree" : `the review state ${value}`}.`, value, [t.nativeKey, ...standing.map((x) => x.d.nativeKey)], [record(t), ...standing.map((x) => record(x.d))]),
            ...(mark.length ? [claim(`The scene marks take ${t.nativeKey} as approved.`, "marked", [t.nativeKey], [record(view.entities.get(mark[0]!.from)!)])] : []),
          ],
          contradictions: [...(value === "conflicting" ? [{ ids: standing.map((x) => x.d.nativeKey), detail: standing.map((x) => `${x.d.nativeKey} ${x.e.kind === "approves" ? "approves" : "asks for changes"}`).join("; ") }] : []), ...(marked ? [{ ids: [t.nativeKey], detail: "the owner's mark says approved and the review decisions do not" }] : [])],
          uncertainty: [...decisions.filter((x) => x.d.issues.length).map((x) => `${x.d.nativeKey} does not count: ${x.d.issues.join("; ")}`), "a reviewer's name is typed by the reviewer and not verified"],
        };
      }
      case "conflicts": {
        const found = view.graph.edges.filter((e) => e.kind === "contradicts" && view.entities.has(e.from) && view.entities.has(e.to)).map((e) => ({ e, ids: [e.from, e.to].map((r) => view.entities.get(r)!) }));
        const broken = [...view.entities.values()].filter((e) => e.kind === "evaluation" && e.properties.outcome === "violated");
        return {
          claims: [...found.map(({ e, ids }) => claim(`References ${ids.map((x) => x.nativeKey).join(" and ")} disagree: ${e.issues.join("; ")}.`, "contradicts", ids.map((x) => x.nativeKey), ids.map(record), { algorithm: e.derivation?.method ?? ALGORITHM })), ...broken.map((e) => claim(`The scene breaks requirement ${e.nativeKey}.`, "violated", [e.nativeKey], [record(e)], { algorithm: e.derivation?.method ?? ALGORITHM }))],
          contradictions: found.map(({ e, ids }) => ({ ids: ids.map((x) => x.nativeKey), detail: e.issues.join("; ") })),
          uncertainty: ["neither side is preferred", ...(found.length || broken.length ? [] : ["no conflict you can read"])],
        };
      }
    }
  }

  return {
    answer(raw) {
      const parsed = requestSchema.safeParse(raw);
      if (!parsed.success) return { status: "refused", reason: "invalid-request", detail: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; ") };
      const r = parsed.data;
      type Access = Parameters<ReadAuthority["mayRead"]>[0];
      const consulted = new Set<ExperienceGraph>();
      const decisions = new Map<string, { access: Access; granted: boolean }>();
      const stale = { status: "refused", reason: "stale-evidence", detail: "the records or rights changed while answering" } as const;
      const rights: ReadAuthority = {
        mayRead(access) {
          const key = JSON.stringify(access), granted = authority.mayRead(access) === true, previous = decisions.get(key);
          if (previous && previous.granted !== granted) return stop(stale.reason, stale.detail);
          decisions.set(key, { access, granted });
          return granted;
        },
      };
      const take = (id: string) => {
        const opened = open(r.principal, r.projectId, r.sceneId, id, rights);
        if (opened) consulted.add(opened.view.graph);
        return opened;
      };
      const release = (result: Result): Result => {
        for (const { access, granted } of decisions.values()) if ((authority.mayRead(access) === true) !== granted) return stale;
        const now = workspace.current();
        return [...consulted].some((graph) => changes(graph, now).length > 0) ? stale : result;
      };
      try {
        const opened = take(r.revision.of) ?? stop("unknown-revision", "no such project, scene or revision that you can read"), { view, record: rec } = opened, g = view.graph;
        if (r.revision.number !== null && r.revision.number !== g.revision) return { status: "refused", reason: "stale-revision", detail: `you asked about revision ${r.revision.number}, and this is another one` };
        const read = "query" in r.ask ? r.ask.query : readQuestion(r.ask.text, r.ask.locale);
        if (read === null) return { status: "refused", reason: "not-understood", detail: "the question fits no known pattern; ask it as a typed query" };
        const query = querySchema.parse(read);
        const older = () => workspace.revisions.filter((x) => x.graph.projectId === g.projectId && x.graph.sceneId === g.sceneId && x.graph.revision < g.revision).sort((a, b) => b.graph.revision - a.graph.revision).flatMap((x) => { const o = take(x.graph.takeId ?? "live"); return o ? [o.view] : []; });
        const body = respond(query, view, rec, older, take);
        return release(deepFreeze({
          contract: QUERY_CONTRACT, status: "answered", query,
          source: { projectId: g.projectId, sceneId: g.sceneId, takeId: g.takeId, revision: g.revision, sceneDigest: g.sceneDigest, graphDigest: g.digest, productCommit: g.productCommit },
          claims: body.claims, contradictions: body.contradictions ?? [],
          uncertainty: [...new Set([...(body.uncertainty ?? []), "records you may not read are left out without notice"])],
          invalidatedBy: [...(g.takeId === null ? [`any scene revision after ${g.revision}`] : []), "a change of the supplied records or of anyone's rights", "another product commit", ...(body.invalidatedBy ?? [])],
        } satisfies Answer));
      } catch (error) {
        if (error instanceof Ask) return release({ status: "needs-answers", questions: error.questions });
        if (error instanceof Stop) {
          const result = { status: "refused", reason: error.reason, detail: error.message } as const;
          return consulted.size ? release(result) : result;
        }
        if (error instanceof Refusal) return { status: "refused", reason: error.code, detail: error.message };
        throw error;
      }
    },
    draftFor(answer, principal, editRequest): Exclude<Proposal, Draft> | Draft {
      const no = (code: string, message: string): Proposal => ({ status: "refused", refusal: { code, message, serverStatus: null, violations: [] } });
      if (!proposer) return no("no-proposer", "no draft editor is connected");
      if (answer.source.takeId !== null) return no("frozen-revision", "a take cannot be edited");
      let opened;
      try { opened = open(principal, answer.source.projectId, answer.source.sceneId, "live"); } catch (error) { if (error instanceof Stop) return no(error.reason, error.message); throw error; }
      if (!opened || opened.view.graph.digest !== answer.source.graphDigest) return no("stale-answer", "the scene, records or rights changed since this answer");
      // A draft reports on the whole scene, so a reader who sees part of it would learn about the rest.
      if (opened.view.partial) return no("partial-view", "a draft needs a reader who can see the whole scene");
      return proposer.propose(editRequest, opened.record.snapshot, { graph: opened.view.graph });
    },
  };
}
