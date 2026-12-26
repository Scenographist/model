/** Contract of the disposable Experience Graph. Every value here is read out of product records; nothing can be written back. */
export const GRAPH_CONTRACT = "scenographist-model.experience-graph/v1";

export const AREAS = [
  "intent", "references", "spatial-structure", "objects", "geometry", "materials-light", "visitor-experience",
  "environment", "time", "sensors", "constraints", "simulation", "revisions-approvals", "deliverables",
] as const;
export type Area = (typeof AREAS)[number];
/** Where an area's facts come from at the locked revision. */
export type Mapping = "directly-stored" | "derivable" | "external-evidence" | "missing";

export type RecordKind =
  | "scene" | "take" /** The take's own columns, with its snapshot replaced by a digest. */ | "take-row" | "reference-assertion" | "review-decision" | "export-package"
  | "publication" | "receipt" | "rehearsal" | "environment-observation" | "sensor-proposal";
/** Points back at the record a fact was read from. `pointer` is a JSON Pointer inside it. */
export interface Locator { readonly record: RecordKind; readonly id: string; readonly digest: string; readonly pointer: string }

export type GrantStatus = "granted" | "denied" | "revoked" | "expired" | "unknown";
export interface Grant { readonly status: GrantStatus; /** The decision that says so, or null when nobody has decided. */ readonly reference: string | null }

export type Frame =
  /** Metres, right-handed, Y up, positions are world box centres, rotations in degrees X then Y then Z. */
  | "scene-world"
  /** Metres on the scene's floor: x and z only. */
  | "scene-floor"
  /** Fractions of one page or image, origin at its top left. */
  | "document-region"
  | "none";
export interface Quantity { readonly value: number | null; readonly unit: "m" | "mm" | "deg" | "tick" | "K" | "lx" | "dB" | "s" | "count" }

export type FactStatus =
  | "valid"
  /** Stored, but something it needs is absent or contradictory. `issues` says what. */
  | "unresolved"
  /** Stored in a form this projection does not interpret. */
  | "unsupported"
  /** Content left out because the grant does not allow it. */
  | "withheld";
export interface Derivation { readonly method: string; readonly inputs: readonly string[] }
export interface Provenance {
  readonly evidence: "stored" | "derived" | "external";
  readonly author: string | null;
  readonly derivation: Derivation | null;
  /** The code that accepted the source value. */
  readonly validator: string;
}
export interface Entity extends Provenance {
  /** `project/scene#kind:nativeKey`. Built from native identifiers only, so it can always be computed again. */
  readonly ref: string;
  readonly area: Area;
  readonly kind: string;
  readonly nativeKey: string;
  readonly label: string | null;
  readonly projectId: string;
  readonly sceneId: string;
  /** Scene revision, or null for a record that is not tied to one. */
  readonly revision: number | null;
  readonly digest: string;
  readonly source: Locator;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly frame: Frame;
  readonly units: Readonly<Record<string, Quantity["unit"]>>;
  readonly status: FactStatus;
  readonly issues: readonly string[];
  readonly grant: Grant;
}
export type Cardinality = "one-to-one" | "one-to-many" | "many-to-one" | "many-to-many";
export interface Edge extends Provenance {
  readonly kind: string;
  readonly from: string;
  readonly to: string;
  /** Position among edges of this kind from `from`, where the order means something. */
  readonly order: number | null;
  readonly cardinality: Cardinality;
  readonly revision: number | null;
  readonly source: Locator;
  readonly status: FactStatus;
  readonly issues: readonly string[];
}
export interface AreaReport { readonly area: Area; readonly mapping: Mapping; readonly productSource: string | null; readonly entities: number; readonly edges: number; /** What is known to be missing, even when some facts exist. */ readonly gaps: readonly string[] }
export interface ExperienceGraph {
  readonly contract: typeof GRAPH_CONTRACT;
  readonly projectId: string;
  readonly sceneId: string;
  readonly revision: number;
  /** The frozen take, or null for the live scene as it was read. */
  readonly takeId: string | null;
  readonly sceneDigest: string;
  readonly productCommit: string;
  readonly registrationDigest: string;
  /** Digest of every input record and grant. A change of any of them makes the graph stale. */
  readonly inputDigest: string;
  readonly entities: readonly Entity[];
  readonly edges: readonly Edge[];
  readonly areas: readonly AreaReport[];
  readonly digest: string;
}

// ------------------------------------------------------------------- inputs

/** A take row with its frozen snapshot, as the product stores it. */
export interface TakeRecord { readonly id: string; readonly sceneId: string; readonly parentTakeId: string | null; readonly number: number; readonly name: string; readonly sceneRevision: number; readonly author: string; readonly createdAt: string; readonly snapshot: unknown }
export interface ReviewLinkRecord { readonly id: string; readonly sceneId: string; readonly takeId: string; readonly access: "view" | "comment"; readonly expiresAt: string | null; readonly revokedAt: string | null }
export interface ReviewDecisionRecord { readonly id: string; readonly linkId: string; readonly sceneId: string; readonly takeId: string | null; readonly decision: "approved" | "changes_requested"; readonly reviewerName: string; readonly createdAt: string }
export interface ExportPackageRecord { readonly id: string; readonly sceneId: string; readonly kind: string; readonly status: string; readonly snapshot: unknown; readonly createdAt: string; readonly files: readonly { readonly id: string; readonly path: string; readonly writer: string; readonly fidelity: "exact" | "visual_only"; readonly status: string }[] }
export interface PublicationRecord { readonly takeId: string; readonly packageId: string; readonly publicationId: string; readonly digest: string; readonly manifest: unknown; /** What a receiving tool reported, or null. */ readonly target: { readonly system: string; readonly reference: string; readonly receivedAt: string } | null }
export interface RehearsalRecord { readonly id: string; readonly plan: unknown; readonly journal: unknown; readonly throughTick: number }
/** Measured or modelled outside the product, which has no record for either. */
export interface EnvironmentObservation { readonly id: string; readonly quantity: "daylight" | "sound-level" | "reverberation" | "temperature"; readonly zoneId: string | null; readonly value: number; readonly unit: string; readonly observedAt: string | null; readonly assumptions: readonly string[]; readonly source: string }
/** A proposed reaction to a sensor. The product has no sensor record and nothing here can operate one. */
export interface SensorProposal { readonly id: string; readonly sensor: string; readonly event: string; readonly cueId: string; readonly calibration: { readonly reference: string; readonly calibratedAt: string } | null; readonly maxAgeSeconds: number | null }
export interface GrantRecord extends Grant { readonly record: RecordKind; readonly id: string }

export interface SourceRecords {
  readonly projectId: string;
  readonly sceneId: string;
  /** The live scene document, if it was read. */
  readonly live?: unknown;
  readonly takes?: readonly TakeRecord[];
  readonly references?: readonly unknown[];
  readonly reviewLinks?: readonly ReviewLinkRecord[];
  readonly reviewDecisions?: readonly ReviewDecisionRecord[];
  readonly packages?: readonly ExportPackageRecord[];
  readonly publications?: readonly PublicationRecord[];
  readonly rehearsals?: readonly RehearsalRecord[];
  readonly environment?: readonly EnvironmentObservation[];
  readonly sensors?: readonly SensorProposal[];
  /** Decisions of the policy layer. A record without one is "unknown", never "granted". */
  readonly grants?: readonly GrantRecord[];
  /** The time review links are judged at. */
  readonly asOf: string;
}
