// What changed between two sets of operations, and whether somebody has to look.
import { sha256 } from '../../../core/digest.ts';
import { canonicalJson, isDenseArray, isPlainObject } from '../../../core/json-schema.ts';
import { type Environment, ENVIRONMENTS, type Risk, riskRank } from './primitives.ts';
import { operationId, type OperationSpec } from './spec.ts';

export const DIFF_SCHEMA = 'sceno.model.cloudflare.catalog-diff/v1';

/** Examples cannot alter what a call does or what an agent reads. Every other field, also one added later, needs a review. */
const HARMLESS: readonly string[] = ['examples'];

export interface OperationChange {
  readonly operation: string;
  readonly kind: 'added' | 'removed' | 'changed' | 'enabled';
  readonly fields: readonly string[];
  /** JSON pointers to what differs, at most 50. */
  readonly pointers: readonly string[];
  readonly needsReview: boolean;
  readonly riskLowered: boolean;
  readonly before: string | null;
  readonly after: string | null;
}
export interface CatalogDiff { readonly schema: typeof DIFF_SCHEMA; readonly digest: string; readonly compatible: boolean; readonly changes: readonly OperationChange[] }

/**
 * One operation as it was reviewed. It holds the digest of the whole spec without its examples, so
 * it fits nothing else. These records change only in a reviewed pull request.
 */
export interface Reviewed { readonly operation: string; readonly digest: string; readonly risk: Readonly<Record<Environment, Risk>>; /** The pull request. */ readonly reviewedIn: string }

const digest = (v: unknown): string => sha256(canonicalJson(v));
export const operationDigest = ({ examples: _, ...o }: OperationSpec): string => digest(o);
export const reviewedAs = (o: OperationSpec, reviewedIn: string): Reviewed => ({ operation: operationId(o), digest: operationDigest(o), risk: o.risk, reviewedIn });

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
    if (!a || !b) { changes.push({ operation, kind: a ? 'removed' : 'added', fields: [], pointers: [], needsReview: true, riskLowered: false, ...sides }); continue; }
    const found: string[] = [];
    pointers(a, b, '', found);
    const fields = [...new Set(found.map((p) => p.split('/')[1]!))];
    const riskLowered = ENVIRONMENTS.some((e) => riskRank(b.risk[e]) < riskRank(a.risk[e]));
    // Its earlier changes may never have been looked at, so all of it counts.
    if (a.feature.state === 'disabled' && b.feature.state !== 'disabled') { changes.push({ operation, kind: 'enabled', fields, pointers: [''], needsReview: true, riskLowered, ...sides }); continue; }
    changes.push({ operation, kind: 'changed', fields, pointers: found.slice(0, 50), needsReview: fields.some((f) => !HARMLESS.includes(f)), riskLowered, ...sides });
  }
  const compatible = changes.every((c) => !c.needsReview && !c.riskLowered);
  return { schema: DIFF_SCHEMA, digest: digest(changes), compatible, changes };
}
