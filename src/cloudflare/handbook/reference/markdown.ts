// Text from fragments is data. It must not become a heading, a link, HTML or a
// table cell of its own.
import { Refusal } from '../../../core/refusal.ts';

const PLAIN = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
/** Running text. Every character that Markdown or HTML could act on becomes an entity. */
export const text = (s: string): string => PLAIN(s).replace(/[&<>\\`*_{}[\]()#+!|~@$=^"']/g, (c) => `&#${c.codePointAt(0)};`).replaceAll('://', '&#58;//').replace(/^(\d+)\.(?=\s|$)/, '$1&#46;').replace(/^([-:])/, (c) => `&#${c.codePointAt(0)};`).replace(/\bwww\./gi, (w) => `${w.slice(0, 3)}&#46;`);
/** Short code. Its characters are limited instead of escaped, since nothing can be escaped there. */
export function code(s: string): string {
  if (!/^[^`|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u.test(s)) throw new Refusal('UNSAFE_TEXT', 'a code word has a character that would end it');
  return `\`${s}\``;
}
/** A block of JSON. A backtick can only be inside a string there, so its escape keeps the value. */
export const block = (v: unknown): string => `\`\`\`json\n${JSON.stringify(v, null, 2).replaceAll('`', '\\u0060').replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => [...c].map((x) => x.split('').map((u) => `\\u${u.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')).join(''))}\n\`\`\``;
export const table = (head: readonly string[], rows: readonly (readonly string[])[]): string => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
