// Checks on schemas and text that go beyond the closed JSON Schema subset.
import { canonicalJson, isPlainObject, type JsonObject, type Schema } from '../../../core/json-schema.ts';
import { REF, UTC } from './primitives.ts';

export const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const deepFreeze = <T>(v: T): T => { if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(deepFreeze); } return v; };

export const properties = (s: unknown): Readonly<Record<string, Schema>> => (isPlainObject(s) && isPlainObject(s['properties']) ? (s['properties'] as Record<string, Schema>) : {});
/** A property by its own name, so that `constructor` finds nothing. */
export const property = (s: unknown, name: string): Schema | undefined => { const p = properties(s); return Object.hasOwn(p, name) ? p[name] : undefined; };
export const required = (s: Schema): readonly string[] => (Array.isArray(s['required']) ? (s['required'] as string[]) : []);

export const CAPS = Object.freeze({ textLength: 4096, items: 1000, properties: 60, pattern: 200, repeats: 2, options: 3, description: 200, depth: 40 });

const words = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const SECRETS = ['token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'credential', 'credentials', 'apikey', 'cookie', 'cookies', 'jwt', 'bearer', 'passphrase'];
/** Two words that mean a secret together, however they are written. */
const JOINED = ['apikey', 'privatekey', 'accesskey', 'signingkey', 'connectionstring'];
const INPUTS = [...SECRETS, 'url', 'urls', 'uri', 'path', 'host', 'hostname', 'endpoint', 'method', 'header', 'headers', 'body', 'raw', 'sql', 'graphql', 'query', 'command', 'cmd', 'args', 'argv', 'flag', 'flags', 'code', 'script', 'expression', 'template', 'approved', 'approver', 'approval', 'grant', 'risk', 'role'];
const OUTPUTS = [...SECRETS, 'raw', 'body', 'header', 'headers', 'email', 'emails', 'sql', 'graphql'];
/** What may follow a word like `token` in an output: a fact about it, not the thing. */
const FACTS = ['ref', 'refs', 'status', 'state', 'count', 'counts', 'kind', 'expiry', 'health'];

const isRef = (s: unknown): boolean => same(s, REF) || (isPlainObject(s) && s['type'] === 'array' && same(s['items'] ?? null, REF));
const isWord = (s: unknown): boolean => isPlainObject(s) && ('enum' in s || 'const' in s);
const isFact = (s: unknown): boolean => isRef(s) || isWord(s) || same(s, UTC) || (isPlainObject(s) && ['integer', 'number', 'boolean'].includes(s['type'] as string));

/**
 * Whether a field could carry something that must not pass. A true reference is
 * opaque, so `planRef` and `grantRef` are fine, but only with the shared schema.
 */
export function forbiddenField(name: string, schema: unknown, side: 'input' | 'output'): boolean {
  const w = words(name);
  const last = w.at(-1) ?? '';
  if (((last === 'ref' || last === 'refs') && isRef(schema)) || (side === 'output' && FACTS.includes(last) && isFact(schema))) return false;
  if (name === 'templateId' && isWord(schema)) return false; // one of the reviewed templates
  const joined = w.join('');
  if (/^(account|zone)s?(id|ids|tag|tags|number|name|names)?$/.test(joined)) return true;
  if (/^(account|zone)s?refs?$/.test(joined) || /(account|zone)s?(id|ids|tag|tags)$/.test(joined)) return true;
  return w.some((x) => (side === 'input' ? INPUTS : OUTPUTS).includes(x)) || holdsSecret(name);
}
/** Whether a name says that it holds a secret. */
export const holdsSecret = (name: string): boolean => { const joined = words(name).join(''); return [...SECRETS, ...JOINED].some((x) => joined.includes(x)); };
/** Whether the provider field that a pointer names may leave the adapter. The name of our own field does not matter. */
export const forbiddenSource = (pointer: string): boolean => pointer.split('/').some((p) => !FACTS.includes(words(p).at(-1) ?? '') && (holdsSecret(p) || words(p).some((x) => OUTPUTS.includes(x))));

/** Text that looks like a provider identifier outside a handle, a token, an address of a person or a home directory. */
const REAL = /(?<![0-9a-f])(?<!\b(?:ref|cur)_)[0-9a-f]{32}(?![0-9a-f])|bearer\s+\S|-----BEGIN|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]|\/(home|Users)\//i;
/** Tokens with a known prefix or shape, and home directories of other systems. */
const TOKENS = /(?<![A-Za-z0-9])(cf[a-z]{1,3}_|gh[opsur]_|github_pat_)[A-Za-z0-9_-]{20}|(?<![A-Za-z0-9])v1\.0-[0-9a-f]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4}|[A-Za-z]:\\{1,2}Users\\|\/root\//;
/** Forty characters of mixed case with a digit, on their own: what an API token of the provider looks like. */
const BARE = /(?<![A-Za-z0-9_-])(?!(?:ref|cur)_)(?=[A-Za-z_-]*[0-9])(?=[a-z0-9_-]*[A-Z])(?=[A-Z0-9_-]*[a-z])[A-Za-z0-9_-]{40}(?![A-Za-z0-9_-])/;
/** Some patterns, not all: a review still has to look. */
export const looksReal = (v: unknown): boolean => { const all = canonicalJson(v); return [REAL, TOKENS, BARE].some((p) => p.test(all)); };

