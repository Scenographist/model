/**
 * The canonical scene contract, taken from the pinned product.
 *
 * Every accept or refuse decision below is made by product code loaded from
 * Git blobs: the Zod schemas, applyOps, validateScene and the registrations.
 * The one rule that exists only inside a private Worker method (authored CAD
 * may change only through CAD Apply) is repeated here, and loading fails if
 * its source text at the pin is no longer the text it was written from.
 */
import { z } from "zod";
import { canonical, compare, deepFreeze, digestOf, GitObjectReader, productModules, Refusal, SCENE_PACKAGES, type ProductModules } from "../../product/index.ts";
import type { BatchEnvelope, Outcome, Prediction, Scene, SceneBatch, SceneOp, SceneRefusal, Vec3, Violation } from "./types.ts";
export type * from "./types.ts";

type Parsed<T> = { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string; code: string }[] } };
interface Schema<T> { safeParse(value: unknown): Parsed<T> }
interface SceneModule {
  MAX_SCENE_BYTES: number;
  MAX_SCENE_OBJECTS: number;
  sceneSchema: Schema<Scene>;
  batchSchema: Schema<SceneBatch>;
  operationSchema: { options: { shape: { type: { value: string } } & Record<string, unknown> }[] };
  kindRegistry: Map<string, { params: z.ZodTypeAny; overlap: boolean; bounds: boolean }>;
  settingRegistry: Map<string, z.ZodTypeAny>;
  sceneRules: Map<string, unknown>;
  lockedOperationTypes: Set<string>;
  bytes(value: unknown): number;
  applyOps(scene: Scene, ops: readonly SceneOp[]): Scene;
  validateScene(scene: Scene): Violation[];
  replacementOps(current: Scene["objects"], wanted: readonly unknown[]): SceneOp[];
  objectBox(object: Pick<Scene["objects"][number], "position" | "size" | "rotation">): { min: Vec3; max: Vec3 };
  SceneValidationError: new (violations: Violation[]) => Error & { violations: Violation[] };
}
interface MountModule { assertMountsCarried(before: Scene, after: Scene, ops: readonly SceneOp[]): void; carryMounted(scene: Scene, ops: readonly SceneOp[]): SceneOp[] }

const SERVER = "worker/durable/SceneGraph.ts";
/** Source fragments the repeated server rules were written from. */
const SERVER_RULES = [
  "if (batch.baseRevision !== scene.revision)",
  '(op.type === "add" && op.object.kind === CAD_KIND) ||',
  '("id" in op && cadIds.has(op.id) && (op.type === "resize" || op.type === "set params" || op.type === "set asset"))',
  "if (!metadata) assertMountsCarried(scene, next, batch.ops);",
  "const violations = validateScene(next);",
  "sceneSchema.parse(next);",
  "MAX_SCENE_BYTES * 2",
];
const CAD_RESTRICTED = new Set(["resize", "set params", "set asset"]);
/** Operations this adapter knows the effect of. A new product operation is refused until it is added here. */
const MAPPED: Readonly<Record<string, string>> = {
  add: "objects[]", remove: "objects[]", move: "position", resize: "size", rotate: "rotation", rename: "name", reparent: "parentId",
  "set params": "params", "set status": "status", "set role": "role", "set asset": "asset", "set material": "material",
  "set notes": "notes", "set visible": "visible", "set locked": "locked", "set scene setting": "settings",
};
const UNITS = { length: "m", angle: "deg", frame: "world-y-up-right-handed" } as const;

export interface SceneContract {
  readonly productCommit: string;
  readonly limits: { readonly objects: number; readonly sceneBytes: number; readonly minOps: 1; readonly maxOps: number; readonly requestBytes: number };
  readonly registrationDigest: string;
  readonly cadKind: string;
  readonly modules: ProductModules;
  readonly product: Pick<SceneModule, "objectBox" | "replacementOps" | "lockedOperationTypes">;
  /** SHA-256 of canonical JSON: the same value SceneGraph stores as an edit preview's snapshot. */
  digest(scene: Scene): string;
  /** Schema and scene rules. The returned scene is a frozen copy. */
  readScene(raw: unknown): Outcome<Scene>;
  bind(scene: Scene, origin?: BatchEnvelope["origin"]): BatchEnvelope;
  /** Predict one batch against a copy. Never writes, never rebases. */
  dryRun(scene: Scene, envelope: unknown, batch: unknown): Outcome<Prediction>;
  /** Adds the follow-on operations the product needs when a lighting position moves. */
  carryMounted(scene: Scene, ops: readonly SceneOp[]): SceneOp[];
  compatibility(): Compatibility;
}
export interface Compatibility {
  readonly contract: "scenographist-model.scene-compatibility/v1";
  readonly productCommit: string;
  readonly registrationDigest: string;
  readonly limits: SceneContract["limits"];
  readonly units: typeof UNITS;
  readonly hierarchy: "organisational; transforms are world coordinates and are never composed";
  readonly operations: readonly { type: string; status: "mapped" | "refused"; writes: string | null; refusedWhenLocked: boolean; authoredCad: "allowed" | "cad-apply-only"; schema: string }[];
  readonly kinds: readonly { kind: string; overlap: boolean; bounds: boolean; schema: string }[];
  readonly settings: readonly { key: string; schema: string }[];
  readonly rules: readonly string[];
}

