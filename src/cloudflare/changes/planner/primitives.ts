// Names, risk classes and schema pieces shared by every change contract.
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import { REF } from '../../architecture/catalog/index.ts';

export const ACTIONS = ['create', 'configure', 'update', 'deploy', 'rollback', 'delete'] as const;
export type Action = (typeof ACTIONS)[number];

export { ENVIRONMENTS, maxRisk, RISKS, riskRank, type Environment, type Risk } from '../../architecture/catalog/index.ts';

export const MANAGERS = ['wrangler', 'api', 'terraform', 'pulumi'] as const;
export type Manager = (typeof MANAGERS)[number];

export const NAME = '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$';
export const BINDING = '^[A-Z][A-Z0-9_]{0,63}$';
export const POINTER_MAX = 1400;
export const HOST = '^(?=.{1,253}$)(?:\\*\\.)?(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$';
export const POINTER = '^(?:/[A-Za-z0-9_.-]{1,220}){0,6}$';
export const MIGRATION = '^\\d{1,9}_[A-Za-z0-9_.-]{1,200}\\.sql$';
export const CODE = '^[A-Z][A-Z0-9_]{1,63}$';
export const TIME = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$';

export const str = (pattern: string, maxLength = 256): Schema => ({ type: 'string', pattern, maxLength });
/** The opaque handle of the catalogue. What follows `ref_` carries no meaning. */
export const ref: Schema = REF;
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

export const handle = (prefix: string, digest: string): string => `ref_${prefix}-${digest.slice(0, 40)}`;
/** A stable handle for a document, from its digest. */
export const refFor = (prefix: string, value: unknown): string => handle(prefix, digestJson(value));
/** A plan runs once, so it is its own idempotency key. */
export const idempotencyOf = (planRef: string): string => digestJson({ plan: planRef });

export type Value = JsonObject;
