/**
 * Draft scene edits (#22): interpret, try on a copy, explain, hand over.
 *
 * A draft is never sent anywhere. The product's validators decide what is
 * legal; this file adds what they do not check: that the words had units and a
 * point of view, that only the fields named in the request change, that locks
 * are not lifted on the way, and whether the edit can be undone.
 */
import { z } from "zod";
import { canonical, compare, deepFreeze, digestOf } from "../../product/index.ts";
import type { BatchEnvelope, Scene, SceneBatch, SceneContract, SceneObject, SceneOp, SceneRefusal } from "../contract/index.ts";
import { readGraph, type ExperienceGraph } from "../graph/index.ts";

export const REQUEST_CONTRACT = "scenographist-model.edit-request/v1";
export const PROPOSAL_CONTRACT = "scenographist-model.edit-proposal/v1";

const id = z.string().min(1).max(100);
const action = z.discriminatedUnion("kind", [
  /** Move, in the designer's words. Read by the product's `resolveMeaning`. */
  z.object({ kind: z.literal("move"), instruction: z.record(z.string(), z.unknown()) }).strict(),
  z.object({
    kind: z.literal("resize"), target: id, axis: z.enum(["width", "depth", "height"]), mode: z.enum(["absolute", "delta"]),
    quantity: z.object({ text: z.string().min(1).max(140), locale: z.enum(["en", "fr", "tr", "ar"]), evidence: z.enum(["designer-supplied", "reference-estimate"]) }).strict(),
  }).strict(),
  z.object({ kind: z.literal("rename"), target: id, name: z.string() }).strict(),
  z.object({ kind: z.literal("reparent"), target: id, parentId: id.nullable() }).strict(),
  /** Any other product operation. Numbers in it are only accepted with their units stated. */
  z.object({ kind: z.literal("operation"), op: z.object({ type: z.string() }).loose(), units: z.object({ length: z.literal("m"), angle: z.literal("deg") }).strict().nullable() }).strict(),
]);
const requestSchema = z.object({
  contract: z.literal(REQUEST_CONTRACT),
  sceneId: id, projectId: id, baseRevision: z.number().int().nonnegative(), sceneDigest: z.string().regex(/^[0-9a-f]{64}$/),
  /** The person's words. Kept, never parsed. */
  intent: z.string().min(1).max(2000),
  /** Everything that may differ afterwards: object id to fields, or `*` to add or remove it. Settings are `setting:<key>`. */
  mayChange: z.record(z.string(), z.array(z.string()).min(1)),
  body: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("edit"), actions: z.array(action).min(1).max(1000), openQuestions: z.array(z.string().min(1).max(300)).max(20) }).strict(),
    z.object({ kind: z.literal("abstain"), reason: z.string().min(1).max(1000) }).strict(),
  ]),
}).strict();
export type EditRequest = z.infer<typeof requestSchema>;

/** Who may propose what. Granting is another module's job; the answer is read again at handoff. */
export interface ProposalAuthority {
  mayPropose(target: { readonly projectId: string; readonly sceneId: string; readonly objectIds: readonly string[] }): { readonly allowed: boolean; readonly reference: string | null };
}

export interface Change { readonly target: string; readonly field: string; readonly before: unknown; readonly after: unknown; readonly unit: "m" | "deg" | null }
export interface Box { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] }
export interface GeometryEffect {
  readonly objectId: string; readonly boxBefore: Box | null; readonly boxAfter: Box | null;
  /** World-aligned boxes that overlap now and did not before. An overlap is something to look at, not a collision. */
  readonly newBoxOverlaps: readonly string[];
  readonly leavesSceneBounds: boolean;
}
export interface RuleEffect { readonly ruleId: string; readonly requirement: string; readonly before: string; readonly after: string; readonly required: number; readonly actual: number | null; readonly unit: "m" }
export type Compensation =
  | { readonly status: "verified"; readonly batch: SceneBatch; /** The inverse fits only this content. */ readonly validFor: { readonly revision: number; readonly sceneDigest: string }; readonly restores: "all content except the revision number"; readonly reordersObjects: boolean }
  | { readonly status: "unsupported"; readonly reason: string };
