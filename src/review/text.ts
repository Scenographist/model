import { Refusal } from '../core/refusal.ts';
import { untrusted } from '../policy/index.ts';

/**
 * Shapes that must not leave this host, in a body, a title or a patch. The text
 * itself is never repeated in an error. A writer controls the text, so every
 * repetition has an upper bound: the time stays linear in its length.
 */
const PRIVATE: readonly (readonly [string, RegExp])[] = [
  ['private-key', /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/],
  ['access-token', /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{20}|github_pat_\w{20}|glpat-[\w-]{16}|xox[abprs]-[\w-]{10}|sk-[\w-]{20}|[srp]k_(?:live|test)_\w{10}|npm_[A-Za-z0-9]{30}|hf_[A-Za-z0-9]{30}|A(?:KIA|SIA)[A-Z0-9]{16}|AIza[\w-]{30})|hooks\.slack\.com\/services\/\w/],
  ['json-web-token', /eyJ[\w-]{10,300}\.eyJ[\w-]{10}/],
  ['authorization-header', /\bauthorization["']?\s{0,8}[:=,]\s{0,8}["'`]?(?:bearer|basic|token)\s{1,8}[\w.~+/=-]{8}/i],
  ['bearer-token', /\bbearer\s{1,8}[\w.~+/-]{16}/i],
  ['session-cookie', /\bcookie\s{0,8}:\s{0,8}[\w.-]{1,100}=[^\s;]{8}|\bsession(?:[_-]?id)?=(?=[^\s;(]{0,200}\d)[^\s;(]{16}/i],
  ['url-credentials', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@]{0,200}:[^\s/@]{1,200}@/i],
  ['email-address', /(?<![\w.+-])(?!git@)[\w.+-]{1,64}@(?!example\.(?:com|org|net|invalid)\b|\d{1,2}x\.)[A-Za-z0-9-]{1,63}\.[A-Za-z]{2}/],
  ['home-directory', /(?:\/Users|\/home|\b[A-Z]:\\Users)[\\/][A-Za-z]|(?<![\w.])\/root\/[\w.]/],
];

/** `name = value`, `name: value` or `name: string = value`. The value stays in a lookahead, so that it can hold another assignment. */
const ASSIGNMENT = /(?<![\w$])([A-Za-z_$][\w$-]{0,120})["'`]?\]?(\s{0,8})(?::\s{0,8}string(?:\s?\|\s?(?:null|undefined))?\s{0,8})?([:=])(?![=>])(\s{0,8})(?=(?:(["'`])([^\n]{8,200}))|([^\s"'`(){};,]{8,200}))/g;
const SECRET_WORD = /(?:password|passwd)$|^(?:passphrase|pwd|secret|apikey)$/;
const KEY_OF = /^(?:api|access|account|auth|client|encryption|private|secret|signing)$/;
/** Words after the noun that do not make it a name for something else, as in a password field. */
const SUFFIX = /^(?:prod|production|dev|test|staging|live|old|new|value|base|\d+)$/;
/** One part of an ordinary name: letters, a number with a unit, or a version. */
const PART = /^(?:[A-Za-z]{1,24}|\d{1,4}[a-z]{0,2}|[a-z]{1,3}\d{1,3})$/;

/** The words of a name in any of the usual styles, in lower case. */
const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').toLowerCase().split(/[_$-]+/).filter(Boolean);
/** Words, a class name, a reference to a variable, or the name of something that holds a secret: text that is not itself one. */
function isOrdinary(value: string): boolean {
  if (/^\$\{[^}]*\}$|^\$[A-Z_]+$/.test(value) || SECRET_WORD.test(value.toLowerCase()) || /^[A-Za-z]?[a-z]{2,}(?:[A-Z][a-z]{2,})+$/.test(value)) return true;
  if (/^[A-Za-z_$][\w$]*$/.test(value) && /^(?:token|key|array)$|(?:password|secret)$/.test(wordsOf(value).at(-1) ?? '')) return true;
  const parts = value.split(/[-_. ,!?:@/()]+/).filter(Boolean);
  return (parts.length > 1 || /\W/.test(value)) && parts.every((p) => PART.test(p));
}

/** Whether something named like a secret gets a value that looks like one. */
function assignsSecret(text: string): boolean {
  for (const m of text.matchAll(ASSIGNMENT)) {
    const [, name = '', before = '', operator, after = '', quote, quoted = '', bare = ''] = m;
    const words = wordsOf(name);
    while (words.length > 1 && SUFFIX.test(words.at(-1)!)) words.pop();
    const last = (words.at(-1) ?? '').replace(/\d+$/, '');
    // As in an environment file, a query or a connection string. Code has spaces there.
    const tight = operator === '=' && !before && !after;
    const environment = tight && /^[A-Z][A-Z0-9_]*$/.test(name);
    const strong = SECRET_WORD.test(last) || (last === 'key' && KEY_OF.test(words.at(-2) ?? ''));
    if (!strong && !/^(?:token|credentials?|pass)$/.test(last) && !(last === 'key' && /^[A-Z][A-Z0-9_]*$/.test(name))) continue;
    const value = quote ? quoted.slice(0, quoted.includes(quote) ? quoted.indexOf(quote) : undefined) : bare;
    if (value.length < 8 || isOrdinary(value)) continue;
    const mixed = /\d/.test(value) && /[A-Za-z]/.test(value);
    if (quote) {
      if (strong || environment || (mixed && value.length >= (last === 'pass' ? 8 : 16))) return true;
      continue;
    }
    // Without quotes it may be code: a call, an element or a property.
    const end = m.index + m[0].length + value.length;
    if (text[end] === '(' || /^[\w$.]+[[<]/.test(value) || (!tight && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(value))) continue;
    if (environment ? /[A-Za-z]/.test(value) : mixed) return true;
  }
  return false;
}

/** Looks at the text as it is, and again without characters nobody can see: those could split a secret here and be dropped later. */
export function privateShapes(text: string): readonly string[] {
  const seen = [text, text.normalize('NFKC').replace(/[\p{Cf}\p{Mn}\p{Default_Ignorable_Code_Point}]|(?![\n\t])\p{Cc}/gu, '')];
  const found = PRIVATE.filter(([, re]) => seen.some((t) => re.test(t))).map(([name]) => name);
  return seen.some(assignsSecret) ? [...found, 'assigned-secret'] : found;
}

/**
 * One line of untrusted text for a Markdown body. Links, mentions, issue
 * references and markup become plain words, so that GitHub neither notifies
 * anybody nor closes anything because of it.
 */
export function plain(raw: string, max = 500): string {
  const text = untrusted('tool-output', raw.slice(0, max * 4)).text;
  return text
    .replace(/(?:[a-z][a-z0-9+.-]*)?:\/\/\S*|www\.\S+|(?:[\w-]+\.)*github\.com\S*/gi, '[link removed]')
    .replace(/GH-(?=\d)/gi, 'GH ')
    .replace(/#(?=\d)/g, 'no. ')
    .replace(/@/g, '(at)')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/[\\`*_{}[\]()<>#+!|~&]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A title is not Markdown, so markup is dropped instead of escaped. */
export const title = (raw: string): string => plain(raw, 120).replace(/&#\d+;/g, ' ').replace(/\s+/g, ' ').trim();

const REFERENCE = /(?<!&)#\d|\bGH-\d|\bhttps?:\/\/|\bwww\.\S|github\.com/i;
const MENTION = /(?:^|[^\w])@[A-Za-z0-9]/;

/** The last check on a finished body. The renderer should never trip it. */
export function requireInert(body: string): void {
  // Nothing is live inside a code span.
  const live = body.replace(/`[^`\n]*`/g, '``');
  const bad = [...(REFERENCE.test(live) ? ['reference'] : []), ...(MENTION.test(live) ? ['mention'] : []), ...(/<!--|<[a-z/]/i.test(live) ? ['markup'] : []), ...privateShapes(body)];
  if (bad.length) throw new Refusal('unsafe-body', bad);
}
