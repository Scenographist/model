// The reviewed documents that an assessment needs, and what it gives back.
import { digestJson } from '../../../core/digest.ts';
import { isPlainObject, type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { CODE, ENVIRONMENTS, type Environment, int, list, object, oneOf, REF, REVISION, text, UTC } from '../../architecture/catalog/index.ts';
import { HTTP_VERBS, PHASES, RECORD_TYPES, TLS_MODES, TLS_VERSIONS } from './words.ts';

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const RULE_IDS = ['tls-mode', 'tls-minimum', 'dns-exposure', 'waf-phase', 'access-coverage', 'api-inventory', 'grant-excess', 'binding-drift', 'dependency-advisory', 'worker-exposure', 'storage-exposure'] as const;
export type RuleId = (typeof RULE_IDS)[number];

const bool = { type: 'boolean' } as const;
const nullable = (s: Schema): Schema => ({ oneOf: [{ type: 'null' }, s] });
const PULL = text('^https://github\\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[0-9]+$', 200);
const SLOTS = ['read', 'sensitive-read', 'development', 'production', 'destructive'] as const;
const GROUP = text('^[A-Za-z0-9][A-Za-z0-9 :&()_-]*$', 80);
const PACKAGE = text('^[@a-z0-9][@a-z0-9._/-]*$', 214);
const VERSION = text('^[0-9]{1,9}\\.[0-9]{1,9}\\.[0-9]{1,9}$', 32);
/** What inside the target a finding is about: a binding, a permission group or an advisory. */
export const SUBJECT = text('^[A-Za-z0-9_$@][A-Za-z0-9_$@ :&()./-]*$', 214);
const PERSON = text('^person:[a-z0-9][a-z0-9-]*$', 64);
const shared = { ref: REF, revision: REVISION, project: text('^[a-z0-9][a-z0-9-]*$', 63), environment: oneOf(...ENVIRONMENTS) };

/** What the project expects. Every part that is empty is a promise not to check it. */
export const BASELINE_SCHEMA: Schema = object({
  schema: { const: 'sceno.cloudflare.posture-baseline/v1' }, ...shared, reviewedIn: PULL, maxAgeMinutes: int(1, 1440),
  tls: list(object({ target: REF, modes: list(oneOf(...TLS_MODES), 5, { minItems: 1, uniqueItems: true }), minimum: oneOf(...TLS_VERSIONS) }), 50),
  dns: list(object({ target: REF, recordTypes: list(oneOf(...RECORD_TYPES), 21, { minItems: 1, uniqueItems: true }), proxied: bool }), 500),
  /** Zones whose every assigned record needs an entry above. */
  dnsZones: list(REF, 50, { uniqueItems: true }),
  waf: list(object({ target: REF, phase: oneOf(...PHASES), reach: oneOf('all', 'any') }), 200),
  access: list(object({ target: REF, public: bool }), 200),
  api: list(object({ target: REF, verb: oneOf(...HTTP_VERBS) }), 500),
  apiZones: list(REF, 50, { uniqueItems: true }),
  /** Null: grants are not checked. An empty list approves none. */
  grants: nullable(list(object({ slot: oneOf(...SLOTS), group: GROUP, scopeRef: REF }), 200)),
  bindings: list(REF, 50, { uniqueItems: true }),
  /** A record without a review is ignored, and the assessment says so. */
  advisories: list(object({ id: SUBJECT, package: PACKAGE, introduced: VERSION, fixed: nullable(VERSION), severity: oneOf(...SEVERITIES), reviewedIn: nullable(PULL) }), 500),
  /** Which public addresses beside the assigned zones each Worker may have. A document from before these two existed still counts, and checks neither. */
  workers: list(object({ target: REF, workersDev: bool, previewUrls: bool, /** Approved routes and custom domains, by the ref and the revision that `worker.inspect` with the view `routes` gives. Another address has another revision. */ addresses: list(object({ ref: REF, revision: REVISION }), 200, { uniqueItems: true }) }, ['addresses']), 50),
  /** Which public ways to the whole bucket are meant to exist. */
  buckets: list(object({ target: REF, developmentUrl: bool, customDomains: bool }), 50),
}, ['workers', 'buckets']);
export interface Baseline {
  readonly schema: string; readonly ref: string; readonly revision: string; readonly project: string; readonly environment: Environment; readonly reviewedIn: string; readonly maxAgeMinutes: number;
  readonly tls: readonly { readonly target: string; readonly modes: readonly string[]; readonly minimum: string }[];
  readonly dns: readonly { readonly target: string; readonly recordTypes: readonly string[]; readonly proxied: boolean }[];
  readonly dnsZones: readonly string[];
  readonly waf: readonly { readonly target: string; readonly phase: string; readonly reach: 'all' | 'any' }[];
  readonly access: readonly { readonly target: string; readonly public: boolean }[];
  readonly api: readonly { readonly target: string; readonly verb: string }[];
  readonly apiZones: readonly string[];
  readonly grants: readonly { readonly slot: string; readonly group: string; readonly scopeRef: string }[] | null;
  readonly bindings: readonly string[];
  readonly advisories: readonly Advisory[];
  readonly workers?: readonly { readonly target: string; readonly workersDev: boolean; readonly previewUrls: boolean; readonly addresses?: readonly { readonly ref: string; readonly revision: string }[] }[];
  readonly buckets?: readonly { readonly target: string; readonly developmentUrl: boolean; readonly customDomains: boolean }[];
}
export interface Advisory { readonly id: string; readonly package: string; readonly introduced: string; readonly fixed: string | null; readonly severity: Severity; readonly reviewedIn: string | null }

/** Deviations that people accepted, each for one rule version, one target, named conditions and a limited time. */
const ENTRY: Schema = object({
  id: CODE, ruleRef: REF, targetRef: REF, subject: nullable(SUBJECT), conditions: list(CODE, 60, { minItems: 1, uniqueItems: true }), reason: CODE, requestedBy: PERSON, approvedBy: PERSON, approvedAt: UTC, expiresAt: UTC,
});
const MAX_ENTRIES = 200, HEAD = { schema: { const: 'sceno.cloudflare.posture-exceptions/v1' }, ...shared, reviewedIn: PULL } as const;
export const EXCEPTIONS_SCHEMA: Schema = object({ ...HEAD, entries: list(ENTRY, MAX_ENTRIES) });
export interface Exception {
  readonly id: string; readonly ruleRef: string; readonly targetRef: string; readonly subject: string | null; readonly conditions: readonly string[]; readonly reason: string;
  readonly requestedBy: string; readonly approvedBy: string; readonly approvedAt: string; readonly expiresAt: string;
}
export interface Exceptions { readonly schema: string; readonly ref: string; readonly revision: string; readonly project: string; readonly environment: Environment; readonly reviewedIn: string; readonly entries: readonly Exception[]; /** Entries that count for nothing. */ readonly rejected: readonly Rejected[] }
/** Why an exception can never count. */
export const PROBLEMS = ['malformed', 'no-approver', 'self-approved', 'no-end', 'too-long', 'id-used-twice'] as const;
export type Problem = (typeof PROBLEMS)[number];
/** An exception that never counts. What it tried to cover is there only if it can be read. */
export interface Rejected { /** Place in the document, from 1. */ readonly position: number; readonly id?: string; readonly ruleRef?: string; readonly targetRef?: string; readonly subject?: string | null; readonly problems: readonly Problem[] }
export const MAX_EXCEPTION_DAYS = 90;

/** Three plain numbers. Anything else, such as a pre-release or a range, cannot be placed. */
export const versionNumbers = (v: string): readonly number[] | null => { const m = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(v); return m ? m.slice(1).map(Number) : null; };
export const isBefore = (a: readonly number[], b: readonly number[]): boolean => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!; return false; };

