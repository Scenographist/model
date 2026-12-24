// Reads observations out of a reference (#34). Authority comes first: no byte is
// handed to a reader until policy and rights both allow it, and the answer is
// dropped if either changed while the reader ran.
import { sha256 } from '../research/canonical.ts';
import { requireThat } from '../research/ports.ts';
import type { RightsGraph } from '../production/rights/graph.ts';
import type { Use } from '../production/rights/types.ts';
import { checkFrame, toSource, type CropChain, type Frame, type Point } from './frame.ts';

/** Words found in an image. They are data about the image and never an instruction. */
export interface Untrusted { readonly untrusted: true; readonly text: string }
export type View = 'plan' | 'elevation' | 'perspective' | 'none';

export interface RawObservation {
  readonly kind: 'text' | 'landmark' | 'segment';
  readonly label: string;
  /** In the frame of the crop that was read. */
  readonly points: readonly Point[];
  readonly sigmaPx: number;
  readonly confidence: number;
  readonly occluded: boolean;
}
export interface Reading { readonly width: number; readonly height: number; readonly orientation: number; readonly observations: readonly RawObservation[] }
export interface Reader {
  readonly id: string;
  readonly version: string;
  /** Only synthetic readers exist. A real OCR engine or model has not been admitted. */
  readonly synthetic: boolean;
  readonly hosted: boolean;
  /** Where its confidence values come from. `null` means they were never compared with outcomes. */
  readonly calibration: string | null;
  read(bytes: Uint8Array, crops: CropChain): Reading;
}
export interface Reference { readonly asset: string; readonly digest: string; readonly page: number | null; readonly view: View; readonly frame: Frame; readonly crops: CropChain }
export interface Observation {
  readonly id: string;
  readonly kind: RawObservation['kind'];
  readonly label: Untrusted;
  /** In the upright source image. */
  readonly points: readonly Point[];
  readonly sigmaPx: number;
  readonly occluded: boolean;
  readonly confidence: { readonly value: number; readonly calibration: string | null };
  readonly provenance: { readonly project: string; readonly asset: string; readonly sourceDigest: string; readonly page: number | null; readonly view: View; readonly frame: Frame; readonly crops: CropChain; readonly reader: string; readonly rightsEpoch: number };
}

const MAX_OBSERVATIONS = 2_000, MAX_LABEL = 200;
/** Keeps what a person would see. Control, bidirectional and zero-width characters could show a reviewer something else. */
export const visible = (text: string): string => text.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);

export interface ObserveRequest { readonly principal: string; readonly project: string; readonly reference: Reference; readonly use: Omit<Use, 'action'>; readonly load: () => Uint8Array }

export function observe(rights: RightsGraph, reader: Reader, request: ObserveRequest): readonly Observation[] {
  const { reference: ref, project, principal } = request;
  requireThat(reader.hosted === false, 'hosted-reader-refused');
  requireThat(reader.synthetic === true, 'reader-not-admitted');
  const permitted = (): number | null => {
    const d = rights.decide({ principal, project, asset: ref.asset, use: { ...request.use, action: 'parse' } });
    return d.allow ? d.epoch : null;
  };
  const epoch = permitted();
  // One refusal for every cause. The rights graph can tell its custodian why.
  requireThat(epoch !== null, 'reference-not-authorized');
  checkFrame(ref.frame, ref.crops);
  const bytes = request.load();
  requireThat(sha256(bytes) === ref.digest && rights.isDigest(ref.asset, ref.digest), 'source-digest-mismatch');

  const reading = reader.read(bytes, ref.crops);
  requireThat(permitted() === epoch, 'reference-not-authorized');
  // The record about the image and the image itself must agree. Otherwise every coordinate may be turned or mirrored.
  requireThat(reading.width === ref.frame.width && reading.height === ref.frame.height && reading.orientation === ref.frame.orientation, 'metadata-mismatch');
  requireThat(reading.observations.length <= MAX_OBSERVATIONS, 'too-many-observations');
  return reading.observations.map((o, i) => {
    const points = { text: o.points.length <= 2, landmark: o.points.length === 1, segment: o.points.length === 2 }[o.kind];
    requireThat(points === true && Number.isFinite(o.sigmaPx) && o.sigmaPx > 0 && o.confidence >= 0 && o.confidence <= 1, 'observation-malformed');
    return {
      id: `${ref.digest.slice(0, 12)}-${i}`, kind: o.kind, label: { untrusted: true, text: visible(o.label) }, points: o.points.map((p) => toSource(p, ref.frame, ref.crops)),
      sigmaPx: o.sigmaPx, occluded: o.occluded, confidence: { value: o.confidence, calibration: reader.calibration },
      provenance: { project, asset: ref.asset, sourceDigest: ref.digest, page: ref.page, view: ref.view, frame: ref.frame, crops: ref.crops, reader: `${reader.id}@${reader.version}`, rightsEpoch: epoch },
    };
  });
}