export interface Draft {
  readonly contract: typeof PROPOSAL_CONTRACT;
  readonly status: "draft";
  /** Always false: only the product's SceneGraph can commit a revision. */
  readonly committed: false;
  readonly request: EditRequest;
  readonly rights: string;
  /** The product's own batch shape, unchanged. Everything else stays beside it. */
  readonly batch: SceneBatch;
  readonly envelope: BatchEnvelope;
  readonly predicted: { readonly revision: number; readonly sceneDigest: string };
  readonly changes: readonly Change[];
  /** Changes the product requires along with the request: fixtures that hang on a moved position. */
  readonly collateral: readonly Change[];
  readonly protected: { readonly lockedObjects: readonly string[]; /** Digest of everything that may not change. Equal before and after. */ readonly unchangedDigest: string };
  readonly geometry: readonly GeometryEffect[];
  readonly rules: readonly RuleEffect[];
  /** Records that point at a changed object, from the experience graph when one was given. */
  readonly dependents: readonly { readonly relation: string; readonly from: string; readonly to: string }[] | null;
  readonly unresolved: readonly string[];
  readonly compensation: Compensation;
  readonly notEvaluated: readonly string[];
  readonly digest: string;
}
export type Proposal =
  | Draft
  | { readonly status: "abstained"; readonly reason: string }
  /** The words can be read more than one way. Nothing was assumed. */
  | { readonly status: "needs-answers"; readonly questions: readonly { readonly action: number; readonly about: string; readonly field: string | null }[] }
  | { readonly status: "refused"; readonly refusal: SceneRefusal };

interface Vec { x: number; y: number; z: number }
interface Tools {
  resolveMeaning(scene: Scene, input: unknown): { state: "clarify"; questions: { about: string; field: string }[] } | { state: "confirm"; meaning: { to: Vec } } | { state: "blocked"; meaning: unknown; reasons: string[] } | { state: "ready"; ops: SceneOp[] };
  workspacePlan(scene: Scene, action: unknown): { state: "clarify"; reason: string } | { state: "blocked"; violations: { code: string; message: string; objectIds?: string[] }[] } | { state: "ready"; op: SceneOp };
  assessAuthoringRules(scene: Scene): { rules: { ruleId: string; requirement: string; status: string; required: number; actual: number | null }[] };
}
export interface Proposer {
  propose(rawRequest: unknown, snapshot: unknown, options?: { readonly graph?: ExperienceGraph }): Proposal;
  /** Everything again, against the scene as it is now. Only a draft that passes may be shown to a person as current. */
  revalidate(draft: Draft, liveSnapshot: unknown): { readonly status: "ready-for-review"; readonly draftDigest: string; readonly rights: string } | { readonly status: "refused"; readonly refusal: SceneRefusal };
}

/** Operations whose numbers mean nothing without a unit. */
const SPATIAL = new Set(["add", "move", "resize", "rotate", "set params", "set scene setting"]);
const FIELD_UNITS: Readonly<Record<string, "m" | "deg">> = { position: "m", size: "m", rotation: "deg" };
const refuse = (code: string, message: string, serverStatus: SceneRefusal["serverStatus"] = null, objectIds: readonly string[] = []) =>
  ({ status: "refused", refusal: { code, message, serverStatus, violations: objectIds.length ? [{ code, message, objectIds: [...objectIds] }] : [] } }) as const;
const same = (a: unknown, b: unknown) => canonical(a ?? null) === canonical(b ?? null);