/**
 * Whether a pattern can only take time in proportion to a small power of the
 * text: no repeated group, no look-around or back-reference, few repeats.
 */
export function patternProblem(pattern: string): string | null {
  if (pattern.length > CAPS.pattern) return `a pattern has at most ${CAPS.pattern} characters`;
  if (!pattern.startsWith('^') || !pattern.endsWith('$') || pattern.endsWith('\\$')) return 'a pattern must cover the whole text, from ^ to $';
  const bare = pattern.replace(/\\[pP]\{[^}]*\}|\\./g, (m) => (/^\\[1-9k]/.test(m) ? '\\1' : 'x')).replace(/\[[^\]]*\]/g, 'x');
  if (bare.includes('\\1') || /\(\?(?!:)/.test(bare)) return 'a pattern has no look-around, named group or back-reference';
  let depth = 0;
  for (const c of bare) if (c === '(') depth++; else if (c === ')') depth--; else if (c === '|' && depth === 0) return 'alternatives belong in a group, or ^ and $ do not cover all of them';
  if (/\)([*+]|\{)/.test(bare)) return 'a pattern does not repeat a group';
  if ((bare.match(/\?/g) ?? []).length > CAPS.options || (bare.match(/\(/g) ?? []).length > CAPS.options) return `a pattern has at most ${CAPS.options} groups and ${CAPS.options} optional parts`;
  if ((bare.match(/[*+]|\{\d+,\d*\}/g) ?? []).length > CAPS.repeats) return `a pattern has at most ${CAPS.repeats} open repeats`;
  return null;
}

/** Adds a problem for every place that is open, unbounded or named like something that must not pass. */
export function lintSchema(schema: unknown, side: 'input' | 'output', at: string, out: string[], depth = 0): void {
  if (!isPlainObject(schema)) return;
  if (depth > CAPS.depth) { out.push(`${at}: UNBOUNDED: too deep`); return; }
  const add = (code: string, message: string): void => { out.push(`${at}: ${code}: ${message}`); };
  if ('$ref' in schema || '$defs' in schema) add('SCHEMA_REFERENCE', 'write the schema out in full');
  for (const k of ['title', '$comment', '$id', '$schema']) if (k in schema) add('SCHEMA', `${k} is not used here`);
  if ('description' in schema && !(typeof schema['description'] === 'string' && schema['description'].length <= CAPS.description)) add('UNBOUNDED', `a description has at most ${CAPS.description} characters`);
  const types = Array.isArray(schema['type']) ? schema['type'] : [schema['type']];
  const within = (key: string, max: number): boolean => typeof schema[key] === 'number' && schema[key] <= max;
  if (types.includes('string') && !('enum' in schema) && !('const' in schema) && !within('maxLength', CAPS.textLength)) add('UNBOUNDED', `a string needs maxLength, at most ${CAPS.textLength}`);
  if (types.includes('array') && !within('maxItems', CAPS.items)) add('UNBOUNDED', `a list needs maxItems, at most ${CAPS.items}`);
  if ((types.includes('integer') || types.includes('number')) && !(('minimum' in schema || 'exclusiveMinimum' in schema) && 'maximum' in schema)) add('UNBOUNDED', 'a number needs a minimum and a maximum');
  if (types.includes('string') && !('enum' in schema) && !('const' in schema)) {
    if (typeof schema['pattern'] !== 'string') add('UNBOUNDED', 'a string needs a pattern, an enum or a const');
    else if (/(^|[^\\])(\\\\)*(\.|\\[SDWP]|\[\^)/.test(schema['pattern'].replace(/\[[^\^\]][^\]]*\]/g, 'x'))) add('PATTERN', 'say which characters are allowed, not which are not');
  }
  if (typeof schema['pattern'] === 'string') { const p = patternProblem(schema['pattern']); if (p) add('PATTERN', p); }
  const fields = Object.entries((schema['properties'] ?? {}) as JsonObject);
  if (fields.length > CAPS.properties) add('UNBOUNDED', `an object has at most ${CAPS.properties} fields`);
  for (const [name, s] of fields) {
    if (forbiddenField(name, s, side)) out.push(`${at}/${name}: FORBIDDEN_FIELD: this name is not allowed here`);
    lintSchema(s, side, `${at}/${name}`, out, depth + 1);
  }
  if (isPlainObject(schema['items'])) lintSchema(schema['items'], side, `${at}/*`, out, depth + 1);
  for (const key of ['oneOf', 'anyOf', 'prefixItems']) for (const s of Array.isArray(schema[key]) ? schema[key] : []) lintSchema(s, side, at, out, depth + 1);
}
