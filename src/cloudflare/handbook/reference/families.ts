import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isPlainObject, type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { list, object, text } from '../../architecture/catalog/index.ts';

export const FAMILIES_SCHEMA = 'sceno.model.cloudflare.tool-families/v1';
export interface PlannedTool { readonly tool: string; readonly issue: number; readonly purpose: string }
export interface Families {
  readonly schema: typeof FAMILIES_SCHEMA;
  readonly source: string;
  readonly families: readonly { readonly name: string; readonly title: string; readonly tools: readonly PlannedTool[] }[];
  /** Words that people use, with the operation they mean. They cannot be called. */
  readonly aliases: readonly { readonly words: string; readonly operation: string }[];
  readonly unsupported: readonly { readonly action: string; readonly instead: string }[];
}

const TOOL = '[a-z][a-zA-Z0-9]*\\.[a-z][a-zA-Z0-9]*';
const LINE = text('^[^\\n]+$', 200);
const SCHEMA: Schema = object({
  schema: { const: FAMILIES_SCHEMA }, source: text('^https://github\\.com/Scenographist/model/issues/[0-9]+$', 100),
  families: list(object({ name: text('^[a-z]+$', 30), title: LINE, tools: list(object({ tool: text(`^${TOOL}$`, 64), issue: { type: 'integer', minimum: 1 }, purpose: LINE }), 50) }), 20),
  aliases: list(object({ words: LINE, operation: text(`^${TOOL}(/[a-z][a-z0-9-]*)?$`, 100) }), 100),
  unsupported: list(object({ action: LINE, instead: LINE }), 50),
});

export function readFamilies(given: unknown): Families {
  const { valid, errors } = validate(SCHEMA, given);
  if (!valid || !isPlainObject(given)) throw new Refusal('INVALID_FAMILIES', errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.keyword}`));
  const f = given as unknown as Families;
  const twice = (all: readonly string[]): string[] => all.filter((x, i) => all.indexOf(x) !== i);
  const tools = f.families.flatMap((x) => x.tools.map((t) => t.tool));
  const repeated = [...twice(f.families.map((x) => x.name)), ...twice(tools), ...twice(f.aliases.map((a) => a.words.toLowerCase()))];
  if (repeated.length) throw new Refusal('INVALID_FAMILIES', repeated.map((r) => `${r} is listed twice`));
  // An alias that is also the name of a tool would hide which of the two can be called.
  const confusing = f.aliases.filter((a) => tools.includes(a.words) || !tools.includes(a.operation.split('/')[0]!));
  if (confusing.length) throw new Refusal('INVALID_FAMILIES', confusing.map((a) => `the alias "${a.words}" must stand for a listed tool and not be one`));
  return f;
}
const FILE = fileURLToPath(new URL('../../../../contracts/cloudflare/handbook/reference/families.v1.json', import.meta.url));
export const loadFamilies = (): Families => readFamilies(JSON.parse(readFileSync(FILE, 'utf8')));