/** Every field that differs, by id and never by position in the list. */
export function sceneChanges(before: Scene, after: Scene): Change[] {
  const out: Change[] = [], a = new Map(before.objects.map((o) => [o.id, o])), b = new Map(after.objects.map((o) => [o.id, o]));
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort(compare)) {
    const x = a.get(key), y = b.get(key);
    if (!x || !y) { out.push({ target: key, field: "*", before: x ?? null, after: y ?? null, unit: null }); continue; }
    for (const field of Object.keys({ ...x, ...y }).sort(compare) as (keyof SceneObject)[])
      if (!same(x[field], y[field])) out.push({ target: key, field, before: x[field], after: y[field], unit: FIELD_UNITS[field] ?? null });
  }
  for (const key of [...new Set([...Object.keys(before.settings), ...Object.keys(after.settings)])].sort(compare))
    if (Object.hasOwn(before.settings, key) !== Object.hasOwn(after.settings, key) || !same(before.settings[key], after.settings[key]))
      out.push({ target: `setting:${key}`, field: "*", before: before.settings[key] ?? null, after: after.settings[key] ?? null, unit: null });
  for (const field of ["id", "projectId", "title", "discipline", "bounds"] as const) if (!same(before[field], after[field])) out.push({ target: "scene", field, before: before[field], after: after[field], unit: null });
  return out;
}
/** A document with the listed fields taken out. */
function without(scene: Scene, changes: readonly Change[]): unknown {
  const gone = new Set(changes.map((c) => `${c.target}\0${c.field}`));
  return {
    ...scene, revision: null, settings: Object.fromEntries(Object.entries(scene.settings).filter(([k]) => !gone.has(`setting:${k}\0*`))),
    objects: scene.objects.filter((o) => !gone.has(`${o.id}\0*`)).map((o) => Object.fromEntries(Object.entries(o).filter(([k]) => !gone.has(`${o.id}\0${k}`)))).sort((a, b) => compare(String(a.id), String(b.id))),
  };
}