const once = (keys: readonly string[]): boolean => new Set(keys).size === keys.length;
function parsed<T extends { readonly project: string; readonly environment: Environment; readonly ref: string }>(schema: Schema, value: unknown, what: string): T {
  const { valid, errors } = validate(schema, value);
  // Paths only. A value could hold anything.
  if (!valid) throw new Refusal('INVALID', errors.slice(0, 10).map((e) => `${what}${e.path} ${e.keyword}`));
  return structuredClone(value) as T;
}
export function parseBaseline(value: unknown): Baseline {
  const b = parsed<Baseline>(BASELINE_SCHEMA, value, 'baseline');
  const unique = [b.tls.map((x) => x.target), b.dns.map((x) => x.target), b.waf.map((x) => `${x.target} ${x.phase}`), b.access.map((x) => x.target), b.api.map((x) => x.target), b.advisories.map((x) => x.id), (b.workers ?? []).map((x) => x.target), (b.buckets ?? []).map((x) => x.target)].every(once);
  if (!unique) throw new Refusal('INVALID', 'the baseline expects two things of one target');
  // Such an advisory would never match, and nobody would notice.
  for (const a of b.advisories) if (a.fixed !== null && !isBefore(versionNumbers(a.introduced)!, versionNumbers(a.fixed)!)) throw new Refusal('INVALID', `advisory ${a.id} is fixed before it was introduced`);
  return b;
}
/** The 31st of February fits the form, and is no date. */
const isReal = (at: string): boolean => { const t = Date.parse(at); return Number.isFinite(t) && new Date(t).toISOString() === at; };
/** One bad entry must not hide the deviation that it is about, and must not take the good ones with it. So each is judged alone, and a bad one covers nothing. */
export function parseExceptions(value: unknown): Exceptions {
  const field = (e: unknown, key: string): unknown => (isPlainObject(e) && Object.hasOwn(e, key) ? e[key] : undefined);
  // Nothing is copied before it is judged. An entry can be of any depth.
  const all = field(value, 'entries');
  if (!Array.isArray(all) || all.length > MAX_ENTRIES) throw new Refusal('INVALID', 'exceptions need a list of entries');
  const head = parsed<Omit<Exceptions, 'entries' | 'rejected'>>(object(HEAD), Object.fromEntries(Object.entries(value as object).filter(([k]) => k !== 'entries')), 'exceptions');
  const ids = all.map((e) => field(e, 'id')), entries: Exception[] = [], rejected: Rejected[] = [];
  all.forEach((e: unknown, i) => {
    const fits = (schema: Schema, key: string): boolean => validate(schema, field(e, key)).valid;
    const problems = new Set<Problem>();
    if (!fits(PERSON, 'approvedBy')) problems.add('no-approver');
    else if (field(e, 'approvedBy') === field(e, 'requestedBy')) problems.add('self-approved');
    const real = (key: string): boolean => fits(UTC, key) && isReal(field(e, key) as string);
    if (!real('expiresAt')) problems.add('no-end');
    else if (real('approvedAt')) {
      const days = (Date.parse(field(e, 'expiresAt') as string) - Date.parse(field(e, 'approvedAt') as string)) / 86_400_000;
      if (!(days > 0)) problems.add('no-end');
      else if (days > MAX_EXCEPTION_DAYS) problems.add('too-long');
    }
    if (ids[i] !== undefined && ids.filter((id) => id === ids[i]).length > 1) problems.add('id-used-twice');
    // The approver and the end have words of their own, so the rest is looked at with good ones.
    if (!isPlainObject(e) || (fits(UTC, 'approvedAt') && !real('approvedAt')) || !validate(ENTRY, { ...e, approvedBy: 'person:a', expiresAt: '2000-01-01T00:00:00.000Z' }).valid) problems.add('malformed');
    if (!problems.size) { entries.push(structuredClone(e) as unknown as Exception); return; }
    const keep = (key: string, schema: Schema): object => (fits(schema, key) ? { [key]: field(e, key) } : {});
    rejected.push({ position: i + 1, ...keep('id', CODE), ...keep('ruleRef', REF), ...keep('targetRef', REF), ...keep('subject', nullable(SUBJECT)), problems: PROBLEMS.filter((p) => problems.has(p)) });
  });
  return { ...head, entries, rejected };
}
export const contentOf = (document: Baseline | Exceptions): string => digestJson(document);
