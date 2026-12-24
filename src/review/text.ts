import { Refusal } from '../core/refusal.ts';
import { untrusted } from '../policy/index.ts';

/** Shapes that must not leave this host, in a body, a title or a patch. The text itself is never repeated in an error. */
const PRIVATE: readonly (readonly [string, RegExp])[] = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['access-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abprs]-[\w-]{10,}|sk-[\w-]{20,}|A(?:KIA|SIA)[A-Z0-9]{16}|AIza[\w-]{30,})/],
  ['json-web-token', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ['authorization-header', /\bauthorization\s*[:=]\s*["']?(?:bearer|basic|token)\s+\S{8,}/i],
  ['assigned-secret', /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i],
  ['url-credentials', /\bhttps?:\/\/[^\s/:@]+:[^\s/@]+@/i],
  ['email-address', /\b[\w.+-]+@(?!example\.(?:com|org|net|invalid)\b)[A-Za-z0-9-]+\.[A-Za-z]{2,}\b/],
  ['home-directory', /(?:\/Users|\/home|\b[A-Z]:\\Users)[\\/][A-Za-z][\w-]*/],
];
export const privateShapes = (text: string): readonly string[] => PRIVATE.filter(([, re]) => re.test(text)).map(([name]) => name);

/**
 * One line of untrusted text for a Markdown body. Links, mentions, issue
 * references and markup become plain words, so that GitHub neither notifies
 * anybody nor closes anything because of it.
 */
export function plain(raw: string, max = 500): string {
  const text = untrusted('tool-output', raw.slice(0, max * 4)).text;
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*|\bwww\.\S+/gi, '[link removed]')
    .replace(/\bGH-(?=\d)/gi, 'GH ')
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
