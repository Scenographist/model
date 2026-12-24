// Names, risk classes and schema pieces shared by every change contract.
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject, Schema } from '../../../core/json-schema.ts';

export const ACTIONS = ['create', 'configure', 'update', 'deploy', 'rollback', 'delete'] as const;
export type Action = (typeof ACTIONS)[number];
export const ENVIRONMENTS = ['development', 'preview', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/** Policy classes from issue 62, weakest first. */
export const RISKS = ['R', 'S', 'L', 'D', 'H', 'X'] as const;
export type Risk = (typeof RISKS)[number];
export const riskRank = (r: Risk): number => RISKS.indexOf(r);
export const maxRisk = (...risks: readonly Risk[]): Risk => risks.reduce((a, b) => (riskRank(b) > riskRank(a) ? b : a), 'R');

export const MANAGERS = ['wrangler', 'api', 'terraform', 'pulumi'] as const;
export type Manager = (typeof MANAGERS)[number];

/** Opaque handle: a kind prefix, then characters that carry no meaning. */
export const REF = '^[a-z][a-z0-9]{1,15}_[a-z0-9]{4,64}$';
export const NAME = '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$';
export const BINDING = '^[A-Z][A-Z0-9_]{0,63}$';
export const HOST = '^(?=.{1,253}$)(?:\\*\\.)?(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$';
export const POINTER = '^(?:/[A-Za-z0-9_.-]{1,200}){0,6}$';
export const MIGRATION = '^\\d{1,9}_[A-Za-z0-9_.-]{1,200}\\.sql$';
export const CODE = '^[A-Z][A-Z0-9_]{1,63}$';
export const TIME = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$';

export const str = (pattern: string, maxLength = 256): Schema => ({ type: 'string', pattern, maxLength });
export const ref: Schema = str(REF, 81);
export const name: Schema = str(NAME, 63);
export const hex64: Schema = str('^[0-9a-f]{64}$', 64);
export const gitSha: Schema = str('^[0-9a-f]{40}$', 40);
export const time: Schema = str(TIME, 24);
export const date: Schema = str('^\\d{4}-\\d{2}-\\d{2}$', 10);
export const bool: Schema = { type: 'boolean' };
export const int = (minimum: number, maximum: number): Schema => ({ type: 'integer', minimum, maximum });
export const oneOf = (...values: readonly (string | number | boolean | null)[]): Schema => ({ enum: values });
export const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: 'null' }] });
export const list = (items: Schema, maxItems: number, minItems = 0): Schema => ({ type: 'array', items, minItems, maxItems });
export const set = (items: Schema, maxItems: number, minItems = 0): Schema => ({ ...list(items, maxItems, minItems), uniqueItems: true });
/** A closed object. Every property is required unless it is named in `optional`. */
export const obj = (properties: Readonly<Record<string, Schema>>, optional: readonly string[] = []): Schema =>
  ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties).filter((k) => !optional.includes(k)) });

export const constant = (value: string | number | boolean | null): Schema => ({ const: value });

/** The digest of a resource that does not exist. */
export const ABSENT = digestJson(null);
/** Milliseconds of an ISO time, or NaN. Only the exact form `Date` prints is accepted. */
export const parseTime = (value: string): number => {
  const ms = Date.parse(value);
  return Number.isNaN(ms) || new Date(ms).toISOString() !== value ? Number.NaN : ms;
};
export const iso = (ms: number): string => new Date(ms).toISOString();

/** A stable handle for a document, from its digest. */
export const refFor = (prefix: string, value: unknown): string => `${prefix}_${digestJson(value).slice(0, 40)}`;

export type Value = JsonObject;