export async function openProposer(contract: SceneContract, authority: ProposalAuthority): Promise<Proposer> {
  const [meaning, workspace, rules] = await Promise.all(["shared/spatial-meaning.ts", "shared/workspace-edit.ts", "shared/authoring-constraints.ts"].map((p) => contract.modules.load<Tools>(p)));
  const tools: Tools = { resolveMeaning: meaning!.resolveMeaning, workspacePlan: workspace!.workspacePlan, assessAuthoringRules: rules!.assessAuthoringRules };
  const { objectBox, replacementOps } = contract.product;

  const boxOf = (o: SceneObject | undefined): Box | null => {
    if (!o) return null;
    const b = objectBox(o);
    return { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] };
  };
  const overlap = (a: Box, b: Box) => a.min.every((v, i) => v < b.max[i]! - 1e-9 && b.min[i]! < a.max[i]! - 1e-9);

  /** Actions are read against the scene the person was looking at, not against each other's results. */
  function interpret(scene: Scene, actions: readonly z.infer<typeof action>[]): { ops: SceneOp[] } | Exclude<Proposal, Draft> {
    const ops: SceneOp[] = [], questions: { action: number; about: string; field: string | null }[] = [];
    for (const [i, a] of actions.entries()) {
      const known = (target: string) => scene.objects.some((o) => o.id === target);
      if (a.kind === "move") {
        const r = tools.resolveMeaning(scene, a.instruction);
        if (r.state === "clarify") questions.push(...r.questions.map((q) => ({ action: i, about: q.about, field: q.field })));
        else if (r.state === "confirm") questions.push({ action: i, about: "estimated-length", field: "basis" });
        // A blocked move goes on, so the product states its own code and object ids for it.
        else ops.push(...(r.state === "ready" ? r.ops : [{ type: "move", id: (a.instruction as { subject: string }).subject, position: (r.meaning as { to: Vec }).to }]));
      } else if (a.kind === "resize") {
        const r = tools.workspacePlan(scene, a);
        if (r.state === "clarify") questions.push({ action: i, about: r.reason, field: "quantity" });
        else if (r.state === "blocked") return { status: "refused", refusal: { code: r.violations[0]?.code ?? "invalid-operation", message: r.violations.map((v) => v.message).join("; "), serverStatus: 422, violations: r.violations } };
        else ops.push(r.op);
      } else if (a.kind === "rename" || a.kind === "reparent") {
        if (!known(a.target)) questions.push({ action: i, about: "unknown-object", field: "target" });
        else ops.push(a.kind === "rename" ? { type: "rename", id: a.target, name: a.name } : { type: "reparent", id: a.target, parentId: a.parentId });
      } else if (SPATIAL.has(a.op.type) && a.units === null) questions.push({ action: i, about: "missing-unit", field: "units" });
      else ops.push(a.op as SceneOp);
    }
    if (questions.length) return { status: "needs-answers", questions };
    const written = new Map<string, number>();
    for (const [i, op] of ops.entries()) {
      const key = `${String(op.id ?? op.key ?? (op.object as { id?: unknown } | undefined)?.id)}\0${op.type}`;
      if (written.has(key)) return refuse("conflicting-actions", `actions ${written.get(key)} and ${i} both ${op.type} the same target`);
      written.set(key, i);
    }
    // "Next to the bar" means something else once the bar moves in the same request.
    const moved = new Set(ops.filter((o) => o.type === "move" || o.type === "resize" || o.type === "rotate").map((o) => o.id));
    for (const [i, a] of actions.entries()) {
      const anchor = a.kind === "move" ? (a.instruction as { anchor?: unknown }).anchor : null;
      if (typeof anchor === "string" && moved.has(anchor)) questions.push({ action: i, about: "the object it is measured from also changes in this request", field: "anchor" });
    }
    return questions.length ? { status: "needs-answers", questions } : { ops };
  }

  function compensate(before: Scene, after: Scene): Compensation {
    let ops: SceneOp[];
    try {
      ops = replacementOps(after.objects, before.objects.map(({ provenance: _, ...o }) => o));
    } catch (error) { return { status: "unsupported", reason: (error as Error).message }; }
    for (const c of sceneChanges(before, after).filter((x) => x.target.startsWith("setting:"))) {
      const key = c.target.slice(8);
      if (!Object.hasOwn(before.settings, key)) return { status: "unsupported", reason: `the edit creates the setting ${key}, and no operation removes a setting` };
      ops.push({ type: "set scene setting", key, value: before.settings[key] });
    }
    if (!ops.length) return { status: "unsupported", reason: "nothing to undo" };
    const batch = { baseRevision: after.revision, ops }, back = contract.dryRun(after, contract.bind(after), batch);
    if (!back.ok) return { status: "unsupported", reason: `the product refuses the inverse: ${back.refusal.message}` };
    const rest = sceneChanges(before, back.value.scene);
    if (rest.length) return { status: "unsupported", reason: `the inverse does not restore ${rest.slice(0, 5).map((c) => `${c.target}.${c.field}`).join(", ")}` };
    return {
      status: "verified", batch, validFor: { revision: after.revision, sceneDigest: contract.digest(after) }, restores: "all content except the revision number",
      reordersObjects: !same(before.objects.map((o) => o.id), back.value.scene.objects.map((o) => o.id)),
    };
  }

  function propose(rawRequest: unknown, snapshot: unknown, { graph }: { readonly graph?: ExperienceGraph } = {}): Proposal {
    const parsed = requestSchema.safeParse(rawRequest);
    if (!parsed.success) return refuse("invalid-request", parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; "));
    const request = parsed.data, read = contract.readScene(snapshot);
    if (!read.ok) return { status: "refused", refusal: read.refusal };
    const scene = read.value;
    if (request.sceneId !== scene.id || request.projectId !== scene.projectId) return refuse("scene-mismatch", "the request names another scene or project");
    if (request.baseRevision !== scene.revision) return refuse("stale-revision", `the request is based on revision ${request.baseRevision}; the scene is at revision ${scene.revision}`, 409);
    if (request.sceneDigest !== contract.digest(scene)) return refuse("snapshot-mismatch", "the scene has the same revision number but different content");
    if (request.body.kind === "abstain") return { status: "abstained", reason: request.body.reason };

    const interpreted = interpret(scene, request.body.actions);
    if (!("ops" in interpreted)) return interpreted;
    const { ops } = interpreted;
    const lifts = ops.find((op) => (op.type === "set locked" && op.locked === false) || (op.type === "set scene setting" && op.key === "blockout" && (scene.settings.blockout as { structureLocked?: boolean } | undefined)?.structureLocked === true && (op.value as { structureLocked?: boolean } | null)?.structureLocked !== true));
    const carried = contract.carryMounted(scene, ops), extra = carried.length > ops.length;
    const opTargets = [...new Set(carried.map((op) => op.id ?? (op.object as { id?: unknown } | undefined)?.id).filter((x) => typeof x === "string"))].sort(compare);
    const permitted = (objectIds: readonly string[]) => authority.mayPropose({ projectId: scene.projectId, sceneId: scene.id, objectIds });
    const initial = permitted(opTargets);
    if (initial.allowed !== true || !initial.reference) return refuse("not-permitted", "no right to propose changes to these objects");
    if (lifts) return refuse("lock-change", "a proposal may not lift a lock; a person decides that first", null, typeof lifts.id === "string" ? [lifts.id] : []);

    // Product operations attach their mounted fixtures before the authorised batch is tried on a copy.
    const batch = { baseRevision: scene.revision, ops: carried }, result = contract.dryRun(scene, contract.bind(scene), batch);
    if (!result.ok) return { status: "refused", refusal: result.refusal };
    const after = result.value.scene, all = sceneChanges(scene, after);
    if (!all.length) return refuse("no-change", "the scene already is as requested");
    const objectIds = new Set([...scene.objects, ...after.objects].map((o) => o.id));
    const changedObjects = all.filter((c) => objectIds.has(c.target)).map((c) => c.target);
    const rights = permitted([...new Set([...opTargets, ...changedObjects])].sort(compare));
    if (rights.allowed !== true || !rights.reference) return refuse("not-permitted", "no right to propose changes to these objects");

    const allowed = (c: Change) => request.mayChange[c.target]?.some((f) => f === "*" || f === c.field) ?? false;
    const added = extra ? new Set(carried.filter((op) => !ops.includes(op)).map((op) => op.id)) : new Set();
    const changes = all.filter(allowed), collateral = all.filter((c) => !allowed(c) && added.has(c.target));
    const unintended = all.filter((c) => !allowed(c) && !added.has(c.target));
    if (unintended.length) return refuse("unintended-change", `the edit would also change ${unintended.slice(0, 5).map((c) => `${c.target}.${c.field}`).join(", ")}`, null, [...new Set(unintended.map((c) => c.target))]);
    const unmet = Object.entries(request.mayChange).flatMap(([t, fields]) => (all.some((c) => c.target === t) ? [] : [`${t} (${fields.join(", ")}) was named but does not change`]));
    const unchangedDigest = digestOf(without(scene, all));
    if (unchangedDigest !== digestOf(without(after, all))) return refuse("unintended-change", "content outside the listed changes differs");

    const old = new Map(scene.objects.map((o) => [o.id, o])), now = new Map(after.objects.map((o) => [o.id, o]));
    const touched = [...new Set(all.filter((c) => c.field === "*" ? !c.target.startsWith("setting:") : c.unit !== null || c.field === "params").map((c) => c.target))].filter((t) => old.has(t) || now.has(t));
    const geometry = touched.map((objectId): GeometryEffect => {
      const a = boxOf(old.get(objectId)), b = boxOf(now.get(objectId));
      const hits = (scene: Scene, box: Box | null) => new Set(box ? scene.objects.filter((o) => o.id !== objectId && overlap(box, boxOf(o)!)).map((o) => o.id) : []);
      const earlier = hits(scene, a), { width, depth, height } = after.bounds;
      return {
        objectId, boxBefore: a, boxAfter: b, newBoxOverlaps: [...hits(after, b)].filter((x) => !earlier.has(x)).sort(compare),
        leavesSceneBounds: b !== null && (b.min[0] < -width / 2 - 1e-9 || b.max[0] > width / 2 + 1e-9 || b.min[2] < -depth / 2 - 1e-9 || b.max[2] > depth / 2 + 1e-9 || b.min[1] < -1e-9 || b.max[1] > height + 1e-9),
      };
    });
    const was = new Map(tools.assessAuthoringRules(scene).rules.map((r) => [r.ruleId, r.status]));
    const ruleEffects = tools.assessAuthoringRules(after).rules.map((r): RuleEffect => ({ ruleId: r.ruleId, requirement: r.requirement, before: was.get(r.ruleId) ?? "absent", after: r.status, required: r.required, actual: r.actual, unit: "m" }));

    let dependents: Draft["dependents"] = null;
    if (graph) {
      const g = readGraph(graph);
      if (g.sceneId !== scene.id || g.projectId !== scene.projectId || g.sceneDigest !== contract.digest(scene)) return refuse("stale-graph", "the experience graph describes another revision");
      const refs = new Set(g.entities.filter((e) => ["object", "geometry", "light"].includes(e.kind) && all.some((c) => c.target === e.nativeKey)).map((e) => e.ref));
      dependents = g.edges.filter((e) => refs.has(e.to) && !refs.has(e.from) && e.kind !== "child-of").map((e) => ({ relation: e.kind, from: e.from, to: e.to }));
    }
    const movedParents = new Set(all.filter((c) => c.field === "position" || c.field === "rotation").map((c) => c.target));
    const left = scene.objects.filter((o) => o.parentId !== null && movedParents.has(o.parentId) && !movedParents.has(o.id) && now.has(o.id)).map((o) => o.id);
    const unresolved = [
      ...request.body.openQuestions.map((q) => `asked by the proposer: ${q}`), ...unmet,
      ...(left.length ? [`children do not follow a moved parent: ${left.slice(0, 10).join(", ")} stay where they are`] : []),
      ...(collateral.length ? [`moves ${[...new Set(collateral.map((c) => c.target))].length} mounted fixture(s) along with their position`] : []),
      ...geometry.filter((g) => g.newBoxOverlaps.length).map((g) => `${g.objectId} now overlaps the box of ${g.newBoxOverlaps.join(", ")}`),
      ...geometry.filter((g) => [old.get(g.objectId), now.get(g.objectId)].some((o) => o?.provenance === "visual only")).map((g) => `${g.objectId} is visual only: its box is not a measurement`),
      ...(graph ? [] : ["no experience graph was given, so cues, routes and exports that use these objects were not listed"]),
    ];
    const body = {
      contract: PROPOSAL_CONTRACT, status: "draft", committed: false, request, rights: rights.reference,
      batch, envelope: contract.bind(scene), predicted: { revision: result.value.predictedRevision, sceneDigest: result.value.after },
      changes, collateral, protected: { lockedObjects: scene.objects.filter((o) => o.locked).map((o) => o.id).sort(compare), unchangedDigest },
      geometry, rules: ruleEffects, dependents, unresolved, compensation: compensate(scene, after),
      notEvaluated: [...result.value.notEvaluated, "clearance, structure, safety, accessibility and design intent"],
    } as const;
    const plain = JSON.parse(canonical(body)) as Omit<Draft, "digest">;
    return deepFreeze({ ...plain, digest: digestOf(plain) });
  }

  return {
    propose,
    revalidate(draft, liveSnapshot) {
      const { digest, ...body } = draft;
      if (digestOf(body) !== digest) return refuse("proposal-altered", "the draft was changed after it was made");
      const again = propose(draft.request, liveSnapshot);
      if (again.status === "refused") return again;
      if (again.status !== "draft") return refuse("proposal-altered", "the request no longer gives a draft");
      // The batch is what a person would send, so it has to be the one this request gives today.
      if (!same(again.batch, draft.batch) || !same(again.envelope, draft.envelope) || !same(again.predicted, draft.predicted) || !same(again.compensation, draft.compensation)) return refuse("proposal-altered", "the request now gives another result");
      return { status: "ready-for-review", draftDigest: digest, rights: again.rights };
    },
  };
}
