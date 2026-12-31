/**
 * One change to a design, followed from a frozen take A to a synthetic take B
 * and into four industries' files.
 *
 * The scene, rights, cut and rehearsal shapes here are stand-ins. Their real
 * contracts belong to #20, #26, #30 and #32.
 */
import type { P3 } from '../../spatial/geometry/exact.ts';
import type { Footprint } from '../../spatial/routes/index.ts';
import type { Site } from '../cad/contract.ts';
import type { Format, Patch } from '../receivers/contract.ts';
import type { ArtifactCheck } from './artifacts.ts';

export interface Thing {
  readonly id: string;
  readonly name: string;
  readonly kind: 'box' | 'wall' | 'opening' | 'fixture' | 'camera';
  readonly parent: string | null;
  /** Centre, metres, y up. Degrees about x, then y, then z. */
  readonly position: P3;
  readonly rotation: P3;
  readonly size: P3;
  readonly material: string | null;
  /** The source file that this object is made from. */
  readonly asset: string | null;
  readonly light?: { readonly focus: P3; readonly patch: Patch };
  readonly lens?: { readonly focalMm: number; readonly gateMm: readonly [number, number]; readonly target: string };
}
export interface JourneyScene {
  readonly id: string;
  readonly revision: number;
  /** The inside of the building: from [0, 0, 0] to here. */
  readonly room: P3;
  readonly things: readonly Thing[];
  readonly walk: { readonly from: readonly [number, number]; readonly to: readonly [number, number]; readonly body: Footprint };
  /** Whole frames; each cut ends where the next begins. */
  readonly film: { readonly fps: number; readonly frames: number; readonly cuts: readonly { readonly id: string; readonly camera: string; readonly start: number; readonly end: number }[] };
  readonly cues: readonly { readonly id: string; readonly frame: number; readonly fixture: string }[];
  readonly site: Site;
}
export type Field = 'name' | 'position' | 'rotation' | 'size' | 'material';
export interface Take { readonly label: string; readonly digest: string; readonly scene: JourneyScene }
export interface Change { readonly base: string; readonly thing: string; readonly field: Field; readonly to: unknown; readonly approvedBy: string }

/** null rights means that nobody recorded any. */
export interface Asset { readonly id: string; readonly sha256: string; readonly rights: { readonly uses: readonly string[]; readonly until: number | null; readonly revoked: boolean } | null }
export interface Rehearsal { readonly take: string; readonly ran: readonly { readonly cue: string; readonly frame: number }[]; readonly evidence: 'simulated' | 'observed' }
export interface Reviewer { readonly role: string; readonly name: string | null; readonly decision: 'accept' | 'reject' | null }

export const INDUSTRIES = ['games', 'film', 'stage', 'architecture'] as const;
export type Industry = (typeof INDUSTRIES)[number];
/** What each industry has to receive, for what, and in which application. */
export const NEEDS: Readonly<Record<Industry, readonly { readonly format: Format; readonly use: string; readonly target: { readonly name: string; readonly version: string } }[]>> = {
  games: [{ format: 'glb', use: 'engine-scene', target: { name: 'Godot', version: '4.7.2' } }],
  film: [{ format: 'usd', use: 'previs', target: { name: 'Blender', version: '5.3.1' } }],
  stage: [{ format: 'mvr', use: 'lighting-rig', target: { name: 'BlenderDMX', version: '2.3.2' } }],
  // No receiving application is approved for IFC, so this can only be not run.
  architecture: [{ format: 'ifc', use: 'coordination', target: { name: 'Bonsai', version: 'none approved' } }],
};

export type Status = 'pass' | 'fail' | 'not-run';
export interface CheckResult {
  readonly id: string;
  readonly status: Status;
  readonly detail: string;
  /** retained: everything this check reads is the same in A and B, so A's result still holds. */
  readonly from: 'run-on-B' | 'retained-from-A';
}
export type Decision = 'accept' | 'hold' | 'reject';
export interface IndustryReport {
  readonly industry: Industry;
  readonly take: string;
  readonly checks: readonly CheckResult[];
  readonly losses: { readonly expected: readonly string[]; readonly unexpected: readonly string[]; readonly mandatory: readonly string[] };
  readonly receivers: readonly { readonly format: Format; readonly application: string; readonly stages: Readonly<Record<string, string>>; readonly artifact?: ArtifactCheck }[];
  readonly decision: Decision;
  readonly reasons: readonly string[];
  readonly digest: string;
}
export interface Packet {
  readonly kind: 'rehearsal' | 'observed';
  readonly purpose: string;
  readonly from: string;
  readonly to: string;
  readonly change: readonly string[];
  readonly reports: Readonly<Record<Industry, IndustryReport>>;
  readonly decision: Decision;
  readonly unresolved: readonly string[];
  readonly nextEvidence: readonly string[];
  /** Checks that a person has to look at, out of all of them. */
  readonly effort: { readonly toReview: number; readonly retained: number; readonly total: number };
  readonly notice: string;
}
