/** Contract of the scene query (#25): typed questions in, claims with evidence out. Nothing here can change a scene. */
import { z } from "zod";
import type { CurrentState, ExperienceGraph, Locator } from "../graph/index.ts";

export const QUERY_CONTRACT = "scenographist-model.scene-query/v1";

const text = z.string().trim().min(1).max(200);
/** A stable id, or a name as a person says it. A name that fits more than one thing is asked about, never picked. */
export const referentSchema = z.union([z.object({ id: text }).strict(), z.object({ name: text }).strict()]);
export type Referent = z.infer<typeof referentSchema>;
export const locales = ["en", "fr", "tr", "ar"] as const;
const quantity = z.object({ text: z.string().min(1).max(140), locale: z.enum(locales) }).strict();
const finite = z.number().min(-10_000).max(10_000);
/** World metres on the floor, or a room of the plan. */
const place = z.union([z.object({ room: text }).strict(), z.object({ x: finite, z: finite, unit: z.literal("m"), frame: z.literal("scene-world") }).strict()]);
const directions = ["left", "right", "front", "behind", "upstage", "downstage", "above", "below"] as const;

export const querySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("position"), of: referentSchema }).strict(),
  z.object({ kind: z.literal("dimension"), of: referentSchema, axis: z.enum(["width", "depth", "height"]) }).strict(),
  z.object({ kind: z.literal("distance"), between: z.tuple([referentSchema, referentSchema]), measure: z.enum(["centres", "clear-gap"]).nullable() }).strict(),
  /** `viewpoint` is whose left; `world` names a scene axis instead. One of them is needed for left, right, front and behind. */
  z.object({
    kind: z.literal("relation"), subject: referentSchema, anchor: referentSchema,
    direction: z.union([z.enum(directions), z.object({ world: z.enum(["+x", "-x", "+y", "-y", "+z", "-z"]) }).strict()]),
    viewpoint: z.enum(["audience", "performer", "object"]).nullable(),
  }).strict(),
  z.object({ kind: z.literal("passage"), from: place, to: place, through: text.nullable(), body: z.object({ diameter: quantity, margin: quantity.nullable() }).strict().nullable() }).strict(),
  z.object({ kind: z.literal("visibility"), target: referentSchema, eye: z.object({ x: finite, y: finite, z: finite, unit: z.literal("m"), frame: z.literal("scene-world") }).strict().nullable() }).strict(),
  z.object({ kind: z.literal("constraints"), about: referentSchema.nullable() }).strict(),
  z.object({ kind: z.literal("affected-cues"), by: referentSchema }).strict(),
  z.object({ kind: z.literal("hierarchy"), of: referentSchema }).strict(),
  z.object({ kind: z.literal("surface"), of: referentSchema }).strict(),
  /** `aim`: where this fixture points. `lit-by`: which fixtures point at this thing. `level` asks how bright, which cannot be answered from a scene. */
  z.object({ kind: z.literal("lighting"), of: referentSchema, ask: z.enum(["aim", "lit-by", "level"]) }).strict(),
  z.object({ kind: z.literal("camera"), of: referentSchema, subject: referentSchema.nullable() }).strict(),
  z.object({ kind: z.literal("asset"), of: referentSchema }).strict(),
  z.object({ kind: z.literal("in-frame"), of: referentSchema, frame: z.union([z.enum(["z-up-m", "z-up-mm"]), z.object({ relativeTo: referentSchema, axes: z.enum(["world", "own"]).nullable() }).strict()]) }).strict(),
  z.object({ kind: z.literal("cue"), of: referentSchema }).strict(),
  z.object({ kind: z.literal("cue-state"), of: referentSchema, seconds: z.number().min(0).max(1_000_000) }).strict(),
  z.object({ kind: z.literal("compare"), from: text }).strict(),
  z.object({ kind: z.literal("deliverables") }).strict(),
  z.object({ kind: z.literal("approval"), take: referentSchema }).strict(),
  z.object({ kind: z.literal("conflicts") }).strict(),
  /** A judgement this module does not make. It has a type so that asking for one gives a clear refusal. */
  z.object({ kind: z.literal("judgement"), topic: z.string().min(1).max(100) }).strict(),
]);
export type SceneQuery = z.infer<typeof querySchema>;

export const requestSchema = z.object({
  principal: text, projectId: text, sceneId: text,
  /** `of` is "live" or a take id. `number` is the revision the asker is looking at, when they know it. */
  revision: z.object({ of: text, number: z.number().int().nonnegative().nullable() }).strict(),
  ask: z.union([z.object({ text: z.string().min(1).max(1000), locale: z.enum(locales) }).strict(), z.object({ query: querySchema }).strict()]),
}).strict();
export type SceneRequest = z.infer<typeof requestSchema>;

// ------------------------------------------------------------------- ports

