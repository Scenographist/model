/** Checks a set of operations before it can be served. Reviewed text and closed schemas only. */
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, checkSchema, isPlainObject, type Schema } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { RISKS, riskRank, type Operation, type Risk } from './contract.ts';
import { cleanText } from './text.ts';

/** Inputs that would turn a typed operation into a general one, or carry a credential. Compared without case or punctuation. */
const FORBIDDEN_FIELDS = new Set(['url', 'uri', 'endpoint', 'host', 'hostname', 'path', 'method', 'header', 'headers', 'body', 'sql', 'query', 'graphql', 'document', 'script', 'code', 'javascript', 'expression', 'eval', 'command', 'cmd', 'args', 'argv', 'shell', 'flags', 'token', 'apikey', 'apitoken', 'secret', 'password', 'credential', 'credentials', 'authorization', 'cookie', 'account', 'accountid', 'zoneid', 'approved', 'approval', 'approvedby', 'policy', 'role', 'actor', 'tenant', 'session', 'sessionid']);
const FORBIDDEN_NAMES = /(^|[._-])(execute|exec|eval|run|proxy|raw|request|fetch|http|sql|graphql|shell|script)($|[._-])/i;
const WORD = '[a-z][a-zA-Z0-9]*(-[a-z0-9]+)*', NAME = new RegExp(`^${WORD}(\\.${WORD})+$`), FIELD = new RegExp(`^${WORD}$`);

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
/** Text in a schema that a model would read. Patterns are for machines. */
function schemaText(schema: unknown, out: string[] = []): string[] {
  if (typeof schema === 'string') out.push(schema);
  else if (Array.isArray(schema)) for (const s of schema) schemaText(s, out);
  else if (isPlainObject(schema)) for (const [k, v] of Object.entries(schema)) if (k !== 'pattern') schemaText(v, out);
  return out;
}
/** `runScript` holds the word `run`. */
const words = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2');
/** Strings and arrays without an upper bound could make a request or a page of any size. */
function unbounded(schema: unknown, at: string, out: string[] = []): string[] {
  if (Array.isArray(schema)) schema.forEach((s, i) => unbounded(s, `${at}/${i}`, out));
  else if (isPlainObject(schema)) {
    const types = [schema['type']].flat();
    if (types.includes('string') && schema['maxLength'] === undefined) out.push(`${at}: a string needs maxLength`);
    if (types.includes('array') && schema['maxItems'] === undefined && schema['items'] !== false) out.push(`${at}: an array needs maxItems`);
    for (const [k, v] of Object.entries(schema)) if (k !== 'const' && k !== 'enum') unbounded(v, `${at}/${k}`, out);
  }
  return out;
}

const props = (s: unknown): Readonly<Record<string, Schema>> => (isPlainObject(s) && isPlainObject(s['properties']) ? s['properties'] as Record<string, Schema> : {});
const required = (s: unknown): readonly unknown[] => (isPlainObject(s) && Array.isArray(s['required']) ? s['required'] : []);
const distinct = (schemas: readonly Schema[]): Schema[] => [...new Map(schemas.map((s) => [canonicalJson(s), s])).values()];

/**
 * One plain object that allows at least what each alternative allows. Several
 * clients drop a tool whose schema has a choice at the top, so the exact
 * alternatives are checked here and not announced.
 */
export function merge(alternatives: readonly Schema[]): Schema {
  const names = [...new Set(alternatives.flatMap((s) => Object.keys(props(s))))].sort();
  return {
    type: 'object', additionalProperties: false, required: names.filter((n) => alternatives.every((s) => required(s).includes(n))),
    properties: Object.fromEntries(names.map((n) => { const o = distinct(alternatives.flatMap((s) => (Object.hasOwn(props(s), n) ? [props(s)[n]!] : []))); return [n, o.length === 1 ? o[0]! : o.every((x) => 'const' in x) ? { enum: o.map((x) => x['const']) } : { anyOf: o }]; })),
  };
}

