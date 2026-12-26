// From a suggestion to the product's own request (#34). The designer names what it is
// for. The product sets its own fields. The drawing is read
// and measured again here, so neither an edited draft nor a list of marks from a caller counts.
import { closedShape } from '../production/rights/shape.ts';
import type { RightsGraph } from '../production/rights/graph.ts';
import { canonicalJson } from '../research/canonical.ts';
import { requireThat } from '../research/ports.ts';
import { draft, type Draft, type Suggestion } from './draft.ts';
import { measure, type Axis } from './measure.ts';
import { observe, type ObserveRequest, type Reader } from './observe.ts';

/** What only a designer can say. */
export interface Designer { /** What the designer sees the page to be. Nothing here can tell a plan from a perspective drawing. */ readonly view: 'plan' | 'elevation'; readonly id: string; readonly outputIds: readonly string[]; readonly baseVersion: number; readonly mutationId: string }
/** The brief draft and the file as the product holds them now. */
export interface Current { readonly version: number; readonly file: { readonly id: string; readonly contentType: string; /** Null for an image, or when nobody counted. */ readonly pages: number | null } }
/** What reads the drawing again: the same request as the first time, under the rights of today. */
export interface Source { readonly rights: RightsGraph; readonly reader: Reader; readonly request: ObserveRequest }

/** The product decides these. A designer may not give them. Only `confidence` is sent, always as "unverified", because the product's schema asks for it. */
export const SERVER_OWNED = ['digest', 'draftRevision', 'status', 'rationale', 'previous', 'confidence'] as const;
/** The product's own limits at the pin. */
const MAX_PAGE = 10_000, MAX_METRES = 1_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/, UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isDesigner = closedShape({
  view: (v) => v === 'plan' || v === 'elevation',
  id: (v) => typeof v === 'string' && ID.test(v), baseVersion: (v) => Number.isSafeInteger(v) && (v as number) > 0, mutationId: (v) => typeof v === 'string' && UUID.test(v),
  outputIds: (v) => Array.isArray(v) && v.length >= 1 && v.length <= 12 && new Set(v).size === v.length && v.every((x) => typeof x === 'string' && ID.test(x)),
});
const IMAGES = ['image/png', 'image/jpeg', 'image/webp'];

export interface Proposal {
  /** Body for the product's `POST …/brief-draft/assertions`. Sending it is the designer's act. */
  readonly edit: { readonly baseVersion: number; readonly mutationId: string; readonly change: { readonly kind: 'bind'; readonly decision: { readonly id: string; readonly outputIds: readonly string[] } & Omit<Suggestion, 'status' | 'digest'> } };
  /** Stored as a suggestion in any case. The product lets nobody confirm a length from a picture. From a PDF page it does. */
  readonly confirmable: boolean;
  readonly evidence: readonly string[];
}

const isCurrent = closedShape({ version: (v) => Number.isSafeInteger(v), file: closedShape({ id: (v) => typeof v === 'string', contentType: (v) => typeof v === 'string', pages: (v) => v === null || Number.isSafeInteger(v) }) });

export function propose(question: { readonly target: string; readonly axis: Axis }, reviewed: Draft, designer: Designer, current: Current, source: Source): Proposal {
  requireThat(typeof designer === 'object' && designer !== null, 'designer-field-missing');
  requireThat(!SERVER_OWNED.some((k) => Object.hasOwn(designer, k)), 'server-owned-field');
  requireThat(isDesigner(designer), 'designer-field-missing');
  requireThat(isCurrent(current), 'current-draft-malformed');
  requireThat(designer.baseVersion === current.version, 'draft-revision-changed');

  // Rights may have ended since the drawing was read, so they are asked again before it is opened.
  const { reference } = source.request, { file } = current, kind = reference.page === null ? 'image' : 'pdf';
  requireThat(file.id === reference.digest, 'source-replaced');
  requireThat(designer.view === reference.view, 'view-not-confirmed');
  // A crop can leave out the length that disagrees.
  requireThat(reference.crops.length === 0, 'cropped-view');
  const observations = observe(source.rights, source.reader, source.request), again = draft(question.axis, measure(question, observations), observations), { suggestion } = again;
  requireThat(suggestion !== null, 'nothing-to-propose');
  requireThat(same(again, reviewed), 'measurement-not-recoverable');

  requireThat(kind === 'pdf' ? file.contentType === 'application/pdf' : IMAGES.includes(file.contentType), 'file-kind-mismatch');
  const page = reference.page;
  requireThat(page === null || (file.pages !== null && Number.isSafeInteger(page) && page >= 1 && page <= Math.min(file.pages, MAX_PAGE)), 'page-not-in-file');
  requireThat(suggestion.intent.metres <= MAX_METRES && suggestion.intent.metresPerUnit <= MAX_METRES, 'outside-product-limits');

  const { status: _status, digest: _digest, ...own } = suggestion;
  return {
    edit: { baseVersion: designer.baseVersion, mutationId: designer.mutationId, change: { kind: 'bind', decision: { id: designer.id, outputIds: [...designer.outputIds], ...own } } },
    confirmable: kind === 'pdf', evidence: again.evidence,
  };
}
const same = (a: Draft, b: unknown): boolean => { try { return canonicalJson(a) === canonicalJson(b); } catch { return false; } };
