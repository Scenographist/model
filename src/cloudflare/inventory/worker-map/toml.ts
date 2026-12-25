// Reads the part of TOML that Wrangler configuration files use: tables, arrays
// of tables, strings, integers, booleans, arrays and inline tables.
//
// Anything else is refused. A file that is only half understood would give a
// declaration that is quietly wrong.
import { Refusal } from '../../../core/refusal.ts';

export type Toml = string | number | boolean | readonly Toml[] | TomlTable;
export interface TomlTable { readonly [key: string]: Toml }
type Table = { [key: string]: Toml | Table | Table[] };

const MAX_BYTES = 262_144;
const ESCAPES: Readonly<Record<string, string>> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
const table = (): Table => Object.create(null) as Table;

export function parseToml(source: string): TomlTable {
  if (Buffer.byteLength(source) > MAX_BYTES) throw new Refusal('INVALID_CONFIG', 'the configuration file is too large');
  let at = 0;
  const fail = (what: string): never => {
    // The line number, and never the text: a value could be a secret that does not belong there.
    throw new Refusal('INVALID_CONFIG', `line ${source.slice(0, at).split('\n').length}: ${what}`);
  };
  const skip = (pattern: RegExp): string => {
    pattern.lastIndex = at;
    const m = pattern.exec(source);
    if (!m) return '';
    at = pattern.lastIndex;
    return m[0];
  };
  const spaces = (): void => { skip(/[ \t]*/y); };
  const blank = (): void => { skip(/(?:[ \t\r\n]|#[^\n]*)*/y); };
  const expect = (c: string): void => { if (source[at] !== c) fail(`expected ${c}`); at += 1; };
  const endOfLine = (): void => { spaces(); skip(/#[^\n]*/y); if (at < source.length && !skip(/\r?\n/y)) fail('unexpected text after a value'); };

  const string = (): string => {
    const quote = source[at]!;
    if (source.startsWith(quote.repeat(3), at)) fail('multi-line strings are not supported');
    at += 1;
    if (quote === "'") {
      const raw = skip(/[^'\n]*/y);
      expect("'");
      return raw;
    }
    let out = '';
    for (;;) {
      out += skip(/[^"\\\u0000-\u001f]+/y);
      const c = source[at];
      if (c === '"') { at += 1; return out; }
      if (c !== '\\') fail('an unfinished string');
      const e = source[at + 1] ?? '';
      if (Object.hasOwn(ESCAPES, e)) { out += ESCAPES[e]!; at += 2; continue; }
      const hex = e === 'u' ? source.slice(at + 2, at + 6) : e === 'U' ? source.slice(at + 2, at + 10) : '';
      const point = /^(?:[0-9a-fA-F]{4}|[0-9a-fA-F]{8})$/.test(hex) ? parseInt(hex, 16) : NaN;
      if (!(point <= 0x10ffff) || (point >= 0xd800 && point <= 0xdfff)) fail('an unknown escape');
      out += String.fromCodePoint(point);
      at += 2 + hex.length;
    }
  };
  const key = (): string[] => {
    const parts: string[] = [];
    do {
      spaces();
      const part = source[at] === '"' || source[at] === "'" ? string() : skip(/[A-Za-z0-9_-]+/y);
      if (!part) fail('a key is missing');
      parts.push(part);
      spaces();
    } while (source[at] === '.' && ++at);
    return parts;
  };
  const value = (depth: number): Toml => {
    if (depth > 16) fail('nested too deeply');
    const c = source[at];
    if (c === '"' || c === "'") return string();
    if (c === '[') {
      at += 1;
      const items: Toml[] = [];
      for (;;) {
        blank();
        if (source[at] === ']') { at += 1; return items; }
        items.push(value(depth + 1));
        blank();
        if (source[at] === ',') at += 1;
        else if (source[at] !== ']') fail('expected , or ]');
      }
    }
    if (c === '{') {
      at += 1;
      const out = table();
      spaces();
      if (source[at] === '}') { at += 1; return out as TomlTable; }
      for (;;) {
        assign(out, key(), depth + 1);
        spaces();
        if (source[at] === '}') { at += 1; return out as TomlTable; }
        expect(',');
      }
    }
    const word = skip(/[A-Za-z0-9_+.:-]+/y);
    if (word === 'true' || word === 'false') return word === 'true';
    if (/^[+-]?(?:0|[1-9](?:_?[0-9])*)$/.test(word)) {
      const n = Number(word.replaceAll('_', ''));
      if (Number.isSafeInteger(n)) return n;
    }
    if (/^[+-]?(?:0|[1-9][0-9]*)\.[0-9]+$/.test(word)) return Number(word);
    return fail('an unsupported value');
  };
  /** Follows a dotted name, creating tables. In a list of tables it means the last one. */
  const descend = (from: Table, path: readonly string[]): Table => {
    let here = from;
    for (const part of path) {
      const next = Object.hasOwn(here, part) ? here[part] : (here[part] = table());
      const inner = Array.isArray(next) && headers.has(next) ? (next as Table[]).at(-1)! : next;
      if (typeof inner !== 'object' || Array.isArray(inner) || closed.has(inner)) return fail('a key is defined twice');
      here = inner as Table;
    }
    return here;
  };
  const assign = (into: Table, path: readonly string[], depth: number): void => {
    const owner = descend(into, path.slice(0, -1));
    const name = path.at(-1)!;
    if (Object.hasOwn(owner, name)) fail('a key is defined twice');
    spaces();
    expect('=');
    spaces();
    const v = value(depth);
    owner[name] = v as Table;
    if (typeof v === 'object') closed.add(v);
  };

  const root = table();
  /** Arrays that [[…]] made, which a later [[…]] may extend. */
  const headers = new Set<object>();
  /** Inline values, which nothing may extend. */
  const closed = new Set<object>();
  const opened = new Set<object>();
  let here = root;
  for (blank(); at < source.length; blank()) {
    if (source[at] !== '[') { assign(here, key(), 0); endOfLine(); continue; }
    const many = source.startsWith('[[', at);
    at += many ? 2 : 1;
    const path = key();
    expect(']');
    if (many) expect(']');
    endOfLine();
    const owner = descend(root, path.slice(0, -1));
    const name = path.at(-1)!;
    if (many) {
      const list = Object.hasOwn(owner, name) ? owner[name] : (owner[name] = []);
      if (!Array.isArray(list) || (list.length && !headers.has(list))) return fail('a key is defined twice');
      headers.add(list);
      here = table();
      (list as Table[]).push(here);
    } else {
      here = descend(root, path);
      if (opened.has(here)) fail('a table is defined twice');
      opened.add(here);
    }
  }
  return root as TomlTable;
}
