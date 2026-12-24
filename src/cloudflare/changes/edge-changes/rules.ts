// What a network or security change does to everything around it. Pure functions:
// they get facts and give codes with handles, never names or addresses.
import { digestJson } from '../../../core/digest.ts';
import type { Binding, Value } from '../planner/index.ts';

/** `stop`: no approval can allow it here. `review`: the reviewer has to confirm this very code. */
export interface Finding { readonly code: string; readonly level: 'stop' | 'review'; readonly refs: readonly string[] }
type Known = readonly (string | null)[];
const found = (level: Finding['level'], code: string, refs: Known = []): Finding => ({ code, level, refs: [...new Set(refs.map((r) => r ?? 'unknown'))].sort() });
const stop = (code: string, refs?: Known): Finding => found('stop', code, refs);
const review = (code: string, refs?: Known): Finding => found('review', code, refs);

// --- routes ---
export interface RouteFact { readonly ref: string | null; readonly pattern: string; readonly worker: string | null }
interface Pattern { readonly scheme: string | null; readonly host: string; readonly anyHost: boolean; readonly path: string; readonly anyPath: boolean }
const SHAPE = /^(?:(https?):\/\/)?(\*?)([a-z0-9._-]*)(\/[^?*#]*)?(\*?)$/i;
/** Null for a text that Cloudflare could not have as a route, or that this code does not know. */
const pattern = (text: string): Pattern | null => {
  const [, scheme, star, host = '', path = '/', end] = SHAPE.exec(text) ?? [];
  // Without a path there is an implied `/`, and a star at the end would belong to the host.
  if (star === undefined || (!host && !star) || (end && !text.replace(/^https?:\/\//i, '').includes('/'))) return null;
  return { scheme: scheme?.toLowerCase() ?? null, host: host.toLowerCase(), anyHost: star === '*', path, anyPath: end === '*' };
};
export const readable = (text: string): boolean => pattern(text) !== null;
export const hostOf = (text: string): string => text.slice(0, text.indexOf('/')).toLowerCase();
const covers = (a: string, wild: boolean, b: string, end: boolean): boolean => (wild ? (end ? b.endsWith(a) : b.startsWith(a)) : a === b);
const meet = (a: string, aw: boolean, b: string, bw: boolean, end: boolean): boolean => (bw && !aw ? covers(b, bw, a, end) : aw && !bw ? covers(a, aw, b, end) : aw && bw ? covers(a, true, b, end) || covers(b, true, a, end) : a === b);
/** Whether some request fits both patterns. An unknown pattern might fit everything. */
export function overlap(a: string, b: string): boolean {
  const [x, y] = [pattern(a), pattern(b)];
  if (!x || !y) return true;
  return (x.scheme === null || y.scheme === null || x.scheme === y.scheme) && meet(x.host, x.anyHost, y.host, y.anyHost, true) && meet(x.path, x.anyPath, y.path, y.anyPath, false);
}
/** Whether every request that fits `b` fits `a` too. */
export function contains(a: string, b: string): boolean {
  const [x, y] = [pattern(a), pattern(b)];
  return x !== null && y !== null && (x.scheme === null || x.scheme === y.scheme) && (x.anyHost ? y.host.endsWith(x.host) : !y.anyHost && x.host === y.host) && (x.anyPath ? y.path.startsWith(x.path) : !y.anyPath && x.path === y.path);
}
/** Whether a request that fits both goes to `a`. Cloudflare picks the most specific one, host first. */
export function wins(a: string, b: string): boolean {
  const [x, y] = [pattern(a), pattern(b)];
  if (!x || !y) return false;
  if (x.anyHost !== y.anyHost) return !x.anyHost;
  if (x.host.length !== y.host.length) return x.host.length > y.host.length;
  // A known fault that Cloudflare documents: `/images*` takes the requests of `/images/*`.
  if (x.anyPath && y.anyPath && (x.path === `${y.path}/` || y.path === `${x.path}/`)) return x.path.length < y.path.length;
  return x.anyPath !== y.anyPath && x.path === y.path ? !x.anyPath : x.path.length > y.path.length;
}
/** What the inventory says about the Worker that a route wants. */
export type WorkerFact = 'known' | 'unknown' | 'other-environment';
export function routeFindings(before: Value | null, after: Value, others: readonly RouteFact[], target: WorkerFact): Finding[] {
  const mine = String(after['pattern']);
  const worker = after['worker'] as string | null;
  const near = others.filter((r) => overlap(r.pattern, mine));
  // Cloudflare does not say whether a scheme makes a pattern more specific, so nobody can tell who gets the request.
  const unclear = near.filter((r) => pattern(r.pattern)?.scheme !== null);
  const taken = near.filter((r) => wins(mine, r.pattern) && r.worker !== worker);
  const shadow = near.filter((r) => wins(r.pattern, mine) && r.worker !== worker);
  const old = before ? others.filter((r) => overlap(r.pattern, String(before['pattern']))) : [];
  const same = near.filter((r) => r.pattern.toLowerCase() === mine.toLowerCase());
  const out: Finding[] = [review('SERVES_AT_ONCE')];
  if (unclear.length) out.push(stop('ROUTES_UNREADABLE', unclear.map((r) => r.ref)));
  if (same.length) out.push(stop('ROUTE_DUPLICATE', same.map((r) => r.ref)));
  if (target === 'unknown') out.push(stop('WORKER_UNKNOWN'));
  if (target === 'other-environment') out.push(stop('WORKER_OF_OTHER_ENVIRONMENT'));
  // Taking requests from a route that nobody here owns is never a side effect.
  if (taken.some((r) => r.ref === null)) out.push(stop('UNOWNED_ROUTE'));
  if (taken.some((r) => r.ref !== null)) out.push(review('TAKES_REQUESTS', taken.map((r) => r.ref)));
  if (shadow.length) out.push(review('PARTLY_SHADOWED', shadow.map((r) => r.ref)));
  if (worker === null) out.push(review('WORKER_SWITCHED_OFF'));
  else {
    // Requests that no Worker had until now went to the origin.
    const had = [...near, ...(before ? [{ pattern: String(before['pattern']), worker: before['worker'] as string | null }] : [])];
    if (!had.some((r) => r.worker !== null && contains(r.pattern, mine))) out.push(review('TAKES_FROM_ORIGIN'));
  }
  if (before && before['pattern'] !== after['pattern']) out.push(review('OLD_PATTERN_FALLS_TO', old.map((r) => r.ref)));
  if (before && worker !== null && before['worker'] !== null && before['worker'] !== worker) out.push(review('OTHER_WORKER'));
  return out;
}

// --- DNS ---
export interface RecordFact { readonly ref: string | null; readonly name: string; readonly type: string; readonly content: string | null; readonly proxied: boolean; readonly ttlSeconds: number }
/** `records` has those of the name, of its parents, of the wildcards above it, and those with the same content anywhere in the zone. */
export interface DnsContext { readonly zone: string; readonly records: readonly RecordFact[]; readonly routes: readonly RouteFact[] }
const ADDRESS: ReadonlySet<string> = new Set(['A', 'AAAA', 'CNAME']);
export const inZone = (name: string, zone: string): boolean => name === zone || name.endsWith(`.${zone}`);
/** The name and its parents inside the zone, without the zone itself. Any of them may be delegated. */
export const parentsIn = (name: string, zone: string): string[] => { const out: string[] = []; for (let n = name; n !== zone && inZone(n, zone); n = n.slice(n.indexOf('.') + 1)) out.push(n); return out; };

/** The wildcards that could answer for a name, nearest first. */
export const wildcardsOver = (name: string, zone: string): string[] => [...parentsIn(name, zone).slice(1), zone].map((p) => `*.${p}`).filter((w) => w !== name);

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
  // An alias that Cloudflare does not hide may not share its name with anything else. At the top of the zone it is flattened.
  const bare = name === ctx.zone ? [] : type === 'CNAME' ? (after['proxied'] === true ? [] : same.filter((r) => !ADDRESS.has(r.type))) : ADDRESS.has(type) ? [] : same.filter((r) => r.type === 'CNAME' && !r.proxied);
  if (bare.length) out.push(stop('CNAME_CONFLICT', bare.map((r) => r.ref)));
  if (type === 'CNAME' && name === ctx.zone) out.push(review('APEX_ALIAS'));
  const twin = same.filter((r) => r.type === type && r.content !== null && r.content === after['content']);
  if (twin.length) out.push(stop('DUPLICATE_RECORD', twin.map((r) => r.ref)));
  const hosts = ctx.routes.filter((r) => overlap(r.pattern, `${name}/*`));
  const at = hosts.map((r) => r.ref);
  const moved = !before || before['content'] !== after['content'];
  const address = ADDRESS.has(type);
  if (before?.['proxied'] === true && after['proxied'] === false) out.push(review('ORIGIN_EXPOSED'), ...(hosts.length ? [review('ROUTES_BYPASSED', at)] : []));
  else if (address && after['proxied'] === false && moved) {
    // The same origin is behind the proxy elsewhere, and this record tells everyone where it is.
    const hidden = ctx.records.filter((r) => r.proxied && r.content !== null && r.content === after['content']);
    if (hidden.length) out.push(review('ORIGIN_EXPOSED', hidden.map((r) => r.ref)));
  }
  if (before?.['proxied'] === false && after['proxied'] === true) out.push(review('NOW_PROXIED', at));
  if (address && hosts.length && moved && !out.some((f) => f.code === 'ROUTES_BYPASSED')) out.push(review('SHARED_DOMAIN', at));
  if ((address || type === 'MX') && (before ? moved || before['priority'] !== after['priority'] : type === 'MX')) out.push(review('TRAFFIC_MOVES'));
  if (!before && !same.length) {
    // Any record at a name switches the wildcard off for it, whatever its type.
    const wild = ctx.records.filter((r) => wildcardsOver(name, ctx.zone).includes(r.name));
    if (wild.length) out.push(review('HIDES_WILDCARD', wild.map((r) => r.ref)));
    const covered = wild.filter((r) => r.proxied);
    // Until now the wildcard sent this name through the proxy, with its routes and its protection.
    if (covered.length && address && after['proxied'] === false) out.push(review('LOSES_PROXY', covered.map((r) => r.ref)), ...(hosts.length ? [review('ROUTES_BYPASSED', at)] : []));
    if (wild.some((r) => ADDRESS.has(r.type)) && !address) out.push(review('STOPS_ANSWERING', at));
  }
  if (name.startsWith('*.')) out.push(review('WILDCARD'));
  if (before && before['type'] !== type) out.push(review('TYPE_CHANGED'));
  // The name had an address, and now it has none. Its routes and visitors get nothing any more.
  if (before && ADDRESS.has(String(before['type'])) && !address && !same.some((r) => ADDRESS.has(r.type))) out.push(review('STOPS_ANSWERING', at));
  if (before && ttl(after) > ttl(before)) out.push(review('TTL_RAISED'));
  return out.length ? out : [review('DNS_ANSWER')];
}
const ttl = (v: Value): number => (v['ttlSeconds'] === 'auto' || v['proxied'] === true ? 300 : Number(v['ttlSeconds']));
/** How long resolvers may still give the old answer: from the record, from others of its name and type, or from a wildcard. */
export function lagSeconds(before: Value | null, after: Value, ctx: DnsContext): number {
  const name = String(after['name']).toLowerCase();
  const same = ctx.records.filter((r) => r.name === name);
  const old = [...same.filter((r) => r.type === after['type'] || r.type === before?.['type']), ...(before || same.length ? [] : ctx.records.filter((r) => wildcardsOver(name, ctx.zone).includes(r.name)))];
  // Without a record there was no answer, and resolvers remember that too.
  return Math.max(before ? ttl(before) : 1_800, ...old.map((r) => r.ttlSeconds));
}

// --- TLS ---
const ORDER: Readonly<Record<string, readonly string[]>> = { min_tls_version: ['1.0', '1.1', '1.2', '1.3'], ssl: ['off', 'flexible', 'full', 'strict'], always_use_https: ['off', 'on'], automatic_https_rewrites: ['off', 'on'], tls_1_3: ['off', 'zrt', 'on'] };
/** Settings that only make sense together, with the current value of the other one. Null when it cannot be read. */
export const TLS_PAIR: Readonly<Record<string, string>> = { min_tls_version: 'tls_1_3', tls_1_3: 'min_tls_version' };
export function tlsFindings(before: Value | null, after: Value, other: string | null): Finding[] {
  const [setting, value] = [String(after['setting']), String(after['value'])];
  const order = ORDER[setting] ?? [];
  const [was, is] = [order.indexOf(String(before?.['value'])), order.indexOf(value)];
  const out: Finding[] = [review('WHOLE_ZONE')];
  if (TLS_PAIR[setting] !== undefined && other === null) out.push(stop('SETTINGS_UNREADABLE'));
  // Then no version is left that a visitor may use.
  if ((setting === 'tls_1_3' && value === 'off' && other === '1.3') || (setting === 'min_tls_version' && value === '1.3' && other === 'off')) out.push(stop('NO_TLS_LEFT'));
  // Traffic without encryption to the origin is never a step on the way to something.
  if (setting === 'ssl' && is < 2) out.push(stop('UNENCRYPTED_ORIGIN'));
  // From here on Cloudflare refuses an origin whose certificate is self-signed, expired or for another name.
  if (setting === 'ssl' && value === 'strict' && was !== is) out.push(review('ORIGIN_CERTIFICATE_REQUIRED'));
  // An origin that only speaks HTTP is down from here on.
  if (setting === 'ssl' && is >= 2 && was < 2) out.push(review('ORIGIN_HTTPS_REQUIRED'));
  if (is < was) out.push(review('PROTECTION_WEAKER'));
  if (is > was && setting === 'min_tls_version') out.push(review('OLD_CLIENTS_REFUSED'));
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
/** How much a rule keeps out. `skip-other` lets a request past other products only, so here it decides nothing. */
const STRENGTH: Readonly<Record<string, number>> = { skip: 0, 'skip-other': 1, log: 1, js_challenge: 2, managed_challenge: 2, block: 3 };
export const RULE_ACTIONS: ReadonlySet<string> = new Set(Object.keys(STRENGTH));
/** Which rule decides about a request, in order. A challenge stops a client that cannot answer it. */
export function decide(rules: readonly RuleFact[], request: Readonly<Record<string, string>>): 'pass' | 'stopped' {
  for (const r of rules) {
    if (!r.enabled || STRENGTH[r.action] === 1 || !(r.match === 'any' ? r.conditions.some((c) => holds(c, request)) : r.conditions.every((c) => holds(c, request)))) continue;
    return r.action === 'skip' ? 'pass' : 'stopped';
  }
  return 'pass';
}
/** Whether every request that fits `a` surely fits `b`. When nobody can tell, it says no. */
const implies = (a: Condition, b: Condition): boolean => a.field === b.field && a.operator === b.operator && (
  a.operator === 'ge' ? Number(a.values[0]) >= Number(b.values[0])
    : a.operator === 'not_in' ? b.values.every((v) => a.values.includes(v))
      : a.values.every((v) => b.values.includes(v) || (a.operator === 'prefix' && b.values.some((x) => v.startsWith(x)))));
/** Whether `wide` surely catches every request that `narrow` catches. */
const catchesAll = (wide: RuleFact, narrow: RuleFact): boolean => {
  const fitsWide = (n: Condition): boolean => (wide.match === 'any' ? wide.conditions.some((w) => implies(n, w)) : wide.conditions.every((w) => implies(n, w)));
  if (narrow.match === 'any') return narrow.conditions.every(fitsWide);
  return wide.match === 'any' ? narrow.conditions.some(fitsWide) : wide.conditions.every((w) => narrow.conditions.some((n) => implies(n, w)));
};
const rule = (ref: string, v: Value): RuleFact => ({ ref, action: String(v['action']), enabled: v['enabled'] === true, match: String(v['match']), conditions: v['conditions'] as readonly Condition[] });
/** `others` is the whole ruleset in order without this rule, or null when a rule in it cannot be read. */
export function wafFindings(ref: string, before: Value | null, after: Value, others: readonly RuleFact[] | null, samples: readonly Sample[]): Finding[] {
  if (!others) return [stop('RULESET_UNREADABLE')];
  const at = (v: Value | null): RuleFact[] => { const all = [...others]; if (v) all.splice(Number(v['position']) - 1, 0, rule(ref, v)); return all; };
  const [was, will] = [at(before), at(after)];
  // A request that says nothing about a field that some rule asks for proves nothing.
  const fields = new Set([...was, ...will].flatMap((r) => r.conditions.map((c) => c.field)));
  if ((['pass', 'stopped'] as const).some((e) => !samples.some((s) => s.expect === e)) || samples.some((s) => [...fields].some((f) => s.request[f] === undefined))) return [stop('SAMPLES_MISSING')];
  const wrong = (rules: readonly RuleFact[]): string[] => samples.filter((s) => decide(rules, s.request) !== s.expect).map((s) => s.ref);
  const [old, now] = [wrong(was), wrong(will)];
  const out: Finding[] = [];
  if (Number(after['position']) > others.length + 1) out.push(stop('POSITION_BEYOND_END'));
  const lost = samples.filter((s) => s.expect === 'pass' && now.includes(s.ref));
  if (lost.length) out.push(stop('BLOCKS_NEEDED_TRAFFIC', lost.map((s) => s.ref)));
  const open = samples.filter((s) => s.expect === 'stopped' && now.includes(s.ref) && !old.includes(s.ref));
  const other = before !== null && digestJson([before['match'], before['conditions']]) !== digestJson([after['match'], after['conditions']]);
  const [a, b] = [before ? STRENGTH[String(before['action'])] ?? 0 : 1, STRENGTH[String(after['action'])] ?? 0];
  // The samples are only examples. A weaker action, or an exception that is wider or switched on, is one whatever they show.
  const less = before !== null && before['enabled'] === true && a >= 2 && !catchesAll(rule(ref, after), rule(ref, before));
  const loose = (before !== null && b < a) || less || (after['action'] === 'skip' && after['enabled'] === true && (other || before?.['enabled'] !== true));
  if (open.length || loose) out.push(review('PROTECTION_WEAKER', open.map((s) => s.ref)));
  if (other) out.push(review('OTHER_REQUESTS'));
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
const TOKENS: ReadonlySet<string> = new Set(['service_token', 'any_valid_service_token']);
/** Bypass and Service Auth know nobody's login, and only Service Auth looks at a token. Elsewhere Cloudflare ignores or refuses the selector. */
const works = (decision: string, s: Selector): boolean => (s.type === 'everyone' ? true : TOKENS.has(s.type) ? decision === 'non_identity' : ['allow', 'deny'].includes(decision));
const fits = (p: PolicyFact, s: Selector, v: Visitor): boolean => works(p.decision, s) && (s.type === 'everyone' ? true : s.type === 'any_valid_service_token' ? v.service : v.holds.includes(s.ref ?? ''));
const misfit = (p: PolicyFact): boolean => [...p.include, ...p.exclude, ...p.require].some((s) => !works(p.decision, s));
const OPENNESS: Readonly<Record<string, number>> = { deny: 0, allow: 1, non_identity: 1, bypass: 2 };
const lacks = (a: readonly Selector[], b: readonly Selector[]): boolean => b.some((s) => !a.some((x) => x.type === s.type && x.ref === s.ref));
/** Whether the rule could admit someone new, whoever that is. */
const wider = (a: PolicyFact, b: PolicyFact): boolean => {
  if (a.decision !== b.decision) return b.decision !== 'deny' && (OPENNESS[b.decision] ?? 0) >= (OPENNESS[a.decision] ?? 0);
  const [x, y] = a.decision === 'deny' ? [b, a] : [a, b];
  return lacks(x.include, y.include) || lacks(y.exclude, x.exclude) || lacks(y.require, x.require);
};
export function enters(app: readonly PolicyFact[], v: Visitor): boolean {
  const applies = (p: PolicyFact): boolean => p.include.some((s) => fits(p, s, v)) && p.require.every((s) => fits(p, s, v)) && !p.exclude.some((s) => fits(p, s, v));
  // A service has no login, so a policy that needs one never lets it in.
  const own = v.service ? [] : app;
  // Bypass and service policies are looked at first, then the others in order. Nobody enters by default.
  if (app.some((p) => ['bypass', 'non_identity'].includes(p.decision) && applies(p))) return true;
  return own.find((p) => ['allow', 'deny'].includes(p.decision) && applies(p))?.decision === 'allow';
}
const policy = (ref: string, v: Value): PolicyFact => ({ ref, decision: String(v['decision']), include: v['include'] as readonly Selector[], exclude: (v['exclude'] ?? []) as readonly Selector[], require: (v['require'] ?? []) as readonly Selector[] });
export function accessFindings(ref: string, after: Value, apps: readonly AppFact[], visitors: readonly Visitor[], before: Value | null = null): Finding[] {
  if (apps.some((a) => a.policies === null)) return [stop('POLICIES_UNREADABLE')];
  if (apps.some((a) => a.ref === null)) return [stop('UNOWNED_APP')];
  if (!visitors.some((v) => v.admin) || !visitors.some((v) => !v.admin && !v.service && !v.holds.length)) return [stop('VISITORS_MISSING')];
  const next = policy(ref, after);
  const now = apps.flatMap((a) => a.policies ?? []).find((p) => p.ref === ref);
  const odd = [next, ...apps.flatMap((a) => a.policies ?? []).filter((p) => p.ref !== ref)].filter(misfit);
  const out: Finding[] = odd.length ? [stop('SELECTOR_MISFIT', odd.map((p) => p.ref))] : [];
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
  if (gain.size || (now && wider(now, next))) out.push(review('ACCESS_BROADENED', [...gain]));
  if (lose.size) out.push(review('LOSES_ACCESS', [...lose]));
  // Someone who was let in once stays in for that long, also after the policy has changed.
  if (before && Number(after['sessionMinutes']) > Number(before['sessionMinutes'])) out.push(review('SESSION_LONGER'));
  if (apps.length > 1) out.push(review('SHARED_POLICY', apps.map((a) => a.ref)));
  // Nothing changes for the visitors we know. Someone still has to look at it.
  return out.length ? out : [review('ACCESS_RULE')];
}

// --- live settings and secrets of a Worker ---
export interface LiveFact { /** Versions that get traffic now. */ readonly serving: number; /** The newest version is the serving one. */ readonly newestServes: boolean; /** Digest of the serving versions. */ readonly versions: string; /** Logging has settings that this code does not know. */ readonly moreLogging: boolean }
/** Cloudflare makes a new version from the newest one and gives it all traffic at once. */
const liveFindings = (live: LiveFact): Finding[] => [review('SERVES_AT_ONCE'), ...(live.serving !== 1 ? [stop('SPLIT_TRAFFIC')] : []), ...(live.newestServes ? [] : [stop('STAGED_VERSION')])];
/** Bindings that a recipe here can add or point somewhere else. The others only stay as they are. */
export const WRITABLE: ReadonlySet<string> = new Set(['d1', 'r2', 'kv', 'queue', 'service']);
const same = (a: Binding | undefined, b: Binding): boolean => a !== undefined && a.type === b.type && a.ref === b.ref;
/** Bindings that go away and that no recipe could bring back: a secret, a setting, a Durable Object. */
export const lostForGood = (before: Value, after: Value): string[] => (before['bindings'] as readonly Binding[]).filter((b) => !WRITABLE.has(b.type) && !same((after['bindings'] as readonly Binding[]).find((x) => x.name === b.name), b)).map((b) => b.name);
const DATA: ReadonlySet<string> = new Set(['d1', 'r2', 'kv', 'queue', 'durable-object']);
export function settingsFindings(before: Value, after: Value, live: LiveFact): Finding[] {
  const [was, is] = [before['bindings'] as readonly Binding[], after['bindings'] as readonly Binding[]];
  const gone = was.filter((b) => !is.some((x) => x.name === b.name && x.type === b.type));
  const added = is.filter((b) => !was.some((x) => x.name === b.name && x.type === b.type));
  const out = liveFindings(live);
  // The code that serves still asks for the old name.
  const renamed = gone.filter((b) => b.ref !== null && added.some((x) => x.type === b.type && x.ref === b.ref));
  if (renamed.length) out.push(stop('BINDING_RENAMED', renamed.map((b) => b.ref)));
  if (gone.length > renamed.length) out.push(review('BINDING_REMOVED', gone.filter((b) => !renamed.includes(b)).map((b) => b.ref ?? 'none')));
  const moved = was.filter((b) => DATA.has(b.type) && is.some((x) => x.name === b.name && x.type === b.type && x.ref !== b.ref));
  if (moved.length) out.push(review('DATA_LEFT_BEHIND', moved.map((b) => b.ref)));
  if (String(after['compatibilityDate']) < String(before['compatibilityDate'])) out.push(review('OLDER_RUNTIME'));
  if (String(after['compatibilityDate']) > String(before['compatibilityDate'])) out.push(review('NEWER_RUNTIME'));
  if (digestJson(before['compatibilityFlags']) !== digestJson(after['compatibilityFlags'])) out.push(review('RUNTIME_FLAGS_CHANGED'));
  const calls = is.filter((b) => b.type === 'service' && !same(was.find((x) => x.name === b.name), b));
  if (calls.length) out.push(review('CALLS_ANOTHER_WORKER', calls.map((b) => b.ref ?? 'none')));
  if (live.moreLogging && before['observability'] !== after['observability']) out.push(stop('LOGGING_UNREADABLE'));
  if (before['observability'] === true && after['observability'] === false) out.push(review('LOGS_SWITCHED_OFF'));
  return out;
}
export function secretFindings(before: Value, after: Value, live: LiveFact): Finding[] {
  return [...liveFindings(live), ...(before['secretRef'] !== after['secretRef'] ? [review('OTHER_SECRET')] : Number(after['secretVersion']) < Number(before['secretVersion']) ? [review('OLDER_SECRET')] : [])];
}