const refuse = (code: string, message: string, serverStatus: SceneRefusal["serverStatus"], violations: readonly Violation[] = []): { ok: false; refusal: SceneRefusal } =>
  ({ ok: false, refusal: { code, message, serverStatus, violations: violations.map((v) => ({ code: v.code, message: v.message, ...(v.objectIds ? { objectIds: [...v.objectIds] } : {}) })) } });
const issuesOf = (issues: { path: PropertyKey[]; message: string }[]): Violation[] => {
  const seen = new Set<string>();
  return issues.map((i) => ({ code: "schema", message: `${i.path.map(String).join(".") || "document"}: ${i.message}` }))
    .filter((v) => !seen.has(v.message) && seen.add(v.message)).sort((a, b) => compare(a.message, b.message));
};
const listed = (violations: readonly Violation[]) => {
  const head = violations.slice(0, 3).map((v) => v.message).join("; ");
  return violations.length > 3 ? `${head}; and ${violations.length - 3} more` : head;
};
const shapeDigest = (schema: unknown) => digestOf(z.toJSONSchema(schema as z.ZodTypeAny, { unrepresentable: "any", io: "input" }));

const envelopeSchema = z.object({
  contract: z.literal("scenographist-model.batch-envelope/v1"),
  sceneId: z.string().min(1), projectId: z.string().min(1),
  baseRevision: z.number().int().nonnegative(),
  sceneDigest: z.string().regex(/^[0-9a-f]{64}$/), registrationDigest: z.string().regex(/^[0-9a-f]{64}$/),
  productCommit: z.string().regex(/^[0-9a-f]{40}$/),
  origin: z.enum(["drawn", "model-proposed"]),
  units: z.object({ length: z.literal("m"), angle: z.literal("deg"), frame: z.literal("world-y-up-right-handed") }).strict(),
}).strict();