/** What the reader may see, asked for every record and every named thing. Granting is another module's job. */
export interface ReadAuthority {
  mayRead(what: { readonly principal: string; readonly projectId: string; readonly sceneId: string; readonly take: string | null; readonly kind: string; readonly key: string }): boolean;
}
type P2 = readonly [number, number];
/** The parts of `RouteScene` (#24) that are read here. */
export interface PlanScene {
  readonly id: string; readonly revision: number; readonly units: "m" | "mm" | null;
  readonly rooms: readonly { readonly id: string; readonly outline: readonly P2[] }[];
  readonly solids: readonly { readonly id: string; readonly role: "wall" | "object"; readonly outline: readonly P2[]; /** null or absent: the plan does not say. */ readonly base?: number | null; readonly top?: number | null }[];
  readonly portals: readonly { readonly id: string; readonly rooms: readonly [string, string]; readonly jambs: readonly [P2, P2] }[];
  readonly routes: readonly { readonly id: string; readonly points: readonly P2[] }[];
}
export interface Witness { readonly kind: string; readonly ids: readonly string[]; readonly at: readonly number[] | null; readonly clearanceM: number | null; readonly detail: string }
export interface WitnessClaim { readonly claim: string; readonly answer: "yes" | "no" | "partial" | "unknown"; readonly witnesses: readonly Witness[]; readonly unknowns: readonly { readonly code: string; readonly subject: string; readonly detail: string }[]; readonly assumptions: readonly string[] }
export interface WitnessReport { readonly schema: string; readonly sceneRevision: number; readonly sceneSha256: string; readonly questionSha256: string; readonly claims: readonly WitnessClaim[] }
export interface WitnessQuestion {
  readonly revision: number;
  readonly travel?: { readonly from: P2; readonly to: P2; readonly footprint: { readonly diameterM: number; readonly marginM: number; readonly heightM: number | null } };
  readonly sight?: { readonly eye: readonly [number, number, number]; readonly target: { readonly id: string; readonly points: readonly (readonly [number, number, number])[] } };
}
/** The geometry checks of #24 with the plan they run on. A scene has no rooms or doorways, so the plan is separate evidence. */
export interface PlanEvidence {
  /** `assess` from #24. Method syntax, so its fuller scene type fits. */
  assess(scene: PlanScene, question: WitnessQuestion): WitnessReport;
  readonly plan: PlanScene;
  /** The scene content the plan was drawn for. */
  readonly sceneDigest: string;
  /** World metres of the plan's (0, 0). The axes are parallel. */
  readonly origin: { readonly x: number; readonly z: number };
  /** Outlines known to differ from the scene, with the reason. Any other difference makes the plan unusable. */
  readonly knownDifferences: readonly { readonly id: string; readonly reason: string }[];
}
export interface RevisionRecord { readonly graph: ExperienceGraph; readonly snapshot: unknown; readonly plan?: PlanEvidence }
export interface Workspace {
  /** Projections of the live scene and of frozen takes, all built from the same records. */
  readonly revisions: readonly RevisionRecord[];
  /** The live state, read again for every question. */
  current(): CurrentState;
}

// ----------------------------------------------------------------- answers

export type Frame = "scene-world" | "scene-floor" /** Metres or millimetres, right-handed, Z up. */ | "z-up-m" | "z-up-mm" /** The other object's own axes, from its centre. */ | "object-local" | "none";
export type Evidence =
  | { readonly kind: "record"; readonly ref: string; readonly revision: number | null; readonly locator: Locator }
  | { readonly kind: "witness"; readonly revision: number; readonly planSha256: string; readonly questionSha256: string; readonly witness: Witness; /** `at` in world metres. */ readonly worldAt: { readonly x: number; readonly y: number | null; readonly z: number } | null };
export interface Claim {
  readonly statement: string;
  /** "unknown" when it could not be established. */
  readonly value: unknown;
  readonly unit: "m" | "mm" | null;
  readonly frame: Frame;
  /** Native ids of everything the claim is about. */
  readonly ids: readonly string[];
  readonly evidence: readonly Evidence[];
  readonly algorithm: string;
}
export interface Answer {
  readonly contract: typeof QUERY_CONTRACT;
  readonly status: "answered";
  readonly query: SceneQuery;
  readonly source: { readonly projectId: string; readonly sceneId: string; readonly takeId: string | null; readonly revision: number; readonly sceneDigest: string; readonly graphDigest: string; readonly productCommit: string };
  readonly claims: readonly Claim[];
  readonly contradictions: readonly { readonly ids: readonly string[]; readonly detail: string }[];
  readonly uncertainty: readonly string[];
  readonly invalidatedBy: readonly string[];
}
export interface Question { readonly about: string; readonly field: string; /** Ids to choose from, all of them visible to the reader. */ readonly choices: readonly string[] }
export type Result =
  | Answer
  | { readonly status: "needs-answers"; readonly questions: readonly Question[] }
  | { readonly status: "refused"; readonly reason: string; readonly detail: string };
