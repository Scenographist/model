/** Cleans provider text before a model or a log sees it. A pattern list, so it is a safety net and not a guarantee. */
import { isDenseArray, isPlainObject } from '../../../core/json-schema.ts';

const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // A whole header line: these values may hold spaces and several parts.
  /(?:authorization|cookie)["']?\s*[:=]\s*(?:"[^"]*"?|'[^']*'?|[^\n]+)/gi,
  // A login inside an address.
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/@:]{0,200}:[^\s/@]{1,200}@/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /(?:\b|(?<=\b(?:ref|cur)_))eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g,
  /(?:\b|(?<=\b(?:ref|cur)_))(?:gh[pousr]_|github_pat_|sk-|xox[a-z]-|hf_|glpat-|npm_|cf(?:ut|at|k|p)_)[A-Za-z0-9_-]{12,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  // Also inside a longer name, such as client_secret, and between quotes.
  /(?:token|secret|password|passwd|api[_-]?key)["']?\s*[:=]\s*(?:"[^"]*"?|'[^']*'?|\S+)/gi,
  // A bare 40-character token. Without both a digit and a capital it is a Git commit or a long name.
  /(?<![A-Za-z0-9_-])(?=[A-Za-z_-]*\d)(?=[a-z0-9_-]*[A-Z])[A-Za-z0-9_-]{40}(?![A-Za-z0-9_-])/g,
  // A global key.
  /\b[0-9a-f]{37}\b/g,
  // Provider account, zone and database ids.
  /\b[0-9a-f]{32}\b/g,
  // The name of a person in a folder.
  /(?:\/(?:home|Users)\/|\b[A-Za-z]:\\Users\\)[^\s\/\\"']+/g,
  /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g,
];
/** Control characters except newline and tab, zero-width characters and text-direction overrides. */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu;
export const REDACTED = '[redacted]';

/** Our own opaque handles. They are random or digests, so a pattern could match one by chance. A known kind of token is no handle, whatever stands before it. */
const HANDLE = /^(ref|cur)_(?!gh[pousr]_|github_pat_|sk-|xox[a-z]-|hf_|glpat-|npm_|cf(?:ut|at|k|p)_|eyJ)[A-Za-z0-9_-]{16,64}$/;

export function cleanText(s: string): { text: string; redactions: number } {
  if (HANDLE.test(s)) return { text: s, redactions: 0 };
  let redactions = 0;
  // Hidden characters go first, so that they cannot split a secret in two.
  let text = s.replace(HIDDEN, '');
  if (text !== s) redactions++;
  for (const re of SECRETS) text = text.replace(re, () => { redactions++; return REDACTED; });
  return { text, redactions };
}
export const looksSecret = (s: string): boolean => cleanText(s).redactions > 0;

/** Cleans every string at every depth. Property names must already be fixed by a schema. */
export function cleanValue(value: unknown): { value: unknown; redactions: number } {
  let redactions = 0;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') { const c = cleanText(v); redactions += c.redactions; return c.text; }
    if (isDenseArray(v)) return v.map(walk);
    if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value), redactions };
}
