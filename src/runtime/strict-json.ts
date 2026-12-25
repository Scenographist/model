// JSON from an untrusted producer. JSON.parse keeps the last of two equal keys,
// so two readers could see different documents, and rounds large integers. Here
// both are errors, however the number is written.
import { Refusal } from '../core/refusal.ts';

export const MAX_JSON_DEPTH = 32;

const NUMBER = /-?[0-9.eE+-]+/y;

const refuse = (why: string): Refusal => new Refusal('MALFORMED_JSON', why);

export function parseStrictJson(text: string, { maxDepth = MAX_JSON_DEPTH }: { maxDepth?: number } = {}): unknown {
  // First pass: nesting depth and repeated keys. Grammar is left to JSON.parse.
  const stack: (Set<string> | null)[] = [];
  let keyNext = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i++;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      const keys = stack.at(-1);
      if (keyNext && keys) {
        let key: string;
        try { key = JSON.parse(text.slice(start, i + 1)) as string; } catch { throw refuse('not valid JSON'); }
        if (keys.has(key)) throw refuse('an object repeats a key');
        keys.add(key);
        keyNext = false;
      }
    } else if (c === '{' || c === '[') {
      stack.push(c === '{' ? new Set() : null);
      keyNext = c === '{';
      if (stack.length > maxDepth) throw refuse(`nested deeper than ${maxDepth}`);
    } else if (c === '}' || c === ']') {
      stack.pop();
      keyNext = false;
    } else if (c === '-' || (c !== undefined && c >= '0' && c <= '9')) {
      NUMBER.lastIndex = i;
      const number = NUMBER.exec(text)?.[0] ?? c;
      const value = Number(number);
      if (!Number.isNaN(value) && Math.abs(value) > Number.MAX_SAFE_INTEGER) throw refuse('a number is too large to hold exactly');
      i += number.length - 1;
    } else if (c === ',') keyNext = stack.at(-1) instanceof Set;
  }
  try { return JSON.parse(text) as unknown; } catch { throw refuse('not valid JSON'); }
}
