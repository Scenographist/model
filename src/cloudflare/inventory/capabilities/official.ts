// What Cloudflare's published API description says about the calls of the catalogue.
// Facts only (method, path, permission groups, query parameters, status codes), so that
// a test can compare them with the catalogue offline.
import { type OperationSpec, operationId } from '../../architecture/catalog/index.ts';

export interface OfficialCall {
  readonly call: string;
  /** Null: the description has no such call. */
  readonly path: string | null;
  readonly deprecated: boolean;
  /** Any one of these may make the call. Null: the description names none. */
  readonly groups: readonly string[] | null;
  readonly query: readonly string[];
  readonly statuses: readonly string[];
}
export interface Official { readonly schema: typeof OFFICIAL_SCHEMA; readonly source: string; readonly sha256: string; readonly calls: readonly OfficialCall[] }
export const OFFICIAL_SCHEMA = 'sceno.cloudflare.official-calls/v1';

type Raw = Record<string, unknown>;
const own = (v: unknown, key: string): unknown => (typeof v === 'object' && v !== null && Object.hasOwn(v, key) ? (v as Raw)[key] : undefined);
const resolve = (api: Raw, v: unknown): unknown => {
  const ref = own(v, '$ref');
  return typeof ref === 'string' && ref.startsWith('#/') ? resolve(api, ref.slice(2).split('/').reduce<unknown>((a, k) => own(a, k.replaceAll('~1', '/').replaceAll('~0', '~')), api)) : v;
};
const part = (p: string): string => (p.startsWith('{') ? '{}' : p);
const parts = (path: string): string[] => path.split('/').map(part);
/** The exact path first. Then one where the description has a parameter for a fixed word of ours, such as `settings/{setting_id}`. */
function find(paths: readonly string[], ours: string): string | null {
  const want = parts(ours);
  const like = (loose: boolean): string | undefined => paths.find((p) => { const have = parts(p); return have.length === want.length && have.every((h, i) => h === want[i] || (loose && h === '{}')); });
  return like(false) ?? like(true) ?? null;
}

export function officialCalls(api: Raw, operations: readonly OperationSpec[]): OfficialCall[] {
  const all = own(api, 'paths') as Record<string, Raw>, wanted = new Map<string, readonly [string, string]>();
  for (const { provider: p } of operations) if (p.kind === 'rest') wanted.set(`${p.method} ${p.path}`, [p.method.toLowerCase(), p.path]);
  return [...wanted].sort(([a], [b]) => (a < b ? -1 : 1)).map(([call, [method, ours]]) => {
    const path = find(Object.keys(all).filter((p) => own(all[p], method) !== undefined), ours), op = path === null ? undefined : own(all[path], method);
    const params = [...((own(path === null ? null : all[path], 'parameters') ?? []) as unknown[]), ...((own(op, 'parameters') ?? []) as unknown[])].map((p) => resolve(api, p));
    const groups = own(op, 'x-api-token-group') as string[] | undefined;
    return {
      call, path, deprecated: own(op, 'deprecated') === true, groups: groups?.length ? [...groups].sort() : null,
      query: params.filter((p) => own(p, 'in') === 'query').map((p) => String(own(p, 'name'))).sort(), statuses: Object.keys((own(op, 'responses') ?? {}) as Raw).sort(),
    };
  });
}

const PAGE_PARAM = { page: 'page', cursor: 'cursor', page_token: 'page_token' } as const;
const PAGE_WORDS: readonly string[] = ['page', 'per_page', 'cursor', 'page_token', 'limit'];
/** Where the catalogue and the description differ. Each one needs an explanation, or a repair. */
export function differences(operations: readonly OperationSpec[], official: readonly OfficialCall[]): string[] {
  const calls = new Map(official.map((c) => [c.call, c])), out: string[] = [];
  for (const o of operations) {
    if (o.provider.kind !== 'rest') continue;
    const c = calls.get(`${o.provider.method} ${o.provider.path}`), say = (what: string) => out.push(`${operationId(o)}: ${what}`);
    if (!c || c.path === null) { say('no such call'); continue; }
    if (c.deprecated) say('deprecated');
    if (c.groups === null) say('no permission group named');
    else for (const { group } of o.permissions.candidates) if (!c.groups.includes(group)) say(`group not named: ${group}`);
    for (const q of Object.keys(o.provider.query)) if (!c.query.includes(q)) say(`unknown parameter: ${q}`);
    const p = o.paging, codec = p && p.codec !== 'single' ? p.codec : null;
    if (codec && !c.query.includes(PAGE_PARAM[codec])) say(`no parameter ${PAGE_PARAM[codec]}`);
    if (p?.sizeParam && !c.query.includes(p.sizeParam)) say(`no parameter ${p.sizeParam}`);
    if (!codec) for (const q of c.query) if (PAGE_WORDS.includes(q)) say(`offers paging by ${q}, which is not followed`);
  }
  return out;
}
