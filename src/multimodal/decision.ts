// From a suggestion to the product's own request (#34). The designer names what it is
// for. The product sets its own fields. Everything a number rests on is worked out again
// here, so an edited or outdated draft cannot become a decision.
import { closedShape } from '../production/rights/shape.ts';
import type { RightsGraph } from '../production/rights/graph.ts';
import type { Use } from '../production/rights/types.ts';
import { canonicalJson } from '../research/canonical.ts';
import { requireThat } from '../research/ports.ts';
import { draft, type Draft, type Suggestion } from './draft.ts';
import { measure } from './measure.ts';
import type { Observation } from './observe.ts';

/** What only a designer can say. */
export interface Designer { readonly id: string; readonly outputIds: readonly string[]; readonly baseVersion: number; readonly mutationId: string }
/** The brief draft and the file as the product holds them now. */
export interface Current { readonly version: number; readonly file: { readonly id: string; readonly contentType: string; /** Null for an image, or when nobody counted. */ readonly pages: number | null } }
export interface Reader { readonly rights: RightsGraph; readonly principal: string; readonly use: Omit<Use, 'action'> }

/** Set by the product when it stores a decision. Nobody may send them. */
export const SERVER_OWNED = ['digest', 'draftRevision', 'status', 'rationale', 'previous', 'confidence'] as const;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/, UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isDesigner = closedShape({
  id: (v) => typeof v === 'string' && ID.test(v), baseVersion: (v) => Number.isSafeInteger(v) && (v as number) > 0, mutationId: (v) => typeof v === 'string' && UUID.test(v),
  outputIds: (v) => Array.isArray(v) && v.length >= 1 && v.length <= 12 && new Set(v).size === v.length && v.every((x) => typeof x === 'string' && ID.test(x)),
});
const IMAGES = ['image/png', 'image/jpeg', 'image/webp'];

export interface Proposal {
  /** Body for the product's `POST …/brief-draft/assertions`. Sending it is the designer's act. */
  readonly edit: { readonly baseVersion: number; readonly mutationId: string; readonly change: { readonly kind: 'bind'; readonly decision: { readonly id: string; readonly outputIds: readonly string[] } & Omit<Suggestion, 'status' | 'digest'> } };
  /** Stored as a suggestion in any case. The product lets nobody confirm a length from a picture, only from a drawing in a PDF. */
  readonly confirmable: boolean;
  readonly evidence: readonly string[];
}

export function propose(reviewed: Draft, observations: readonly Observation[], designer: Designer, current: Current, reader: Reader): Proposal {
  const { suggestion } = reviewed;
  requireThat(suggestion !== null, 'nothing-to-propose');
  requireThat(typeof designer === 'object' && designer !== null && !SERVER_OWNED.some((k) => Object.hasOwn(designer, k)), 'server-owned-field');
  requireThat(isDesigner(designer), 'designer-field-missing');
  requireThat(designer.baseVersion === current.version, 'draft-revision-changed');

  // Rights may have ended since the drawing was read.
  const from = observations[0]?.provenance;
  requireThat(from !== undefined, 'evidence-missing');
  const now = reader.rights.decide({ principal: reader.principal, project: from.project, asset: from.asset, use: { ...reader.use, action: 'parse' } });
  requireThat(now.allow && now.epoch === from.rightsEpoch && reader.rights.isDigest(from.asset, from.sourceDigest), 'reference-not-authorized');

  // The scale and its witness have to give the same draft again, from the pixels.
  const targets = new Set(observations.filter((o) => reviewed.measurement.status === 'measured' && reviewed.measurement.target.includes(o.id)).map((o) => o.label.text));
  requireThat(targets.size === 1, 'evidence-missing');
  const { axis } = suggestion.intent, again = draft(axis, measure({ target: [...targets][0] as string, axis }, observations), observations);
  requireThat(canonicalJson(again) === canonicalJson(reviewed), 'measurement-not-recoverable');

  const { locator } = suggestion, { file } = current;
  requireThat(file.id === from.sourceDigest && locator.fileId === file.id, 'source-replaced');
  requireThat(locator.kind === 'pdf' ? file.contentType === 'application/pdf' : IMAGES.includes(file.contentType), 'file-kind-mismatch');
  requireThat(locator.kind !== 'pdf' || (file.pages !== null && (locator.page ?? 0) >= 1 && (locator.page as number) <= file.pages), 'page-not-in-file');

  const { status: _status, digest: _digest, ...own } = suggestion;
  return {
    edit: { baseVersion: designer.baseVersion, mutationId: designer.mutationId, change: { kind: 'bind', decision: { id: designer.id, outputIds: [...designer.outputIds], ...own } } },
    confirmable: locator.kind === 'pdf', evidence: reviewed.evidence,
  };
}
