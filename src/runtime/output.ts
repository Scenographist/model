// Structured output. Grammar-constrained decoding only shapes text, so the
// result is parsed and checked here against a schema the backend cannot touch.
import { validate, type Schema } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { parseStrictJson } from './strict-json.ts';

export type OutputSpec =
  | { readonly kind: 'text' }
  | { readonly kind: 'json'; readonly schema: Schema }
  /** The model must answer {"tool": name, "arguments": {...}} for one of these argument schemas. */
  | { readonly kind: 'tool'; readonly tools: Readonly<Record<string, Schema>> };

export type Output =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'json'; readonly value: unknown }
  | { readonly kind: 'tool'; readonly tool: string; readonly arguments: unknown };

/** The JSON schema for an output, or null for plain text. */
export function outputSchema(spec: OutputSpec): Schema | null {
  if (spec.kind === 'text') return null;
  if (spec.kind === 'json') return spec.schema;
  const names = Object.keys(spec.tools);
  if (!names.length) throw new Refusal('INVALID_REQUEST', 'a tool request needs at least one tool');
  return {
    oneOf: names.map((name) => {
      // A reference would point at the wrapper here and at the tool in parseOutput().
      if (/"\$(?:ref|defs)":/.test(JSON.stringify(spec.tools[name]))) throw new Refusal('INVALID_REQUEST', 'tool argument schemas cannot use $ref or $defs');
      return { type: 'object', additionalProperties: false, required: ['tool', 'arguments'], properties: { tool: { const: name }, arguments: spec.tools[name] } };
    }),
  };
}

export function parseOutput(spec: OutputSpec, text: string): Output {
  if (spec.kind === 'text') return { kind: 'text', text };
  const value = parseStrictJson(text);
  if (spec.kind === 'json') {
    const { valid, errors } = validate(spec.schema, value);
    // Values are left out of the message: it may end up in a log.
    if (!valid) throw new Refusal('OUTPUT_SCHEMA', errors.slice(0, 5).map((e) => `${e.path || '/'} fails ${e.keyword}`));
    return { kind: 'json', value };
  }
  const v = value as { tool?: unknown; arguments?: unknown } | null;
  const shaped = v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === 'arguments,tool';
  if (!shaped || typeof v.tool !== 'string') throw new Refusal('OUTPUT_SCHEMA', 'a tool call must have exactly tool and arguments');
  const schema = Object.hasOwn(spec.tools, v.tool) ? spec.tools[v.tool] : undefined;
  if (!schema) throw new Refusal('UNKNOWN_TOOL', 'the model named a tool that was not offered');
  const { valid, errors } = validate(schema, v.arguments);
  if (!valid) throw new Refusal('INVALID_TOOL_ARGUMENTS', errors.slice(0, 5).map((e) => `${e.path || '/'} fails ${e.keyword}`));
  return { kind: 'tool', tool: v.tool, arguments: v.arguments };
}
