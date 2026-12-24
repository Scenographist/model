// What a network or security change does to everything around it. Pure functions:
// they get facts and give codes with handles, never names or addresses.
import type { Binding, Value } from '../planner/index.ts';

/** `stop`: no approval can allow it here. `review`: the reviewer has to confirm this very code. */
export interface Finding { readonly code: string; readonly level: 'stop' | 'review'; readonly refs: readonly string[] }
type Known = readonly (string | null)[];
const found = (level: Finding['level'], code: string, refs: Known = []): Finding => ({ code, level, refs: [...new Set(refs.map((r) => r ?? 'unknown'))].sort() });
const stop = (code: string, refs?: Known): Finding => found('stop', code, refs);
const review = (code: string, refs?: Known): Finding => found('review', code, refs);

// --- routes ---
export interface RouteFact { readonly ref: string | null; readonly pattern: string; readonly worker: string | null }
interface Pattern { readonly host: string; readonly anyHost: boolean; readonly path: string; readonly anyPath: boolean }
const pattern = (text: string): Pattern => {
  const at = text.indexOf('/');
  const [host, path] = [text.slice(0, at), text.slice(at)];
  return { host: host.replace(/^\*/, '').toLowerCase(), anyHost: host.startsWith('*'), path: path.replace(/\*$/, ''), anyPath: path.endsWith('*') };
};
export const hostOf = (text: string): string => text.slice(0, text.indexOf('/')).toLowerCase();
const covers = (a: string, wild: boolean, b: string, end: boolean): boolean => (wild ? (end ? b.endsWith(a) : b.startsWith(a)) : a === b);
const meet = (a: string, aw: boolean, b: string, bw: boolean, end: boolean): boolean => (bw && !aw ? covers(b, bw, a, end) : aw && !bw ? covers(a, aw, b, end) : aw && bw ? covers(a, true, b, end) || covers(b, true, a, end) : a === b);
/** Whether some request fits both patterns. */
export function overlap(a: string, b: string): boolean {
  const [x, y] = [pattern(a), pattern(b)];
  return meet(x.host, x.anyHost, y.host, y.anyHost, true) && meet(x.path, x.anyPath, y.path, y.anyPath, false);
}
/** Whether a request that fits both goes to `a`. Cloudflare picks the most specific one, host first. */
export function wins(a: string, b: string): boolean {
  const [x, y] = [pattern(a), pattern(b)];
  if (x.anyHost !== y.anyHost) return !x.anyHost;
  if (x.host.length !== y.host.length) return x.host.length > y.host.length;
  return x.anyPath !== y.anyPath && x.path === y.path ? !x.anyPath : x.path.length > y.path.length;
}
export function routeFindings(before: Value | null, after: Value, others: readonly RouteFact[], workerKnown: boolean): Finding[] {
  const mine = String(after['pattern']);
  const worker = after['worker'] as string | null;
  const near = others.filter((r) => overlap(r.pattern, mine));
  const taken = near.filter((r) => wins(mine, r.pattern) && r.worker !== worker);
  const old = before ? others.filter((r) => overlap(r.pattern, String(before['pattern']))) : [];
  const out: Finding[] = [review('SERVES_AT_ONCE')];
  if (others.some((r) => r.pattern.toLowerCase() === mine.toLowerCase())) out.push(stop('ROUTE_DUPLICATE', near.filter((r) => r.pattern.toLowerCase() === mine.toLowerCase()).map((r) => r.ref)));
  if (!workerKnown) out.push(stop('WORKER_UNKNOWN'));
  // Taking requests from a route that nobody here owns is never a side effect.
  if (taken.some((r) => r.ref === null)) out.push(stop('UNOWNED_ROUTE'));
  if (taken.some((r) => r.ref !== null)) out.push(review('TAKES_REQUESTS', taken.map((r) => r.ref)));
  if (near.some((r) => wins(r.pattern, mine) && r.worker !== worker)) out.push(review('PARTLY_SHADOWED', near.filter((r) => wins(r.pattern, mine)).map((r) => r.ref)));
  if (worker === null) out.push(review('WORKER_SWITCHED_OFF'));
  if (before && before['pattern'] !== after['pattern']) out.push(review('OLD_PATTERN_FALLS_TO', old.map((r) => r.ref)));
  return out;
}

