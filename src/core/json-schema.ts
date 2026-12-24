// A closed JSON Schema subset with no dependencies. It is a TypeScript port of
// the product's scripts/intelligence/json-schema.mjs at the product pin and
// keeps its rule codes. It is stricter in two corners: a $ref cannot name an
// inherited property, and const and enum may hold only JSON at every depth.
// Error paths escape ~ and / as JSON Pointer requires.
//
// A schema is refused before any value is read when it has an unknown keyword,
// an open object or array, no constraint, a malformed keyword or a bad $ref.
import { types as utilTypes } from 'node:util';

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type JsonObject = { readonly [key: string]: unknown };
export type Schema = JsonObject;

export interface SchemaIssue {
  /** JSON pointer into the value. */
  readonly path: string;
  readonly keyword: string;
  readonly message: string;
}

const ANNOTATIONS = ['$schema', '$id', '$comment', 'title', 'description'];
const KEYWORDS = new Set([
  ...ANNOTATIONS, '$defs', '$ref', 'type', 'const', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'prefixItems',
  'minItems', 'maxItems', 'uniqueItems', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'oneOf', 'anyOf',
]);
const TYPES = new Set<unknown>(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const CONSTRAINING = ['type', 'const', 'enum', '$ref', 'oneOf', 'anyOf'];

export class SchemaError extends Error {
  readonly code: string;
  readonly path: string;
  constructor(code: string, path: string, message: string) {
    super(`${code} at ${path}: ${message}`);
    this.name = 'SchemaError';
    this.code = code;
    this.path = path;
  }
}

export class ValidationError extends Error {
  readonly code = 'SCHEMA_VIOLATION';
  readonly errors: readonly SchemaIssue[];
  constructor(label: string, errors: readonly SchemaIssue[]) {
    const shown = errors.slice(0, 5).map((e) => `${e.path || '/'} ${e.message}`).join('; ');
    super(`SCHEMA_VIOLATION: ${label}: ${shown}${errors.length > 5 ? `; and ${errors.length - 5} more` : ''}`);
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

/** Only enumerable data properties with string keys, as JSON.parse makes them. */
const ownDataOnly = (v: object): boolean => Reflect.ownKeys(v).every((k) => {
  if (typeof k !== 'string') return false;
  const d = Reflect.getOwnPropertyDescriptor(v, k);
  return d !== undefined && 'value' in d && (d.enumerable === true || (k === 'length' && Array.isArray(v)));
});

/** A plain data object: no Proxy, getter, symbol key or custom prototype. */
export function isPlainObject(v: unknown): v is JsonObject {
  if (v === null || typeof v !== 'object' || Array.isArray(v) || utilTypes.isProxy(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return (proto === Object.prototype || proto === null) && ownDataOnly(v);
}

/** A plain array with exactly the indexes 0..length-1. */
export function isDenseArray(v: unknown): v is readonly unknown[] {
  if (!Array.isArray(v) || utilTypes.isProxy(v) || Object.getPrototypeOf(v) !== Array.prototype) return false;
  const keys = Reflect.ownKeys(v);
  if (keys.length !== v.length + 1) return false;
  for (let i = 0; i < v.length; i++) if (keys[i] !== String(i)) return false;
  return ownDataOnly(v);
}

/**
 * JSON text with keys sorted at every depth. Throws on anything JSON cannot hold.
 * The text is written here, because an object always lists number-like keys first
 * and in numeric order, however they were added.
 */
export function canonicalJson(value: unknown, indent = 0): string {
  const write = (v: unknown, depth: number): string => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new TypeError('canonicalJson: a number must be finite');
      return JSON.stringify(v);
    }
    const group = (open: string, items: readonly string[], close: string): string => {
      if (!items.length || !indent) return open + items.join(',') + close;
      const line = (d: number): string => `\n${' '.repeat(indent * d)}`;
      return open + items.map((x) => line(depth + 1) + x).join(',') + line(depth) + close;
    };
    if (isDenseArray(v)) return group('[', v.map((x) => write(x, depth + 1)), ']');
    if (isPlainObject(v)) return group('{', Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${indent ? ' ' : ''}${write(v[k], depth + 1)}`), '}');
    throw new TypeError('canonicalJson: not a JSON value');
  };
  return write(value, 0);
}

function typeOf(v: unknown): string | null {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'number') return Number.isFinite(v) ? 'number' : null;
  return isPlainObject(v) ? 'object' : null;
}

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function resolveRef(root: Schema, ref: unknown, path: string): Schema {
  if (ref === '#') return root;
  const name = /^#\/\$defs\/([^/~]+)$/.exec(typeof ref === 'string' ? ref : '')?.[1];
  if (name === undefined) throw new SchemaError('UNSUPPORTED_REF', path, 'only "#" and "#/$defs/<name>" are supported');
  const defs = root['$defs'];
  const target = isPlainObject(defs) && Object.hasOwn(defs, name) ? defs[name] : undefined;
  if (!isPlainObject(target)) throw new SchemaError('UNRESOLVED_REF', path, `${String(ref)} names no definition`);
  return target;
}

function checkNode(root: Schema, schema: unknown, path: string): void {
  if (!isPlainObject(schema)) throw new SchemaError('UNCONSTRAINED_SCHEMA', path, 'a schema must be an object');
  const has = (k: string): boolean => Object.hasOwn(schema, k);
  const bad = (keyword: string, message: string): SchemaError => new SchemaError('BAD_SCHEMA', `${path}/${keyword}`, message);
  for (const key of Object.keys(schema)) if (!KEYWORDS.has(key)) throw new SchemaError('UNSUPPORTED_KEYWORD', path, `keyword ${JSON.stringify(key)} is not implemented`);
  if (!CONSTRAINING.some(has)) throw new SchemaError('UNCONSTRAINED_SCHEMA', path, `needs one of ${CONSTRAINING.join(', ')}`);

  let types: readonly unknown[] = [];
  if (has('type')) {
    types = Array.isArray(schema['type']) ? schema['type'] : [schema['type']];
    if (!types.length || types.some((t) => !TYPES.has(t)) || new Set(types).size !== types.length) throw bad('type', 'must be a type name or a list of distinct type names');
  }
  if (has('$ref')) resolveRef(root, schema['$ref'], `${path}/$ref`);
  if (has('enum') && (!isDenseArray(schema['enum']) || !schema['enum'].length)) throw bad('enum', 'must be a non-empty list');
  for (const key of ['const', 'enum']) {
    if (!has(key)) continue;
    try { canonicalJson(schema[key]); } catch { throw bad(key, 'must be a JSON value'); }
  }

  if (types.includes('object') || ['properties', 'required', 'additionalProperties'].some(has)) {
    if (schema['additionalProperties'] !== false) throw new SchemaError('OPEN_OBJECT', path, 'an object schema must set additionalProperties: false');
    if (!types.includes('object')) throw bad('type', 'must list the type object');
    const properties = has('properties') ? schema['properties'] : {};
    if (!isPlainObject(properties)) throw bad('properties', 'must be an object');
    if (has('required')) {
      const req = schema['required'];
      if (!isDenseArray(req) || req.some((r) => typeof r !== 'string') || new Set(req).size !== req.length) throw bad('required', 'must be a list of distinct names');
      for (const r of req) if (!Object.hasOwn(properties, r as string)) throw bad('required', `${JSON.stringify(r)} is not a declared property`);
    }
    for (const name of Object.keys(properties)) checkNode(root, properties[name], `${path}/properties/${name}`);
  }
  if (has('prefixItems')) {
    const prefix = schema['prefixItems'];
    if (!isDenseArray(prefix) || !prefix.length) throw bad('prefixItems', 'must be a non-empty list of schemas');
    prefix.forEach((s, i) => checkNode(root, s, `${path}/prefixItems/${i}`));
  }
  if (has('items')) {
    if (schema['items'] === false) {
      if (!has('prefixItems')) throw bad('items', '`false` is only supported after prefixItems');
    } else checkNode(root, schema['items'], `${path}/items`);
  }
  for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength']) if (has(key) && !isCount(schema[key])) throw bad(key, 'must be a non-negative integer');
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum']) if (has(key) && typeOf(schema[key]) !== 'number') throw bad(key, 'must be a number');
  if (has('uniqueItems') && typeof schema['uniqueItems'] !== 'boolean') throw bad('uniqueItems', 'must be true or false');
  if (has('pattern')) {
    if (typeof schema['pattern'] !== 'string') throw bad('pattern', 'must be a string');
    try { new RegExp(schema['pattern'], 'u'); } catch { throw bad('pattern', 'is not a valid regular expression'); }
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (!has(key)) continue;
    const list = schema[key];
    if (!isDenseArray(list) || !list.length) throw bad(key, 'must be a non-empty list of schemas');
    list.forEach((s, i) => checkNode(root, s, `${path}/${key}/${i}`));
  }
  if (types.includes('array') || has('prefixItems') || has('items')) {
    if (!has('items')) throw new SchemaError('OPEN_ARRAY', path, 'an array schema must set items');
    if (!types.includes('array')) throw bad('type', 'must list the type array');
  }
  if (has('$defs')) {
    if (schema !== root) throw bad('$defs', 'is only supported at the root of the schema');
    const defs = schema['$defs'];
    if (!isPlainObject(defs)) throw bad('$defs', 'must be an object');
    for (const [name, s] of Object.entries(defs)) checkNode(root, s, `${path}/$defs/${name}`);
  }
}

/** The $ref targets a schema reaches while still at the same value. */
function sameValueRefs(schema: unknown, out: string[] = []): string[] {
  if (!isPlainObject(schema)) return out;
  if (typeof schema['$ref'] === 'string') out.push(schema['$ref']);
  for (const key of ['oneOf', 'anyOf']) for (const s of (schema[key] as readonly unknown[] | undefined) ?? []) sameValueRefs(s, out);
  return out;
}

function checkRefCycles(root: Schema): void {
  const state = new Map<string, 'open' | 'done'>();
  const visitRef = (ref: string): void => {
    if (state.get(ref) === 'done') return;
    if (state.get(ref) === 'open') throw new SchemaError('REF_CYCLE', '#', `${ref} refers back to itself without reading into the value`);
    state.set(ref, 'open');
    for (const next of sameValueRefs(resolveRef(root, ref, ref))) visitRef(next);
    state.set(ref, 'done');
  };
  // The root itself counts as open while its own references are followed.
  state.set('#', 'open');
  for (const ref of sameValueRefs(root)) visitRef(ref);
  state.set('#', 'done');
  for (const name of Object.keys((root['$defs'] as JsonObject | undefined) ?? {})) visitRef(`#/$defs/${name}`);
}

/** Throws a SchemaError unless every part of the schema is implemented and closed. */
export function checkSchema(schema: unknown): asserts schema is Schema {
  if (!isPlainObject(schema)) throw new SchemaError('UNCONSTRAINED_SCHEMA', '#', 'a schema must be an object');
  checkNode(schema, schema, '#');
  checkRefCycles(schema);
}

const matchesType = (name: unknown, value: unknown): boolean => {
  const actual = typeOf(value);
  return name === 'integer' ? actual === 'number' && Number.isInteger(value) : actual === name;
};

const textOf = (v: unknown): string | null => {
  try { return canonicalJson(v); } catch { return null; }
};

function visit(root: Schema, schema: Schema, value: unknown, path: string, errors: SchemaIssue[]): void {
  const fail = (keyword: string, message: string): void => { errors.push({ path, keyword, message }); };
  const has = (k: string): boolean => Object.hasOwn(schema, k);
  const num = (k: string): number => schema[k] as number;
  const actual = typeOf(value);
  if (actual === null || (actual === 'array' && !isDenseArray(value))) return fail('type', 'is not a JSON value');
  if (has('$ref')) visit(root, resolveRef(root, schema['$ref'], path), value, path, errors);
  if (has('type')) {
    const types: readonly unknown[] = Array.isArray(schema['type']) ? schema['type'] : [schema['type']];
    if (!types.some((t) => matchesType(t, value))) fail('type', `must be ${types.join(' or ')}, found ${actual}`);
  }
  if (has('const') && textOf(value) !== canonicalJson(schema['const'])) fail('const', `must be ${JSON.stringify(schema['const'])}`);
  if (has('enum')) {
    const text = textOf(value);
    const allowed = schema['enum'] as readonly unknown[];
    if (!allowed.some((e) => canonicalJson(e) === text)) fail('enum', `must be one of ${JSON.stringify(allowed)}`);
  }
  if (isPlainObject(value) && schema['additionalProperties'] === false) {
    const properties = (schema['properties'] ?? {}) as Readonly<Record<string, Schema>>;
    for (const name of (schema['required'] ?? []) as readonly string[]) if (!Object.hasOwn(value, name)) fail('required', `is missing required property ${JSON.stringify(name)}`);
    for (const name of Object.keys(value)) {
      const sub = Object.hasOwn(properties, name) ? properties[name] : undefined;
      if (sub) visit(root, sub, value[name], `${path}/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`, errors);
      else fail('additionalProperties', `has undeclared property ${JSON.stringify(name)}`);
    }
  }
  if (isDenseArray(value)) {
    const prefix = (schema['prefixItems'] ?? []) as readonly Schema[];
    value.forEach((item, i) => {
      const sub = prefix[i] ?? schema['items'];
      if (sub === false) errors.push({ path: `${path}/${i}`, keyword: 'items', message: 'is beyond the last allowed item' });
      else if (sub !== undefined) visit(root, sub as Schema, item, `${path}/${i}`, errors);
    });
    if (has('minItems') && value.length < num('minItems')) fail('minItems', `must have at least ${num('minItems')} item(s), found ${value.length}`);
    if (has('maxItems') && value.length > num('maxItems')) fail('maxItems', `must have at most ${num('maxItems')} item(s), found ${value.length}`);
    if (schema['uniqueItems'] === true) {
      const texts = value.map(textOf);
      if (!texts.includes(null) && new Set(texts).size !== texts.length) fail('uniqueItems', 'must not repeat an item');
    }
  }
  if (typeof value === 'string') {
    const length = [...value].length;
    if (has('minLength') && length < num('minLength')) fail('minLength', `must be at least ${num('minLength')} character(s)`);
    if (has('maxLength') && length > num('maxLength')) fail('maxLength', `must be at most ${num('maxLength')} character(s)`);
    if (has('pattern') && !new RegExp(schema['pattern'] as string, 'u').test(value)) fail('pattern', `must match ${String(schema['pattern'])}`);
  }
  if (typeof value === 'number') {
    if (has('minimum') && value < num('minimum')) fail('minimum', `must be at least ${num('minimum')}`);
    if (has('maximum') && value > num('maximum')) fail('maximum', `must be at most ${num('maximum')}`);
    if (has('exclusiveMinimum') && value <= num('exclusiveMinimum')) fail('exclusiveMinimum', `must be more than ${num('exclusiveMinimum')}`);
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (!has(key)) continue;
    const passing = (schema[key] as readonly Schema[]).filter((s) => {
      const sub: SchemaIssue[] = [];
      visit(root, s, value, path, sub);
      return sub.length === 0;
    }).length;
    if (key === 'oneOf' && passing !== 1) fail('oneOf', `must match exactly one alternative, matched ${passing}`);
    if (key === 'anyOf' && passing === 0) fail('anyOf', 'must match at least one alternative');
  }
}

/** Throws a SchemaError when the schema is refused; otherwise lists what is wrong with the value. */
export function validate(schema: unknown, value: unknown): { valid: boolean; errors: SchemaIssue[] } {
  checkSchema(schema);
  const errors: SchemaIssue[] = [];
  visit(schema, schema, value, '', errors);
  return { valid: errors.length === 0, errors };
}

/** Returns the value, typed by the caller, or throws a ValidationError naming `label`. */
export function assertValid<T>(schema: unknown, value: unknown, label = 'value'): T {
  const { valid, errors } = validate(schema, value);
  if (!valid) throw new ValidationError(label, errors);
  return value as T;
}
