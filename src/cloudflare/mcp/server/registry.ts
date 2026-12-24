/** Checks a set of operations before it can be served. Reviewed text and closed schemas only. */
import { digestJson } from '../../../core/digest.ts';
import { checkSchema, isPlainObject, type Schema } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { RISKS, resultSchema, type Operation } from './contract.ts';
import { cleanText } from './text.ts';

/** Inputs that would turn a typed operation into a general one, or carry a credential. Compared without case or punctuation. */
const FORBIDDEN_FIELDS = new Set(['url', 'uri', 'endpoint', 'host', 'hostname', 'path', 'method', 'header', 'headers', 'body', 'sql', 'query', 'graphql', 'document', 'script', 'code', 'javascript', 'expression', 'eval', 'command', 'cmd', 'args', 'argv', 'shell', 'flags', 'token', 'apikey', 'apitoken', 'secret', 'password', 'credential', 'credentials', 'authorization', 'cookie', 'account', 'accountid', 'zoneid', 'approved', 'approval', 'approvedby', 'policy', 'role', 'actor', 'tenant', 'session', 'sessionid']);
const FORBIDDEN_NAMES = /(^|[._-])(execute|exec|eval|run|proxy|raw|request|fetch|http|sql|graphql|shell|script)($|[._-])/i;
const NAME = /^[a-z][a-z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;

/**
 * Some clients accept only letters, digits, `_` and `-` in a tool name, so the
 * dots in a logical name become underscores on the wire.
 */
export const wireName = (name: string): string => name.replaceAll('.', '_');

function fieldNames(schema: unknown, out: string[] = []): string[] {
  if (Array.isArray(schema)) for (const s of schema) fieldNames(s, out);
  else if (isPlainObject(schema)) for (const [k, v] of Object.entries(schema)) {
    if (k === 'properties' && isPlainObject(v)) out.push(...Object.keys(v));
    if (k !== 'const' && k !== 'enum') fieldNames(v, out);
  }
  return out;
}
/** Strings and arrays without an upper bound could make a request or a page of any size. */
function unbounded(schema: unknown, at: string, out: string[] = []): string[] {
  if (Array.isArray(schema)) schema.forEach((s, i) => unbounded(s, `${at}/${i}`, out));
  else if (isPlainObject(schema)) {
    const types = [schema['type']].flat();
    if (types.includes('string') && schema['maxLength'] === undefined && !String(schema['pattern'] ?? '').match(/^\^.*\{\d+(,\d+)?\}.*\$$/)) out.push(`${at}: a string needs maxLength`);
    if (types.includes('array') && schema['maxItems'] === undefined && schema['items'] !== false) out.push(`${at}: an array needs maxItems`);
    for (const [k, v] of Object.entries(schema)) if (k !== 'const' && k !== 'enum') unbounded(v, `${at}/${k}`, out);
  }
  return out;
}

export function registryProblems(ops: readonly Operation[]): string[] {
  const e: string[] = [], names = new Set<string>(), wires = new Set<string>();
  for (const op of ops) {
    const at = typeof op?.name === 'string' ? op.name : '?';
    if (!NAME.test(at) || at.length > 48) { e.push(`${at}: the name must look like group.action`); continue; }
    if (FORBIDDEN_NAMES.test(at)) e.push(`${at}: names a general execution tool`);
    if (names.has(at)) e.push(`${at}: listed twice`);
    if (wires.has(wireName(at))) e.push(`${at}: two names become the same tool name`);
    names.add(at); wires.add(wireName(at));
    if (!RISKS.includes(op.risk)) e.push(`${at}: unknown risk class`);
    for (const [what, text, max] of [['title', op.title, 80], ['description', op.description, 400]] as const) {
      if (typeof text !== 'string' || !text || text.length > max || /[\n\r]/.test(text)) e.push(`${at}: the ${what} must be one line of at most ${max} characters`);
      else if (cleanText(text).redactions) e.push(`${at}: the ${what} holds hidden characters or something like a secret`);
    }
    for (const [what, schema] of [['input', op.input], ['data', op.data]] as const) {
      try { checkSchema(schema); } catch (err) { e.push(`${at}: ${what}: ${(err as Error).message}`); continue; }
      e.push(...unbounded(schema, `${at}: ${what}`));
    }
    const props = isPlainObject(op.input) && isPlainObject(op.input['properties']) ? op.input['properties'] : {}, req = isPlainObject(op.input) && Array.isArray(op.input['required']) ? op.input['required'] : [];
    // Several clients drop a tool whose input is not a plain object at the top.
    if (!isPlainObject(op.input) || op.input['type'] !== 'object' || 'oneOf' in op.input || 'anyOf' in op.input) e.push(`${at}: the input must be one object, with variants below the top level`);
    for (const k of ['v', 'requestId', 'target']) if (!Object.hasOwn(props, k) || !req.includes(k)) e.push(`${at}: the base field ${k} is missing or optional`);
    for (const f of fieldNames(op.input)) if (FORBIDDEN_FIELDS.has(f.toLowerCase().replace(/[^a-z]/g, ''))) e.push(`${at}: the input field ${f} is not allowed`);
  }
  return e;
}

export interface Registry { readonly digest: string; readonly ops: readonly Operation[]; get(name: string): Operation | undefined; output(op: Operation): Schema }

/** Compiles a registry, or refuses it. `expected` is the digest that was reviewed, so later edits to a description or schema are caught. */
export function compileRegistry(given: readonly Operation[], expected?: string): Registry {
  const e = registryProblems(given);
  if (e.length) throw new Refusal('REGISTRY_INVALID', e);
  const ops = given.map((o) => structuredClone(o) as Operation).sort((a, b) => (a.name < b.name ? -1 : 1));
  const digest = digestJson(ops);
  if (expected !== undefined && digest !== expected) throw new Refusal('REGISTRY_CHANGED', 'the operations are not the reviewed ones');
  const byName = new Map(ops.flatMap((o) => [[o.name, o], [wireName(o.name), o]] as const)), outputs = new Map(ops.map((o) => [o.name, resultSchema(o.data)]));
  for (const [name, s] of outputs) try { checkSchema(s); } catch (err) { throw new Refusal('REGISTRY_INVALID', `${name}: ${(err as Error).message}`); }
  return { digest, ops, get: (n) => byName.get(n), output: (o) => outputs.get(o.name)! };
}
