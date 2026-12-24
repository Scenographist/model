import { Refusal } from '../core/refusal.ts';
import { untrusted } from '../policy/index.ts';

/** Shapes that must not leave this host, in a body, a title or a patch. The text itself is never repeated in an error. */
const PRIVATE: readonly (readonly [string, RegExp])[] = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/],
  ['access-token', /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abprs]-[\w-]{10,}|sk-[\w-]{20,}|[srp]k_(?:live|test)_\w{10,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|A(?:KIA|SIA)[A-Z0-9]{16}|AIza[\w-]{30,})/],
  ['json-web-token', /eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ['authorization-header', /\bauthorization["']?\s*[:=,]\s*["'`]?(?:bearer|basic|token)\s+[\w.~+/=-]{8,}/i],
  ['bearer-token', /\bbearer\s+[\w.~+/-]{16,}/i],
  ['session-cookie', /\bcookie\s*:\s*[\w.-]+=[^\s;]{8,}|\bsession(?:[_-]?id)?=(?=[^\s;(]*\d)[^\s;(]{16,}/i],
  // A quoted value. The name may have a prefix, and a suffix after a separator: a passwordField is not a password.
  ['assigned-secret', /(?:password|passwd|secret|api[_-]?key|access[_-]?key|access[_-]?token)(?:[_-]\w+)*["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i],
  ['assigned-secret', /(?:token|credential)["']?\s*[:=]\s*["'](?=[^"'\s]*\d)(?=[^"'\s]*[a-z])[^"'\s]{16,}["']/i],
  // Without quotes it may be code, so the value needs a digit and a letter, and must not be a call or a property.
  ['assigned-secret', /(?<![A-Za-z0-9])(?:password|passwd|secret|api[_-]?key|access[_-]?key|(?:access|auth)[_-]?token)(?:[_-]\w+)*\s*[:=]\s*(?=[^\s"'(){};,.]*\d)(?=[^\s"'(){};,.]*[a-z])[^\s"'(){};,.]{8,}(?![^\s"'{};,])/i],
  // A line of an environment file: capitals and no spaces.
  ['assigned-secret', /(?<![A-Za-z0-9_])[A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|KEY)(?:_[A-Z0-9_]+)?=["']?(?=[^\s"'(){};,.]*[A-Za-z])[^\s"'(){};,.]{8,}/],
  ['url-credentials', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]+@/i],
  ['email-address', /\b[\w.+-]+@(?!example\.(?:com|org|net|invalid)\b|\d+x\.)[A-Za-z0-9-]+\.[A-Za-z]{2,}\b/],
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

const REFERENCE = /(?:[\w.-]+\/[\w.-]+)?(?<!&)#\d|\bGH-\d|\bhttps?:\/\/|\bwww\.|github\.com/i;
const MENTION = /(?:^|[^\w])@[A-Za-z0-9]/;

/** The last check on a finished body. The renderer should never trip it. */
export function requireInert(body: string): void {
  // Nothing is live inside a code span.
  const live = body.replace(/`[^`\n]*`/g, '``');
  const bad = [...(REFERENCE.test(live) ? ['reference'] : []), ...(MENTION.test(live) ? ['mention'] : []), ...(/<!--|<[a-z/]/i.test(live) ? ['markup'] : []), ...privateShapes(body)];
  if (bad.length) throw new Refusal('unsafe-body', bad);
}