export function registryProblems(ops: readonly Operation[]): string[] {
  const e: string[] = [], names = new Set<string>(), wires = new Set<string>();
  for (const op of ops) {
    const tool = typeof op?.name === 'string' ? op.name : '?';
    if (!NAME.test(tool) || tool.length > 48) { e.push(`${tool}: the name must look like group.action`); continue; }
    if (FORBIDDEN_NAMES.test(words(tool))) e.push(`${tool}: names a general execution tool`);
    if (names.has(tool)) e.push(`${tool}: listed twice`);
    else if (wires.has(wireName(tool))) e.push(`${tool}: two names become the same tool name`);
    names.add(tool); wires.add(wireName(tool));
    const variants = op.variants ?? [];
    if (!variants.length || new Set(variants.map((v) => v.name)).size !== variants.length || (op.discriminator === null && variants.length > 1)) e.push(`${tool}: needs distinct variants, and a field that selects them`);
    for (const v of variants) {
      const at = `${tool}/${v.name}`;
      if (!FIELD.test(v.name)) e.push(`${at}: the variant name is not a word`);
      if (!RISKS.includes(v.risk)) e.push(`${at}: unknown risk class`);
      if (typeof v.description !== 'string' || !v.description || v.description.length > 300 || /[\n\r]/.test(v.description)) e.push(`${at}: the description must be one line of at most 300 characters`);
      else if (cleanText(v.description).redactions) e.push(`${at}: the description holds hidden characters or something like a secret`);
      if (!Number.isInteger(v.deadlineMs) || v.deadlineMs < 100 || v.deadlineMs > 30_000) e.push(`${at}: the deadline must be 100 to 30000 ms`);
      if (v.windowHours !== null && !(v.windowHours >= 1 && v.windowHours <= 744)) e.push(`${at}: the window must be 1 hour to 31 days`);
      for (const [what, schema] of [['input', v.input], ['output', v.output]] as const) {
        try { checkSchema(schema); } catch (err) { e.push(`${at}: ${what}: ${(err as Error).message}`); continue; }
        e.push(...unbounded(schema, `${at}: ${what}`));
        // Reviewers see the text; what they cannot see is refused here.
        if (schemaText(schema).some((t) => t.length > 300 || /[\n\r]/.test(t) || cleanText(t).redactions)) e.push(`${at}: ${what}: a text in the schema is too long, has several lines, or holds hidden characters or something like a secret`);
      }
      if (!isPlainObject(v.input) || v.input['type'] !== 'object' || 'oneOf' in v.input || 'anyOf' in v.input) e.push(`${at}: the input must be one object`);
      for (const k of ['v', 'requestId', 'target']) if (!Object.hasOwn(props(v.input), k) || !required(v.input).includes(k)) e.push(`${at}: the base field ${k} is missing or optional`);
      if (op.discriminator !== null && props(v.input)[op.discriminator]?.['const'] !== v.name) e.push(`${at}: the field ${op.discriminator} must be fixed to the variant`);
      if ((v.windowHours !== null) !== Object.hasOwn(props(v.input), 'window')) e.push(`${at}: the window field and the window limit do not agree`);
      for (const f of fieldNames(v.input)) if (FORBIDDEN_FIELDS.has(f.toLowerCase().replace(/[^a-z]/g, ''))) e.push(`${at}: the input field ${f} is not allowed`);
    }
  }
  return e;
}

export interface Tool { readonly op: Operation; /** What clients see. */ readonly wire: { readonly name: string; readonly description: string; readonly inputSchema: Schema; readonly outputSchema: Schema }; /** The highest of its variants. */ readonly risk: Risk }
export interface Registry { readonly digest: string; readonly tools: readonly Tool[]; get(name: string): Tool | undefined }

function asTool(op: Operation): Tool {
  const results = distinct(op.variants.flatMap((v) => (v.output['oneOf'] as readonly Schema[] | undefined) ?? [v.output]));
  return {
    op, risk: op.variants.map((v) => v.risk).reduce((a, b) => (riskRank(b) > riskRank(a) ? b : a)),
    wire: { name: wireName(op.name), description: op.variants.map((v) => (op.variants.length > 1 ? `${v.name}: ${v.description}` : v.description)).join(' '), inputSchema: merge(op.variants.map((v) => v.input)), outputSchema: { ...merge(results), ...(results.length > 1 ? { oneOf: results } : {}) } },
  };
}
/** The tool as someone sees it who may use only some variants. Null when there is none. */
export function narrow(tool: Tool, may: (variant: string) => boolean): Tool | null {
  const variants = tool.op.variants.filter((v) => may(v.name));
  return variants.length === tool.op.variants.length ? tool : variants.length ? asTool({ ...tool.op, variants }) : null;
}

/** Compiles a registry, or refuses it. `expected` is the digest that was reviewed, so later edits to a description or schema are caught. */
export function compileRegistry(given: readonly Operation[], expected?: string): Registry {
  const e = registryProblems(given);
  if (e.length) throw new Refusal('REGISTRY_INVALID', e);
  const ops = (structuredClone(given) as Operation[]).sort((a, b) => (a.name < b.name ? -1 : 1));
  const digest = digestJson(ops);
  if (expected !== undefined && digest !== expected) throw new Refusal('REGISTRY_CHANGED', 'the operations are not the reviewed ones');
  const tools = ops.map(asTool);
  const byName = new Map(tools.flatMap((t) => [[t.op.name, t], [t.wire.name, t]] as const));
  return { digest, tools, get: (n) => byName.get(n) };
}

/** The parts of the #73 catalogue that are read here, by shape, so that this file needs no import from it. */
export interface CatalogLike {
  readonly operations: readonly { readonly tool: string; readonly variant: string; readonly discriminator: string | null; readonly description: string; readonly inputSchema: Schema; readonly outputSchema: Schema; readonly risk: Readonly<Record<string, Risk>>; readonly windowHours: number | null; readonly budget: { readonly deadlineMs: number } }[];
  readonly tools: readonly { readonly name: string; readonly variants: readonly string[] }[];
}
/** The callable operations of a catalogue. A disabled or unreviewed variant is not among them. */
export const fromCatalog = (c: CatalogLike, environment: string): Operation[] => c.tools.map((t) => {
  const own = c.operations.filter((o) => o.tool === t.name && t.variants.includes(o.variant));
  return { name: t.name, discriminator: own[0]?.discriminator ?? null, variants: own.map((o) => ({ name: o.variant, description: o.description, risk: o.risk[environment]!, input: o.inputSchema, output: o.outputSchema, windowHours: o.windowHours, deadlineMs: o.budget.deadlineMs })) };
});
