// What changed between two sets of operations, and whether somebody has to look.
import { sha256 } from '../../../core/digest.ts';
import { canonicalJson, isDenseArray, isPlainObject } from '../../../core/json-schema.ts';
import { ENVIRONMENTS, riskRank } from './primitives.ts';
import { operationId, type OperationSpec } from './spec.ts';

export const DIFF_SCHEMA = 'sceno.model.cloudflare.catalog-diff/v1';

/** Changes to these cannot alter what a call does or shows. Every other field, also one added later, needs a review. */
const HARMLESS: readonly string[] = ['description', 'examples'];

export interface OperationChange {
  readonly operation: string;
  readonly kind: 'added' | 'removed' | 'changed';
  readonly fields: readonly string[];
  /** JSON pointers to what differs, at most 50. */
  readonly pointers: readonly string[];
  readonly needsReview: boolean;
  readonly riskLowered: boolean;
  readonly before: string | null;
  readonly after: string | null;
}
export interface CatalogDiff { readonly schema: typeof DIFF_SCHEMA; readonly digest: string; readonly compatible: boolean; readonly changes: readonly OperationChange[] }

/** Someone looked at exactly this change. It names both sides, so it cannot be used for another one. */
export interface Review { readonly operation: string; readonly before: string | null; readonly after: string | null; readonly reviewedBy: string }

const digest = (v: unknown): string => sha256(canonicalJson(v));
const escape = (k: string): string => k.replaceAll('~', '~0').replaceAll('/', '~1');

function pointers(a: unknown, b: unknown, at: string, out: string[]): void {
  if (canonicalJson(a ?? null) === canonicalJson(b ?? null) && (a === undefined) === (b === undefined)) return;
  if (isPlainObject(a) && isPlainObject(b)) for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) pointers(a[k], b[k], `${at}/${escape(k)}`, out);
  else if (isDenseArray(a) && isDenseArray(b) && a.length === b.length) a.forEach((v, i) => pointers(v, b[i], `${at}/${i}`, out));
  else out.push(at);
}

export function diffOperations(before: readonly OperationSpec[], after: readonly OperationSpec[]): CatalogDiff {
  const [old, now] = [before, after].map((list) => new Map(list.map((o) => [operationId(o), o]))) as [Map<string, OperationSpec>, Map<string, OperationSpec>];
  const changes: OperationChange[] = [];
  for (const operation of [...new Set([...old.keys(), ...now.keys()])].sort()) {
    const [a, b] = [old.get(operation), now.get(operation)];
    const sides = { before: a ? digest(a) : null, after: b ? digest(b) : null };
    if (sides.before === sides.after) continue;
    if (!a || !b) {
      // A disabled operation can be added freely, because nobody can call it.
      changes.push({ operation, kind: a ? 'removed' : 'added', fields: [], pointers: [], needsReview: !b || b.feature.state !== 'disabled', riskLowered: false, ...sides });
      continue;
    }
    const found: string[] = [];
    pointers(a, b, '', found);
    const fields = [...new Set(found.map((p) => p.split('/')[1]!))];
    const disabledNow = b.feature.state === 'disabled';
    const riskLowered = ENVIRONMENTS.some((e) => riskRank(b.risk[e]) < riskRank(a.risk[e]));
    changes.push({ operation, kind: 'changed', fields, pointers: found.slice(0, 50), needsReview: !disabledNow && fields.some((f) => !HARMLESS.includes(f)), riskLowered, ...sides });
  }
  const compatible = changes.every((c) => !c.needsReview && !c.riskLowered);
  return { schema: DIFF_SCHEMA, digest: digest(changes), compatible, changes };
}

/** Operations whose change nobody has reviewed. */
export const unreviewed = (diff: CatalogDiff, reviews: readonly Review[]): string[] =>
  diff.changes.filter((c) => c.needsReview && !reviews.some((r) => r.operation === c.operation && r.before === c.before && r.after === c.after && r.reviewedBy !== '')).map((c) => c.operation);
