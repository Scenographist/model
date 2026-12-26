/**
 * What a file or an application gave back, in one shape for seven formats.
 *
 * Six outcomes are kept apart, because each needs its own evidence:
 *   produced → parsed → imported → semantics → roundTrip → accepted
 * A file check fills the first two. Only a run of the named application, at the
 * exact version, fills `imported`. Only a named person fills `accepted`.
 */
import type { P3 } from '../../spatial/geometry/exact.ts';
import type { Frame, Mat3 } from '../../spatial/geometry/frames.ts';

export const FORMATS = ['glb', 'usd', 'ifc', 'step', 'dxf', 'mvr', 'gdtf'] as const;
export type Format = (typeof FORMATS)[number];

export interface Patch { readonly universe: number; readonly address: number; readonly mode: string; readonly footprint: number | null }
export interface Camera { readonly focalMm: number; readonly gateWidthMm: number }
export interface Light { readonly type: string; readonly coneDeg: number | null }
export interface MaterialUse { readonly name: string; readonly textures: readonly string[] }
export interface Motion { readonly times: readonly number[]; readonly positions: readonly P3[] }
/** A fixture definition, as GDTF states it. */
export interface Definition { readonly digest: string; readonly modes: readonly { readonly name: string; readonly footprint: number; readonly geometries: readonly string[] }[]; readonly geometries: readonly string[] }

/** One object. Positions are world positions in metres, in the record's own axes. Null means the record does not say. */
export interface Item {
  readonly id: string | null;
  readonly name: string;
  readonly parent: string | null;
  readonly position: P3 | null;
  readonly axes: Mat3 | null;
  readonly corners: readonly P3[] | null;
  readonly volumeM3: number | null;
  readonly className: string | null;
  readonly layer: string | null;
  readonly materials: readonly MaterialUse[] | null;
  readonly light: Light | null;
  readonly camera: Camera | null;
  readonly motion: Motion | null;
  readonly focus: P3 | null;
  readonly patch: Patch | null;
  readonly definition: Definition | null;
}
export const item = (over: Partial<Item>): Item => ({
  id: null, name: '', parent: null, position: null, axes: null, corners: null, volumeM3: null, className: null, layer: null, materials: null,
  light: null, camera: null, motion: null, focus: null, patch: null, definition: null, ...over,
});

export interface Source {
  readonly items: readonly Item[];
  readonly fps: number | null;
  readonly openings: readonly { readonly host: string; readonly opening: string }[];
  /** Files that must travel with the main file. */
  readonly files: readonly string[];
}
export interface Readback {
  readonly format: Format;
  readonly by: { readonly name: string; readonly version: string; readonly build: string | null; readonly options: string; readonly plugins: Readonly<Record<string, string>> };
  /** file: our reader of the bytes. application: a run of the named program. synthetic: written by hand or by an emulator. */
  readonly evidence: 'file' | 'application' | 'synthetic';
  readonly frame: Frame;
  readonly declaredUnit: string | null;
  readonly items: readonly Item[];
  readonly fps: number | null;
  readonly openings: readonly { readonly host: string; readonly opening: string }[];
  readonly files: readonly { readonly path: string; readonly found: boolean }[];
  /** Problems that stop the file from being called valid. */
  readonly problems: readonly string[];
  /** Valid content that the reader left out, so nobody takes the record for the whole file. */
  readonly unread?: readonly string[];
}

export const FIELDS = [
  'identity', 'names', 'hierarchy', 'units', 'placement', 'dimensions', 'classes', 'layers', 'materials', 'textures', 'lights', 'camera',
  'animation', 'timing', 'focus', 'patch', 'definition', 'openings', 'files',
] as const;
export type Field = (typeof FIELDS)[number];
/** unsupported: the format has no place for it. lossy: known to be dropped or renamed on this route. */
export type Rule = 'required' | 'optional' | 'lossy' | 'unsupported';

export interface ReceiverPin { readonly name: string; readonly version: string; readonly build: string | null; readonly frame: Frame; readonly plugins: Readonly<Record<string, string>> }
export interface Profile {
  readonly format: Format;
  readonly fileFrame: Frame;
  readonly fields: Readonly<Record<Field, Rule>>;
  readonly receivers: readonly ReceiverPin[];
  /** What each use cannot do without. */
  readonly uses: Readonly<Record<string, readonly Field[]>>;
  readonly tolerance: { readonly lengthM: number; readonly angleDeg: number };
}
export type FieldStatus = 'kept' | 'lost' | 'unsupported' | 'not-in-source' | 'not-measured';
export interface FieldResult { readonly status: FieldStatus; readonly findings: readonly string[] }
export interface Comparison { readonly fields: Readonly<Record<Field, FieldResult>>; readonly unmatched: readonly string[] }

export type State = 'PASS' | 'FAIL' | 'NOT_RUN';
export interface Outcome { readonly state: State; readonly why: string }
export const STAGES = ['produced', 'parsed', 'imported', 'semantics', 'roundTrip', 'accepted'] as const;
export type Stage = (typeof STAGES)[number];
