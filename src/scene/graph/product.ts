/** The product code this projection relies on, loaded from the same pin as the scene contract. */
import { z } from "zod";
import type { Scene, SceneContract, SceneObject } from "../contract/index.ts";

type Parsed<T> = { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
interface Schema<T> { safeParse(value: unknown): Parsed<T> }
interface Point { x: number; z: number }
export interface ExperiencePlan {
  venue: Point[];
  zones: { id: string; name: string; kind: string; outline: Point[]; objectIds: string[]; notes: string }[];
  routes: { id: string; name: string; points: Point[]; targetWidthM: number; assumedSpeedMps: number | null; zoneIds: string[]; stopIds: string[]; beats?: { stopId: string }[] }[];
  pointsOfInterest: { id: string; name: string; position: Point; zoneId: string | null; objectId: string | null; kind: string; assumedDwellSeconds: number | null }[];
  equipment: { id: string; objectId: string; zoneId: string | null; kind: string; ratedWatts: number | null; powerSource: string }[];
}
export interface TargetRef { kind: "object" | "zone" | "stop" | "light" | "camera" | "media"; id: string }
export interface Score {
  version: number;
  ticksPerSecond?: number;
  durationTicks: number;
  tracks: { id: string; label?: string; target: TargetRef; param: string }[];
  cues: { id: string; label?: string; order: number; stopId?: string; trigger: { type: string; at?: number; after?: number; zoneId?: string }; changes: { trackId: string }[] }[];
}
export interface Reference { id: string; locator: Record<string, unknown> & { kind: string }; intent: Record<string, unknown> & { role: string }; outputIds: string[]; confidence: string; digest: string; draftRevision: number; status: string; rationale?: string }
export interface Manifest {
  source: { projectId: string; sceneId: string; takeId: string; sceneRevision: number };
  objects: { id: string; fidelity: string; assetRef: string | null }[];
  files: { path: string; writer: string; fidelity: string; bytes: number; sha256: string }[];
}
interface Material { id: string; name: string; color: string; roughness: number; metalness: number }

export interface ProductReaders {
  experienceOf(scene: Scene): ExperiencePlan | null;
  scoreSchema: Schema<Score>;
  resolveTargets(score: Score, manifest: { targets: unknown }): { dangling: { owner: string; ownerId: string; target: TargetRef }[] };
  snapshotTargets(scene: Scene): { targets: unknown };
  TICKS_PER_SECOND: number;
  assessAuthoringRules(scene: Scene): { state: string; rules: { ruleId: string; rule: string; requirement: string; objectIds: string[]; required: number; actual: number | null; unit: "m"; status: "satisfied" | "violated" | "unknown" }[] };
  paletteOf(scene: Scene): { materials: Material[] } | null;
  effectiveMaterialKey(scene: Scene, object: SceneObject): string | null;
  takesSettings(scene: Scene): { currentTakeId: string | null; approvedTakeId: string | null };
  sunPosition(input: Record<string, unknown>): { azimuth: number; elevation: number };
  northAngle(scene: Scene): number;
  referenceSchema: Schema<Reference>;
  referenceConflicts(assertions: Reference[]): { assertions: string[]; axis: string; valuesMetres: number[]; outputs: string[] }[];
  manifestSchema: Schema<Manifest>;
  replayOfflineRehearsal(plan: unknown, journal: unknown, through: number): Promise<{ takeId: string; takeDigest: string; planDigest: string; projectTick: number; held: unknown; ledger: { id: string; cue: string; projectTick: number; status: string }[]; notes: unknown[] }>;
}

export async function loadReaders(contract: SceneContract): Promise<ProductReaders> {
  const { modules } = contract;
  const [saved, score48, ticks, targets, rules, scene, takes, sun, arch, reference, publication, rehearsal] = await Promise.all([
    "shared/lens/experience/saved.ts", "shared/playback/score48.ts", "shared/playback/ticks.ts", "shared/playback/targets.ts", "shared/authoring-constraints.ts",
    "shared/scene.ts", "shared/takes.ts", "shared/lens/arch/sun.ts", "shared/lens/arch/schema.ts", "shared/brief-reference-evidence.ts",
    "shared/export/take-publication.ts", "shared/playback/offline-rehearsal.ts",
  ].map((path) => modules.load(path)));
  // The product parses a decision strictly on edit and then adds these server fields; it exports no schema for the stored form.
  const edit = (reference as { briefReferenceEdit: z.ZodObject<{ change: z.ZodDiscriminatedUnion<[z.ZodObject<{ decision: z.ZodObject }>]> }> }).briefReferenceEdit;
  const decision = edit.shape.change.options[0].shape.decision;
  const referenceSchema = decision.extend({
    digest: z.string().regex(/^[0-9a-f]{64}$/), draftRevision: z.number().int().positive(),
    status: z.enum(["suggested", "needs-review", "confirmed", "dismissed"]), rationale: z.string().optional(), previous: z.array(z.unknown()).max(4).optional(),
  }).strict();
  return {
    ...(saved as Pick<ProductReaders, "experienceOf">), ...(targets as Pick<ProductReaders, "resolveTargets" | "snapshotTargets">),
    ...(ticks as Pick<ProductReaders, "TICKS_PER_SECOND">), ...(rules as Pick<ProductReaders, "assessAuthoringRules">),
    ...(scene as Pick<ProductReaders, "paletteOf" | "effectiveMaterialKey">), ...(takes as Pick<ProductReaders, "takesSettings">),
    ...(sun as Pick<ProductReaders, "sunPosition">), ...(arch as Pick<ProductReaders, "northAngle">),
    ...(reference as Pick<ProductReaders, "referenceConflicts">), ...(rehearsal as Pick<ProductReaders, "replayOfflineRehearsal">),
    scoreSchema: (score48 as { versionedScoreSchema: Schema<Score> }).versionedScoreSchema,
    referenceSchema: referenceSchema as unknown as Schema<Reference>,
    manifestSchema: (publication as { publicationManifestSchema: Schema<Manifest> }).publicationManifestSchema,
  };
}
