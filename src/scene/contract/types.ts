/**
 * Read-only views of the product's scene document. The product's Zod schemas
 * are the only definition; these types exist so TypeScript can read what
 * those schemas accepted, and nothing here can validate or write a scene.
 */
export interface Vec3 { readonly x: number; readonly y: number; readonly z: number }
export interface Size { readonly width: number; readonly depth: number; readonly height: number }
export interface SceneObject {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly group: string;
  readonly role: string;
  readonly kind: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** World metres, box centre. A parent never transforms its children. */
  readonly position: Vec3;
  /** Metres. */
  readonly size: Size;
  /** Degrees, applied X then Y then Z. */
  readonly rotation: Vec3;
  readonly status: string;
  readonly asset: string | null;
  readonly material: string | null;
  readonly notes: string | null;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly provenance: "exact" | "visual only";
}
export interface Scene {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly discipline: string;
  readonly bounds: Size;
  readonly revision: number;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly objects: readonly SceneObject[];
}
export type SceneOp = { readonly type: string } & Readonly<Record<string, unknown>>;
export interface SceneBatch { readonly baseRevision: number; readonly ops: readonly SceneOp[] }
export interface Violation { readonly code: string; readonly message: string; readonly objectIds?: readonly string[] }

/** What a batch is bound to. Kept beside the batch, because the product refuses unknown batch fields. */
export interface BatchEnvelope {
  readonly contract: "scenographist-model.batch-envelope/v1";
  readonly sceneId: string;
  readonly projectId: string;
  readonly baseRevision: number;
  readonly sceneDigest: string;
  /** Digest of the kinds, settings and rules the batch was written against. */
  readonly registrationDigest: string;
  readonly productCommit: string;
  readonly origin: "drawn" | "model-proposed";
  readonly units: { readonly length: "m"; readonly angle: "deg"; readonly frame: "world-y-up-right-handed" };
}
export interface SceneRefusal {
  readonly code: string;
  readonly message: string;
  /** The status the product's SceneGraph gives the same input, or null when only this adapter checks it. */
  readonly serverStatus: 400 | 409 | 413 | 422 | null;
  readonly violations: readonly Violation[];
}
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: SceneRefusal };
export interface Prediction {
  /** Not a committed revision. Only the product's SceneGraph can issue one. */
  readonly status: "predicted";
  readonly baseRevision: number;
  readonly predictedRevision: number;
  readonly before: string;
  readonly after: string;
  readonly scene: Scene;
  /** What the server also decides and this dry run cannot. */
  readonly notEvaluated: readonly string[];
}