// --- DNS ---
export interface RecordFact { readonly ref: string | null; readonly name: string; readonly type: string; readonly content: string | null; readonly proxied: boolean }
export interface DnsContext { readonly zone: string; readonly records: readonly RecordFact[]; readonly routes: readonly RouteFact[] }
const ADDRESS: ReadonlySet<string> = new Set(['A', 'AAAA', 'CNAME']);
export const inZone = (name: string, zone: string): boolean => name === zone || name.endsWith(`.${zone}`);
/** The name and its parents inside the zone, without the zone itself. Any of them may be delegated. */
export const parentsIn = (name: string, zone: string): string[] => { const out: string[] = []; for (let n = name; n !== zone && inZone(n, zone); n = n.slice(n.indexOf('.') + 1)) out.push(n); return out; };

export function dnsFindings(before: Value | null, after: Value, ctx: DnsContext): Finding[] {
  const [name, type] = [String(after['name']).toLowerCase(), String(after['type'])];
  const out: Finding[] = [];
  if (!inZone(name, ctx.zone)) return [stop('NAME_OUTSIDE_ZONE')];
  const same = ctx.records.filter((r) => r.name === name);
  const delegated = ctx.records.filter((r) => r.type === 'NS' && r.name !== ctx.zone && parentsIn(name, ctx.zone).includes(r.name));
  if (delegated.length) out.push(stop('DELEGATED', delegated.map((r) => r.ref)));
  if (ADDRESS.has(type)) {
    const cname = same.filter((r) => ADDRESS.has(r.type) && (type === 'CNAME' || r.type === 'CNAME'));
    if (cname.length) out.push(stop('CNAME_CONFLICT', cname.map((r) => r.ref)));
    // One proxied address makes Cloudflare treat all of the name as proxied.
    const mixed = same.filter((r) => ['A', 'AAAA'].includes(r.type) && r.proxied !== after['proxied']);
    if (mixed.length) out.push(stop('MIXED_PROXY', mixed.map((r) => r.ref)));
    const shared = same.filter((r) => ['A', 'AAAA'].includes(r.type));
    if (shared.length) out.push(review('SHARES_NAME', shared.map((r) => r.ref)));
  }
  if (type === 'CNAME' && name === ctx.zone) out.push(review('APEX_ALIAS'));
  const twin = same.filter((r) => r.type === type && r.content !== null && r.content === after['content']);
  if (twin.length) out.push(stop('DUPLICATE_RECORD', twin.map((r) => r.ref)));
  const hosts = ctx.routes.filter((r) => overlap(r.pattern, `${name}/*`));
  if (before?.['proxied'] === true && after['proxied'] === false) out.push(review('ORIGIN_EXPOSED'), ...(hosts.length ? [review('ROUTES_BYPASSED', hosts.map((r) => r.ref))] : []));
  else if (hosts.length && (!before || before['content'] !== after['content'])) out.push(review('SHARED_DOMAIN', hosts.map((r) => r.ref)));
  if (before && before['type'] !== type) out.push(review('TYPE_CHANGED'));
  return out;
}
/** How long resolvers may still give the old answer. A proxied record always has 300 seconds. */
export function lagSeconds(before: Value | null): number {
  // Nothing was there, and resolvers remember that too.
  if (!before) return 1_800;
  return before['ttlSeconds'] === 'auto' ? 300 : Number(before['ttlSeconds']);
}

// --- TLS ---
const ORDER: Readonly<Record<string, readonly string[]>> = { min_tls_version: ['1.0', '1.1', '1.2', '1.3'], ssl: ['off', 'flexible', 'full', 'strict'], always_use_https: ['off', 'on'], automatic_https_rewrites: ['off', 'on'], tls_1_3: ['off', 'zrt', 'on'] };
export function tlsFindings(before: Value | null, after: Value): Finding[] {
  const order = ORDER[String(after['setting'])] ?? [];
  const [was, is] = [order.indexOf(String(before?.['value'])), order.indexOf(String(after['value']))];
  const out: Finding[] = [review('WHOLE_ZONE')];
  // Traffic without encryption to the origin is never a step on the way to something.
  if (after['setting'] === 'ssl' && is < 2) out.push(stop('UNENCRYPTED_ORIGIN'));
  if (is < was) out.push(review('PROTECTION_WEAKER'));
  if (is > was && ['min_tls_version', 'ssl'].includes(String(after['setting']))) out.push(review('OLD_CLIENTS_REFUSED'));
  return out;
}

