// Finds text that no change may carry. The closed schemas already leave little
// room for it; this gives a precise reason and covers a schema that is widened later.

export type Forbidden = 'FORBIDDEN_URL' | 'FORBIDDEN_SQL' | 'FORBIDDEN_COMMAND' | 'FORBIDDEN_SECRET';

const SQL = /\b(?:select\s+[\w*"`,\s]+\s+from|insert\s+into|update\s+\S+\s+set|delete\s+from|(?:drop|alter|create|truncate)\s+(?:table|index|view|trigger|database)|pragma\s+\w+|attach\s+database|vacuum\s+into)\b/i;
const COMMAND = /\$\(|`|&&|\|\||;\s*\S|\$\{|[<>]\(|\b(?:curl|wget|bash|sh|zsh|node|npx|npm|python3?|wrangler|terraform|pulumi)\s+\S/;
const URL_LIKE = /[a-z][a-z0-9+.-]*:\/\/|^\/\/|\b(?:javascript|data|file):|^\/?(?:client\/v4|accounts|zones)\//i;
const SECRET = [
  /-----BEGIN/, /\bBearer\s+\S/i, /\b(?:gh[pousr]_|github_pat_|sk-|sk_live_|sk_test_|rk_live_|xox[abprs]-|AKIA|ASIA|AIza|whsec_|hf_|cfut_|cfat_|cfk_)[A-Za-z0-9_-]{8,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, /\b(?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*\S/i,
];
const HEX_OR_REF = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[a-z][a-z0-9]{1,15}_[a-z0-9]{4,64})$/;

/** Long text of mixed character classes looks generated. Digests and handles do not count. */
function looksGenerated(text: string): boolean {
  for (const word of text.split(/[\s,"']+/)) {
    if (word.length < 32 || HEX_OR_REF.test(word) || !/^[A-Za-z0-9+/_=-]+$/.test(word)) continue;
    if ([/[a-z]/, /[A-Z]/, /\d/].every((re) => re.test(word))) return true;
  }
  return false;
}

export function forbiddenText(text: string): Forbidden | null {
  if (SECRET.some((re) => re.test(text)) || looksGenerated(text)) return 'FORBIDDEN_SECRET';
  if (URL_LIKE.test(text)) return 'FORBIDDEN_URL';
  if (SQL.test(text)) return 'FORBIDDEN_SQL';
  if (COMMAND.test(text)) return 'FORBIDDEN_COMMAND';
  return null;
}

/** Every forbidden text in a value, keys included. The text itself is never returned. */
export function scan(value: unknown, budget = { left: 20_000 }): Forbidden[] {
  const found = new Set<Forbidden>();
  const visit = (v: unknown): void => {
    if (--budget.left < 0) return;
    if (typeof v === 'string') {
      const f = forbiddenText(v);
      if (f) found.add(f);
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) { visit(k); visit(x); }
  };
  visit(value);
  return [...found].sort();
}
