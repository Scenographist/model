/**
 * The papers that go with a design to the people who build it (#33).
 *
 * A dossier says what the scene stores, what was checked, and what nobody has
 * checked. It is always "for review": no input can make it an approval.
 */
import type { Format, State } from '../receivers/contract.ts';
import type { Report } from '../receivers/qualify.ts';

export const HANDOFF_SCHEMA = 'sceno.model.handoff/v1';

export interface Ruling { readonly allowed: boolean; readonly reasons: readonly string[] }
export interface AssetFacts {
  /** Digest of the bytes, when somebody read them. */
  readonly sha256: string | null;
  /** The decision for this handoff's use, or null when nobody asked. */
  readonly rights: Ruling | null;
}
export interface HandoffInput {
  readonly purpose: string;
  readonly principal: string;
  readonly formats: readonly Format[];
  readonly assets?: Readonly<Record<string, AssetFacts>>;
  /** Receiver reports, each for the scene digest that its file was written from. */
  readonly reports?: readonly { readonly format: Format; readonly sceneDigest: string; readonly report: Report & { readonly unread?: readonly string[] } }[];
}

export interface InventoryRow { readonly id: string; readonly name: string | null; readonly kind: string; readonly parent: string | null; readonly mountedOn: string | null; readonly positionM: Vec; readonly sizeM: Size; readonly rotationDeg: Vec; readonly material: string | null; readonly visible: boolean; readonly fidelity: string }
export interface Vec { readonly x: number; readonly y: number; readonly z: number }
export interface Size { readonly width: number; readonly depth: number; readonly height: number }
export type FindingCode = 'overlap' | 'outside-bounds' | 'below-floor' | 'rule-broken' | 'rule-unknown' | 'dangling' | 'opening-without-host' | 'opening-outside-host' | 'patch-collision' | 'cue-takes-over' | 'cues-at-once' | 'cue-past-end' | 'asset-not-allowed' | 'material-undefined';
export interface Finding { readonly code: FindingCode; readonly ids: readonly string[]; readonly detail: string }
export interface AssetRow { readonly file: string; readonly usedBy: readonly string[]; readonly sha256: string | null; readonly rights: 'allowed' | 'refused' | 'unknown'; readonly reasons: readonly string[] }
export interface LightRow { readonly id: string; readonly name: string | null; readonly type: string; readonly colour: string; readonly beamDeg: number; readonly mountedOn: string | null; readonly focusM: Vec; readonly throwM: number; readonly mode: string; readonly universe: number; readonly address: number; /** Start of each further DMX break. */ readonly moreAddresses: readonly string[] }
export interface CueRow { readonly id: string; readonly name: string | null; readonly trigger: string; /** Null when it waits for somebody, or when the score cannot be read. */ readonly seconds: number | null; readonly changes: readonly { readonly param: string; readonly target: string; readonly overSeconds: number | null }[] }
export interface InteropRow { readonly format: Format; readonly notCarried: readonly string[]; readonly mayChange: readonly string[]; readonly receivers: readonly string[]; readonly application: State; readonly why: string; readonly losses: readonly string[]; readonly unread: readonly string[] }
export interface Check { readonly name: string; readonly method: string; readonly covered: number; /** A check with nothing to look at has shown nothing. */ readonly state: 'run' | 'nothing-to-check'; readonly findings: number; readonly limits: string }
/** Something only a qualified person can settle. Never empty, never answered here. */
export interface HumanCheck { readonly role: string; readonly question: string; readonly ids: readonly string[]; readonly state: 'open' }

export interface Dossier {
  readonly schema: typeof HANDOFF_SCHEMA;
  readonly status: 'for-review';
  readonly purpose: string;
  readonly source: { readonly projectId: string; readonly sceneId: string; readonly takeId: string | null; readonly revision: number; readonly sceneDigest: string; readonly graphDigest: string; readonly productCommit: string };
  readonly conventions: { readonly units: 'metres, degrees, seconds'; readonly axes: 'Y up, right-handed'; readonly rotation: 'X, then Y, then Z'; readonly positions: 'centre of each box, in the world' };
  readonly inventory: { readonly rows: readonly InventoryRow[]; readonly byKind: Readonly<Record<string, number>> };
  readonly assets: readonly AssetRow[];
  readonly lighting: readonly LightRow[];
  readonly cues: readonly CueRow[];
  readonly interoperability: readonly InteropRow[];
  readonly findings: readonly Finding[];
  readonly checks: readonly Check[];
  readonly assumptions: readonly string[];
  readonly humanChecks: readonly HumanCheck[];
  readonly digest: string;
}
