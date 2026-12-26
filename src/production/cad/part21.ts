/** A small reader for ISO 10303-21 text, which carries both STEP and IFC. It builds entities, not geometry. */
import { Refusal } from '../../core/refusal.ts';
import { MAX_WORDS } from '../bounded.ts';

export type Value = number | string | null | Ref | Enum | Typed | readonly Value[];
export interface Ref { readonly ref: number }
export interface Enum { readonly enum: string }
export interface Typed { readonly type: string; readonly args: readonly Value[] }
export interface Entity { readonly id: number; /** One type, or several for a complex instance. */ readonly parts: readonly Typed[] }
/** `lacks`: records that ISO 10303-21 wants in the header and that are not there. IfcOpenShell refuses such a file, FreeCAD does not. */
export interface Part21 { readonly schema: string; readonly lacks: readonly string[]; readonly entities: ReadonlyMap<number, Entity> }

const MAX_BYTES = 32 * 1024 * 1024;
const refuse = (why: string): never => { throw new Refusal('MALFORMED_PART21', why); };

export function decodeText(s: string): string {
  return s.replace(/''/g, "'").replace(/\\X2\\((?:[0-9A-F]{4})+)\\X0\\/g, (_, h: string) => h.match(/.{4}/g)!.map((x) => String.fromCharCode(parseInt(x, 16))).join(''))
    .replace(/\\X4\\((?:[0-9A-F]{8})+)\\X0\\/g, (_, h: string) => h.match(/.{8}/g)!.map((x) => String.fromCodePoint(parseInt(x, 16))).join('')).replace(/\\\\/g, '\\');
}

export function parsePart21(text: string): Part21 {
  if (text.length > MAX_BYTES) refuse('the file is too large');
  if (!/^\s*ISO-10303-21;/.test(text) || !/END-ISO-10303-21;\s*$/.test(text)) refuse('not a complete ISO-10303-21 file');
  const schema = /FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/.exec(text)?.[1] ?? refuse('no FILE_SCHEMA');
  const start = text.indexOf('DATA;'), end = text.lastIndexOf('ENDSEC;');
  if (start < 0 || end < start) refuse('no DATA section');
  const s = text.slice(start + 5, end), token = /\s+|\/\*[\s\S]*?\*\/|('(?:[^']|'')*')|#(\d+)|([+-]?\d+(?:\.\d*)?(?:[Ee][+-]?\d+)?)|\.([A-Z0-9_]+)\.|([A-Z][A-Z0-9_]*)|([$*(),;=])/gy;
  const tokens: { k: 'str' | 'ref' | 'num' | 'enum' | 'word' | 'mark'; v: string }[] = [];
  for (let m: RegExpExecArray | null; token.lastIndex < s.length;) {
    const at = token.lastIndex;
    if (tokens.length > MAX_WORDS) refuse(`more than ${MAX_WORDS} words`);
    m = token.exec(s);
    if (!m) { refuse(`unreadable text near "${s.slice(at, at + 20)}"`); break; }
    const [, str, ref, num, en, word, mark] = m;
    if (str !== undefined) tokens.push({ k: 'str', v: str.slice(1, -1) });
    else if (ref !== undefined) tokens.push({ k: 'ref', v: ref });
    else if (num !== undefined) tokens.push({ k: 'num', v: num });
    else if (en !== undefined) tokens.push({ k: 'enum', v: en });
    else if (word !== undefined) tokens.push({ k: 'word', v: word });
    else if (mark !== undefined) tokens.push({ k: 'mark', v: mark });
  }
  let i = 0;
  const is = (v: string) => tokens[i]?.k === 'mark' && tokens[i]!.v === v;
  const eat = (v: string) => { if (!is(v)) refuse(`expected "${v}" at token ${i}`); i++; };
  const list = (): Value[] => {
    eat('(');
    const out: Value[] = [];
    if (!is(')')) do out.push(value()); while (is(',') && ++i);
    eat(')');
    return out;
  };
  const value = (): Value => {
    if (is('(')) return list();
    const t = tokens[i++];
    if (!t) return refuse('the file ends inside an entity');
    if (t.k === 'num') { const n = Number(t.v); return Number.isFinite(n) ? n : refuse(`number ${t.v}`); }
    if (t.k === 'str') return decodeText(t.v);
    if (t.k === 'ref') return { ref: Number(t.v) };
    if (t.k === 'enum') return { enum: t.v };
    if (t.k === 'word') return { type: t.v, args: list() };
    return t.v === '$' || t.v === '*' ? null : refuse(`unexpected "${t.v}"`);
  };
  const entities = new Map<number, Entity>();
  while (i < tokens.length) {
    const t = tokens[i++]!;
    if (t.k !== 'ref') refuse(`expected an entity, found "${t.v}"`);
    const id = Number(t.v);
    if (entities.has(id)) refuse(`#${id} is defined twice`);
    eat('=');
    const parts: Typed[] = [];
    if (is('(')) { i++; while (!is(')')) parts.push(value() as Typed); i++; } else parts.push(value() as Typed);
    if (!parts.length || parts.some((p) => !p || typeof p !== 'object' || !('type' in p))) refuse(`#${id} has no type`);
    eat(';');
    entities.set(id, { id, parts });
  }
  // Names inside a string or a comment are no records.
  const header = text.slice(0, start).replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, ' ');
  return { schema, lacks: ['FILE_DESCRIPTION', 'FILE_NAME'].filter((x) => !new RegExp(`\\b${x}\\s*\\(`).test(header)), entities };
}

/** Typed access that names the entity when something is not what the schema says. */
export class Model {
  readonly file: Part21;
  constructor(file: Part21) { this.file = file; }
  all(type: string): { id: number; args: readonly Value[] }[] {
    return [...this.file.entities.values()].flatMap((e) => e.parts.filter((p) => p.type === type).map((p) => ({ id: e.id, args: p.args })));
  }
  get(v: Value | undefined, ...types: string[]): { id: number; type: string; args: readonly Value[] } {
    const id = typeof v === 'object' && v && 'ref' in v ? v.ref : refuse('a reference is missing');
    const part = (this.file.entities.get(id) ?? refuse(`#${id} is not defined`)).parts.find((p) => !types.length || types.includes(p.type)) ?? refuse(`#${id} is not ${types.join(' or ')}`);
    return { id, type: part.type, args: part.args };
  }
}
export const num = (v: Value | undefined): number => (typeof v === 'number' ? v : refuse('a number is missing'));
export const text = (v: Value | undefined): string => (typeof v === 'string' ? v : '');
export const items = (v: Value | undefined): readonly Value[] => (Array.isArray(v) ? (v as readonly Value[]) : refuse('a list is missing'));
export const flag = (v: Value | undefined): string | null => (typeof v === 'object' && v && 'enum' in v ? v.enum : null);
export const refId = (v: Value | undefined): number | null => (typeof v === 'object' && v && 'ref' in v ? v.ref : null);