// --- WAF ---
export interface Condition { readonly field: string; readonly operator: 'in' | 'not_in' | 'prefix' | 'ge'; readonly values: readonly string[] }
const BARE: ReadonlySet<string> = new Set(['ip.src']);
const V4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|(?=\/|$))){4}(?:\/(?:[89]|[12]\d|3[0-2]))?$/;
/** Conditions for which there is an exact expression. */
export function conditionProblems(match: unknown, conditions: readonly Condition[]): string[] {
  const good = (c: Condition): boolean => {
    if (c.operator === 'ge') return c.field === 'cf.threat_score' && c.values.length === 1 && /^\d{1,3}$/.test(c.values[0] ?? '') && Number(c.values[0]) <= 100;
    if (c.field === 'cf.threat_score') return false;
    if (c.operator === 'prefix') return c.field === 'http.request.uri.path' && c.values.every((v) => v.startsWith('/'));
    const form = { 'ip.src': V4, 'ip.src.country': /^[A-Z][A-Z0-9]$/, 'http.request.method': /^[A-Z]{3,7}$/, 'http.host': /^[a-z0-9.-]+$/, 'http.request.uri.path': /^\// }[c.field];
    return form !== undefined && c.values.every((v) => form.test(v));
  };
  // With one condition both words mean the same, and only one of them can be read back.
  return conditions.every(good) && !(conditions.length === 1 && match === 'any') ? [] : ['WAF_CONDITION'];
}
export function expressionOf(match: unknown, conditions: readonly Condition[]): string {
  const list = (c: Condition): string => `{${c.values.map((v) => (BARE.has(c.field) ? v : JSON.stringify(v))).join(' ')}}`;
  return conditions.map((c) => (c.operator === 'ge' ? `(${c.field} ge ${c.values[0] ?? ''})` : c.operator === 'prefix' ? `(${c.values.map((v) => `starts_with(${c.field}, ${JSON.stringify(v)})`).join(' or ')})` : `(${c.operator === 'not_in' ? 'not ' : ''}${c.field} in ${list(c)})`)).join(match === 'any' ? ' or ' : ' and ');
}
/** Reads only what `expressionOf` writes. Null for anything else. */
export function readExpression(text: string): { match: 'all' | 'any'; conditions: Condition[] } | null {
  if (text.length > 20_000 || !text.startsWith('(') || !text.endsWith(')')) return null;
  const match = text.includes(') or (') ? 'any' as const : 'all' as const;
  const conditions: Condition[] = [];
  for (const part of text.slice(1, -1).split(match === 'any' ? ') or (' : ') and (')) {
    const set = /^(not )?([a-z_.]+) in \{([^{}]*)\}$/.exec(part);
    const ge = /^(cf\.threat_score) ge (\d{1,3})$/.exec(part);
    if (set) conditions.push({ field: set[2] ?? '', operator: set[1] ? 'not_in' : 'in', values: (set[3] ?? '').split(' ').map((v) => v.replace(/^"|"$/g, '')) });
    else if (ge) conditions.push({ field: ge[1] ?? '', operator: 'ge', values: [ge[2] ?? ''] });
    else conditions.push({ field: 'http.request.uri.path', operator: 'prefix', values: [...part.matchAll(/starts_with\(http\.request\.uri\.path, "([^"]*)"\)/g)].map((m) => m[1] ?? '') });
  }
  // Written again it must be the same text. That catches everything the patterns above are too kind to.
  return conditionProblems(match, conditions).length === 0 && expressionOf(match, conditions) === text ? { match, conditions } : null;
}

/** A made-up request that has to get through, or has to be stopped. The inventory attests them. */
export interface Sample { readonly ref: string; readonly expect: 'pass' | 'stopped'; readonly request: Readonly<Record<string, string>> }
export interface RuleFact { readonly ref: string | null; readonly action: string; readonly enabled: boolean; readonly match: string; readonly conditions: readonly Condition[] }
const number = (ip: string): number => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0);
const inside = (ip: string, range: string): boolean => { const [net = '', bits = '32'] = range.split('/'); const size = 2 ** (32 - Number(bits)); return Math.floor(number(ip) / size) === Math.floor(number(net) / size); };
const holds = (c: Condition, request: Readonly<Record<string, string>>): boolean => {
  const v = request[c.field] ?? '';
  if (c.operator === 'ge') return Number(v) >= Number(c.values[0]);
  if (c.operator === 'prefix') return c.values.some((p) => v.startsWith(p));
  return c.values.some((x) => (c.field === 'ip.src' ? inside(v, x) : x === v)) === (c.operator === 'in');
};
/** Which rule decides about a request, in order. A challenge stops a client that cannot answer it. */
export function decide(rules: readonly RuleFact[], request: Readonly<Record<string, string>>): 'pass' | 'stopped' {
  for (const r of rules) {
    if (!r.enabled || r.action === 'log' || !(r.match === 'any' ? r.conditions.some((c) => holds(c, request)) : r.conditions.every((c) => holds(c, request)))) continue;
    return r.action === 'skip' ? 'pass' : 'stopped';
  }
  return 'pass';
}
const rule = (ref: string, v: Value): RuleFact => ({ ref, action: String(v['action']), enabled: v['enabled'] === true, match: String(v['match']), conditions: v['conditions'] as readonly Condition[] });
/** `others` is the whole ruleset in order without this rule, or null when a rule in it cannot be read. */
export function wafFindings(ref: string, before: Value | null, after: Value, others: readonly RuleFact[] | null, samples: readonly Sample[]): Finding[] {
  if (!others) return [stop('RULESET_UNREADABLE')];
  if (!samples.some((s) => s.expect === 'pass')) return [stop('SAMPLES_MISSING')];
  const at = (v: Value | null): RuleFact[] => { const all = [...others]; if (v) all.splice(Number(v['position']) - 1, 0, rule(ref, v)); return all; };
  const [was, will] = [at(before), at(after)];
  const wrong = (rules: readonly RuleFact[]): string[] => samples.filter((s) => decide(rules, s.request) !== s.expect).map((s) => s.ref);
  const [old, now] = [wrong(was), wrong(will)];
  const out: Finding[] = [];
  if (Number(after['position']) > others.length + 1) out.push(stop('POSITION_BEYOND_END'));
  const lost = samples.filter((s) => s.expect === 'pass' && now.includes(s.ref));
  if (lost.length) out.push(stop('BLOCKS_NEEDED_TRAFFIC', lost.map((s) => s.ref)));
  const open = samples.filter((s) => s.expect === 'stopped' && now.includes(s.ref) && !old.includes(s.ref));
  if (open.length) out.push(review('PROTECTION_WEAKER', open.map((s) => s.ref)));
  if (before && before['position'] !== after['position']) out.push(review('ORDER_CHANGED'));
  if (before?.['enabled'] === true && after['enabled'] === false) out.push(review('RULE_SWITCHED_OFF'));
  return out.length ? out : [review('FILTERS_REQUESTS')];
}

// --- Access ---
export interface Selector { readonly type: string; readonly ref: string | null }
/** A made-up visitor. `admin` ones must always be able to enter administrative apps. */
export interface Visitor { readonly ref: string; readonly admin: boolean; readonly service: boolean; readonly holds: readonly string[] }
export interface PolicyFact { readonly ref: string | null; readonly decision: string; readonly include: readonly Selector[]; readonly exclude: readonly Selector[]; readonly require: readonly Selector[] }
export interface AppFact { readonly ref: string | null; readonly administrative: boolean; /** In order. Null when one cannot be read. */ readonly policies: readonly PolicyFact[] | null }
const fits = (s: Selector, v: Visitor): boolean => (s.type === 'everyone' ? true : s.type === 'any_valid_service_token' ? v.service : v.holds.includes(s.ref ?? ''));
export function enters(app: readonly PolicyFact[], v: Visitor): boolean {
  const applies = (p: PolicyFact): boolean => p.include.some((s) => fits(s, v)) && p.require.every((s) => fits(s, v)) && !p.exclude.some((s) => fits(s, v));
  // Bypass and service policies are looked at first, then the others in order. Nobody enters by default.
  if (app.some((p) => ['bypass', 'non_identity'].includes(p.decision) && applies(p))) return true;
  return app.find((p) => ['allow', 'deny'].includes(p.decision) && applies(p))?.decision === 'allow';
}
const policy = (ref: string, v: Value): PolicyFact => ({ ref, decision: String(v['decision']), include: v['include'] as readonly Selector[], exclude: (v['exclude'] ?? []) as readonly Selector[], require: (v['require'] ?? []) as readonly Selector[] });
export function accessFindings(ref: string, after: Value, apps: readonly AppFact[], visitors: readonly Visitor[]): Finding[] {
  if (apps.some((a) => a.policies === null)) return [stop('POLICIES_UNREADABLE')];
  if (apps.some((a) => a.ref === null)) return [stop('UNOWNED_APP')];
  if (!visitors.some((v) => v.admin) || !visitors.some((v) => !v.admin && !v.service && !v.holds.length)) return [stop('VISITORS_MISSING')];
  const next = policy(ref, after);
  const out: Finding[] = [];
  const [gain, lose, out2]: [Set<string>, Set<string>, Set<string>] = [new Set(), new Set(), new Set()];
  for (const a of apps) {
    const now = a.policies ?? [];
    const then = now.map((p) => (p.ref === ref ? next : p));
    for (const v of visitors) {
      const [was, is] = [enters(now, v), enters(then, v)];
      if (!was && is) gain.add(v.ref);
      if (was && !is) lose.add(v.ref);
    }
    if (a.administrative && !visitors.some((v) => v.admin && enters(then, v))) out2.add(a.ref ?? '');
    const stranger = visitors.find((v) => !v.admin && !v.service && !v.holds.length);
    if (a.administrative && stranger && enters(then, stranger)) out.push(stop('ADMIN_OPEN_TO_ALL', [a.ref]));
  }
  if (out2.size) out.push(stop('LAST_ADMIN', [...out2]));
  if (gain.size) out.push(review('ACCESS_BROADENED', [...gain]));
  if (lose.size) out.push(review('LOSES_ACCESS', [...lose]));
  if (apps.length > 1) out.push(review('SHARED_POLICY', apps.map((a) => a.ref)));
  // Nothing changes for the visitors we know. Someone still has to look at it.
  return out.length ? out : [review('ACCESS_RULE')];
}

// --- live settings and secrets of a Worker ---
export interface LiveFact { /** Versions that get traffic now. */ readonly serving: number; /** The newest version is the serving one. */ readonly newestServes: boolean }
/** Cloudflare makes a new version from the newest one and gives it all traffic at once. */
const liveFindings = (live: LiveFact): Finding[] => [review('SERVES_AT_ONCE'), ...(live.serving !== 1 ? [stop('SPLIT_TRAFFIC')] : []), ...(live.newestServes ? [] : [stop('STAGED_VERSION')])];
const DATA: ReadonlySet<string> = new Set(['d1', 'r2', 'kv', 'queue', 'durable-object']);
export function settingsFindings(before: Value, after: Value, live: LiveFact): Finding[] {
  const [was, is] = [before['bindings'] as readonly Binding[], after['bindings'] as readonly Binding[]];
  const gone = was.filter((b) => !is.some((x) => x.name === b.name));
  const added = is.filter((b) => !was.some((x) => x.name === b.name));
  const out = liveFindings(live);
  // The code that serves still asks for the old name.
  const renamed = gone.filter((b) => b.ref !== null && added.some((x) => x.type === b.type && x.ref === b.ref));
  if (renamed.length) out.push(stop('BINDING_RENAMED', renamed.map((b) => b.ref)));
  if (gone.length > renamed.length) out.push(review('BINDING_REMOVED', gone.filter((b) => !renamed.includes(b)).map((b) => b.ref ?? 'none')));
  const moved = was.filter((b) => DATA.has(b.type) && is.some((x) => x.name === b.name && x.ref !== b.ref));
  if (moved.length) out.push(review('DATA_LEFT_BEHIND', moved.map((b) => b.ref)));
  if (String(after['compatibilityDate']) < String(before['compatibilityDate'])) out.push(review('OLDER_RUNTIME'));
  if (before['observability'] === true && after['observability'] === false) out.push(review('LOGS_SWITCHED_OFF'));
  return out;
}
export function secretFindings(before: Value, after: Value, live: LiveFact): Finding[] {
  return [...liveFindings(live), ...(before['secretRef'] !== after['secretRef'] ? [review('OTHER_SECRET')] : Number(after['secretVersion']) < Number(before['secretVersion']) ? [review('OLDER_SECRET')] : [])];
}