export async function loadSceneContract(reader: GitObjectReader): Promise<SceneContract> {
  const server = reader.text(SERVER);
  const missing = SERVER_RULES.filter((s) => !server.includes(s));
  if (missing.length) throw new Refusal("server-rule-drift", `${SERVER} no longer contains: ${missing[0]}`, { missing });
  const modules = productModules(reader, SCENE_PACKAGES);
  await modules.load("shared/registrations.ts");
  const p = await modules.load<SceneModule>("shared/scene.ts");
  const mounts = await modules.load<MountModule>("shared/lens/stage/mounting.ts");
  const { CAD_KIND } = await modules.load<{ CAD_KIND: string }>("shared/native-cad/saved.ts");

  const kinds = [...p.kindRegistry].map(([kind, d]) => ({ kind, overlap: d.overlap, bounds: d.bounds, schema: shapeDigest(d.params) }));
  const settings = [...p.settingRegistry].map(([key, s]) => ({ key, schema: shapeDigest(s) }));
  const rules = [...p.sceneRules.keys()];
  const operations = p.operationSchema.options.map((option) => {
    const type = option.shape.type.value;
    const mapped = Object.hasOwn(MAPPED, type);
    return {
      type, status: mapped ? "mapped" as const : "refused" as const, writes: MAPPED[type] ?? null,
      refusedWhenLocked: p.lockedOperationTypes.has(type), authoredCad: type === "add" || CAD_RESTRICTED.has(type) ? "cad-apply-only" as const : "allowed" as const,
      schema: shapeDigest(option),
    };
  });
  // Registration order is part of the digest: it decides which kinds a document may use.
  const registrationDigest = digestOf({ kinds, settings, rules, operations });
  const limits = { objects: p.MAX_SCENE_OBJECTS, sceneBytes: p.MAX_SCENE_BYTES, minOps: 1, maxOps: p.MAX_SCENE_OBJECTS * 2, requestBytes: p.MAX_SCENE_BYTES * 2 } as const;
  const known = new Set(operations.filter((o) => o.status === "mapped").map((o) => o.type));
  const digest = (scene: Scene) => digestOf(scene);

  const checked = (scene: Scene): Outcome<Scene> => {
    const violations = p.validateScene(scene);
    return violations.length ? refuse(violations[0]!.code, listed(violations), 422, violations) : { ok: true, value: scene };
  };
  const readScene = (raw: unknown): Outcome<Scene> => {
    let copy: unknown;
    try {
      copy = JSON.parse(canonical(raw));
    } catch {
      return refuse("not-json", "the scene holds a value JSON cannot represent", 400);
    }
    const parsed = p.sceneSchema.safeParse(copy);
    if (!parsed.success) { const v = issuesOf(parsed.error.issues); return refuse("invalid-scene", listed(v), 400, v); }
    const result = checked(parsed.data);
    return result.ok ? { ok: true, value: deepFreeze(result.value) } : result;
  };

  return {
    productCommit: reader.commit, limits, registrationDigest, cadKind: CAD_KIND, modules,
    product: { objectBox: p.objectBox, replacementOps: p.replacementOps, lockedOperationTypes: p.lockedOperationTypes },
    digest, readScene,
    bind: (scene, origin = "model-proposed") => ({
      contract: "scenographist-model.batch-envelope/v1", sceneId: scene.id, projectId: scene.projectId, baseRevision: scene.revision,
      sceneDigest: digest(scene), registrationDigest, productCommit: reader.commit, origin, units: UNITS,
    }),
    carryMounted: (scene, ops) => mounts.carryMounted(scene, ops),
    dryRun(input, rawEnvelope, rawBatch) {
      const read = readScene(input);
      if (!read.ok) return read;
      const scene = read.value;
      const units = (rawEnvelope as { units?: unknown } | null)?.units;
      if (units === undefined || canonical(units) !== canonical(UNITS))
        return refuse("invalid-units", "a batch must declare metres, degrees and the right-handed Y-up world frame", null);
      const envelope = envelopeSchema.safeParse(rawEnvelope);
      if (!envelope.success) { const v = issuesOf(envelope.error.issues); return refuse("invalid-envelope", listed(v), null, v); }
      const e = envelope.data;
      if (e.productCommit !== reader.commit || e.registrationDigest !== registrationDigest)
        return refuse("registration-mismatch", "the batch was written against other scene registrations", null);
      if (e.sceneId !== scene.id || e.projectId !== scene.projectId) return refuse("scene-mismatch", "the batch names another scene or project", null);
      let batchCopy: unknown;
      try {
        batchCopy = JSON.parse(canonical(rawBatch));
      } catch {
        return refuse("not-json", "the batch holds a value JSON cannot represent", 400);
      }
      if (p.bytes(batchCopy) > limits.requestBytes) return refuse("batch-too-large", "Operation batch too large", 413);
      const count = (batchCopy as { ops?: unknown[] } | null)?.ops?.length;
      if (count !== undefined && (count < limits.minOps || count > limits.maxOps))
        return refuse("batch-operation-count", `a batch holds ${limits.minOps} to ${limits.maxOps} operations, got ${count}`, 400);
      const batch = p.batchSchema.safeParse(batchCopy);
      if (!batch.success) { const v = issuesOf(batch.error.issues); return refuse("invalid-batch", listed(v), 400, v); }
      const { ops, baseRevision } = batch.data;
      const unmapped = ops.find((op) => !known.has(op.type));
      if (unmapped) return refuse("unmapped-operation", `this adapter does not support ${unmapped.type}`, null);
      if (baseRevision !== scene.revision || e.baseRevision !== scene.revision)
        return refuse("stale-revision", `the batch is based on revision ${baseRevision !== scene.revision ? baseRevision : e.baseRevision}; the scene is at revision ${scene.revision}`, 409);
      const before = digest(scene);
      if (e.sceneDigest !== before) return refuse("snapshot-mismatch", "the scene has the same revision number but different content", null);
      const cad = new Set(scene.objects.filter((o) => o.kind === CAD_KIND).map((o) => o.id));
      const forbidden = ops.find((op) => (op.type === "add" && (op.object as { kind?: string }).kind === CAD_KIND) || (cad.has(op.id as string) && CAD_RESTRICTED.has(op.type)));
      if (forbidden) return refuse("cad-apply-required", "Use CAD Apply to edit an authored CAD recipe or its geometry", 409);
      let next: Scene;
      try {
        next = p.applyOps(scene, ops);
        mounts.assertMountsCarried(scene, next, ops);
      } catch (error) {
        if (error instanceof p.SceneValidationError) return refuse(error.violations[0]?.code ?? "invalid-operation", error.message, 422, error.violations);
        const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
        const v = issues ? issuesOf(issues) : [];
        return refuse("invalid-operation", v.length ? listed(v) : (error as Error).message, 400, v);
      }
      const predicted = JSON.parse(canonical({ ...next, revision: scene.revision + 1 })) as Scene;
      const valid = checked(predicted);
      if (!valid.ok) return valid;
      const shape = p.sceneSchema.safeParse(predicted);
      if (!shape.success) { const v = issuesOf(shape.error.issues); return refuse("invalid-scene", listed(v), 400, v); }
      // In the schema's key order, like readScene: the product's replacementOps compares values as JSON text.
      const final = deepFreeze(structuredClone(shape.data));
      return {
        ok: true,
        value: {
          status: "predicted", baseRevision: scene.revision, predictedRevision: final.revision, before, after: digest(final), scene: final,
          notEvaluated: [
            "whether the live scene is still at this revision",
            "scene ownership and asset ownership",
            "provenance: the server marks model-proposed and asset-backed objects 'visual only'",
            "the provider's ground offset of a world, which only the generation pipeline may set",
          ],
        },
      };
    },
    compatibility: () => ({
      contract: "scenographist-model.scene-compatibility/v1", productCommit: reader.commit, registrationDigest, limits, units: UNITS,
      hierarchy: "organisational; transforms are world coordinates and are never composed",
      operations, kinds, settings, rules,
    }),
  };
}
