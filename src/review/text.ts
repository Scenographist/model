import { Refusal } from '../core/refusal.ts';
import { untrusted } from '../policy/index.ts';

/** Shapes that must not leave this host, in a body, a title or a patch. The text itself is never repeated in an error. */
const PRIVATE: readonly (readonly [string, RegExp])[] = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['access-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abprs]-[\w-]{10,}|sk-[\w-]{20,}|[srp]k_(?:live|test)_\w{10,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|A(?:KIA|SIA)[A-Z0-9]{16}|AIza[\w-]{30,})/],
  ['json-web-token', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ['authorization-header', /\bauthorization\s*[:=]\s*["']?(?:bearer|basic|token)\s+\S{8,}/i],
  ['bearer-token', /\bbearer\s+[\w.~+/-]{16,}/i],
  ['session-cookie', /\bcookie\s*:\s*[\w.-]+=[^\s;]{8,}|\bsession(?:[_-]?id)?=[^\s;]{16,}/i],
  ['assigned-secret', /(?:password|passwd|secret|api[_-]?key|access[_-]?key|access[_-]?token)[\w-]*["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i],
  // Without quotes it might be code, so it needs a digit, or the look of an environment variable.
  ['assigned-secret', /\b(?:password|passwd|secret|api[_-]?key|access[_-]?key|access[_-]?token)\s*[:=]\s*(?=[^\s"'(){};,]*\d)[^\s"'(){};,]{8,}/i],
  ['assigned-secret', /\b[A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|KEY)[A-Z0-9_]*\s*[:=]\s*["']?[^\s"'(){};,]{8,}/],
  ['url-credentials', /\bhttps?:\/\/[^\s/:@]+:[^\s/@]+@/i],
  ['email-address', /\b[\w.+-]+@(?!example\.(?:com|org|net|invalid)\b)[A-Za-z0-9-]+\.[A-Za-z]{2,}\b/],
  ['home-directory', /(?:\/Users|\/home|\b[A-Z]:\\Users)[\\/][A-Za-z][\w-]*|(?<![\w.])\/root\/[\w.]/],
];
/** Looks at the text as it is, and again without characters nobody can see: those could split a secret here and be dropped later. */
export function privateShapes(text: string): readonly string[] {
  const seen = [text, text.normalize('NFKC').replace(/[\p{Cf}\p{Mn}\p{Default_Ignorable_Code_Point}]|(?![\n\t])\p{Cc}/gu, '')];
  return [...new Set(PRIVATE.filter(([, re]) => seen.some((t) => re.test(t))).map(([name]) => name))];
}

/**
 * One line of untrusted text for a Markdown body. Links, mentions, issue
 * references and markup become plain words, so that GitHub neither notifies
 * anybody nor closes anything because of it.
 */
export function plain(raw: string, max = 500): string {
  const text = untrusted('tool-output', raw.slice(0, max * 4)).text;
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*|\bwww\.\S+|(?:[\w-]+\.)*github\.com\S*/gi, '[link removed]')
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

const REFERENCE = /(?:[\w.-]+\/[\w.-]+)?(?<!&)#\d|\bGH-\d|\bhttps?:\/\/|\bwww\.|github\.com/i;
const MENTION = /(?:^|[^\w`])@[A-Za-z0-9]/;

/** The last check on a finished body. The renderer should never trip it. */
export function requireInert(body: string): void {
  const bad = [...(REFERENCE.test(body) ? ['reference'] : []), ...(MENTION.test(body) ? ['mention'] : []), ...(/<!--|<[a-z/]/i.test(body) ? ['markup'] : []), ...privateShapes(body)];
  if (bad.length) throw new Refusal('unsafe-body', bad);
}
