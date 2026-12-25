// A small zone and account that are shared with strangers. Every text that a
// provider answer holds and that must not be shown contains CANARY.
import assert from 'node:assert/strict';
import { validate } from '../../../../src/core/json-schema.ts';
import { compileCatalog, operationId, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type AssignedScope, createInventory, INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { type Control, CONTROLS, CONTROLS_FRAGMENT, createControls, type Part, Snapshots, type View } from '../../../../src/cloudflare/posture/controls/index.ts';
import { ACCOUNT, counter, failure, hex, page, REF_KEY, REQUEST_ID, scopeOf, type Script, uuid, world, ZONE } from '../../inventory/graph/support/fakes.ts';

export const CANARY = 'canary-7f3a-do-not-show';
const FRAGMENTS = [INVENTORY_FRAGMENT, CONTROLS_FRAGMENT];
export const catalog = compileCatalog(FRAGMENTS, { ungated: true });
export const OPS = FRAGMENTS.flatMap((f) => f.operations.map(operationId));
export const ZONE_GRANTS = ['Zone Read', 'DNS Read', 'Zone Settings Read', 'Zone WAF Read', 'Domain API Gateway Read'];
export const ACCOUNT_GRANTS = ['Account Settings Read', 'Access: Apps and Policies Read', 'Zero Trust Read'];

export const ID = {
  www: hex(0x71), api: hex(0x72), gone: hex(0x73), strangerDns: hex(0x7f), managed: hex(0x81), rate: hex(0x82), custom: hex(0x83), strangerRules: hex(0x8f), cloudflare: hex(0x8a), admin: uuid(0x91), docs: uuid(0x92), strangerApp: uuid(0x9f),
  create: uuid(0xa1), strangerApi: uuid(0xaf), malware: uuid(0xb2), office: uuid(0xb1), strangerGateway: uuid(0xbf),
};
const inZone = { account: 'main', zone: 'site' };
export const SCOPE: AssignedScope = scopeOf({
  environment: 'production', allowedOps: OPS, accounts: [{ alias: 'main', accountId: ACCOUNT, grants: ACCOUNT_GRANTS }], zones: [{ alias: 'site', zoneId: ZONE, account: 'main', grants: ZONE_GRANTS }],
  resources: [
    { alias: 'www', kind: 'dns-record', providerId: ID.www, ...inZone }, { alias: 'api', kind: 'dns-record', providerId: ID.api, ...inZone },
    { alias: 'managed-rules', kind: 'ruleset', providerId: ID.managed, ...inZone }, { alias: 'rate-limit', kind: 'ruleset', providerId: ID.rate, ...inZone }, { alias: 'shared-rules', kind: 'ruleset', providerId: ID.custom, ...inZone },
    { alias: 'admin', kind: 'access-app', providerId: ID.admin, account: 'main' }, { alias: 'docs', kind: 'access-app', providerId: ID.docs, account: 'main' },
    { alias: 'create-project', kind: 'api-operation', providerId: ID.create, ...inZone },
    { alias: 'malware', kind: 'gateway-rule', providerId: ID.malware, account: 'main' }, { alias: 'office', kind: 'gateway-rule', providerId: ID.office, account: 'main' },
  ],
});
export const without = (...aliases: string[]): AssignedScope => ({ ...SCOPE, resources: SCOPE.resources.filter((r) => !aliases.includes(r.alias)) });

const head = (id: string, phase: string, kind = 'zone') => ({ id, name: CANARY, description: CANARY, kind, phase, version: '3', last_updated: '2026-01-01T00:00:00Z' });
export const RULES: Readonly<Record<string, object>> = {
  [ID.managed]: { ...head(ID.managed, 'http_request_firewall_managed'), rules: [
    { id: 'r-skip', action: 'skip', enabled: true, expression: `http.host eq "${CANARY}"`, description: CANARY, action_parameters: { phases: ['http_ratelimit', CANARY] } },
    { id: 'r-managed', action: 'execute', enabled: true, expression: 'true', action_parameters: { id: ID.cloudflare, overrides: { rules: [{ id: CANARY, enabled: false }] } } },
    { id: 'r-shared', action: 'execute', enabled: false, expression: `ip.src eq ${CANARY}`, action_parameters: { id: ID.custom } },
    { id: 'r-lost', action: 'execute', enabled: true, expression: 'true', action_parameters: { id: ID.strangerRules } },
  ] },
  [ID.rate]: { ...head(ID.rate, 'http_ratelimit'), rules: [{ id: 'r-rate', action: 'block', enabled: true, expression: `http.request.uri.path wildcard "/${CANARY}/*"`, ratelimit: { characteristics: [CANARY] } }] },
};
export const ANSWERS: Readonly<Record<string, unknown>> = {
  'controls.read-dns/default': [
    { id: ID.www, type: 'CNAME', name: `www.${CANARY}.example`, content: `${CANARY}.pages.example`, proxied: true, comment: CANARY, tags: [CANARY], modified_on: '2026-01-01T00:00:00Z' },
    { id: ID.strangerDns, type: 'A', name: `other.${CANARY}.example`, content: '192.0.2.77', proxied: false },
    { id: ID.api, type: 'A', name: `api.${CANARY}.example`, content: '192.0.2.10', proxied: false, modified_on: '2026-01-02T00:00:00Z' },
  ],
  'controls.read-ssl/default': { id: 'ssl', value: 'strict', editable: true }, 'controls.read-min-tls-version/default': { id: 'min_tls_version', value: '1.2', editable: true },
  'controls.read-rulesets/default': [head(ID.managed, 'http_request_firewall_managed'), head(ID.rate, 'http_ratelimit'), head(ID.cloudflare, 'http_request_firewall_managed', 'managed'), head(ID.custom, 'http_request_firewall_managed', 'custom')],
  'controls.read-access-apps/default': [
    { id: ID.admin, name: CANARY, domain: `admin.${CANARY}.example`, type: 'self_hosted', aud: CANARY, allowed_idps: [CANARY] }, { id: ID.strangerApp, name: CANARY, type: 'saas' }, { id: ID.docs, name: CANARY, type: 'self_hosted' },
  ],
  'controls.read-api-operations/default': [{ operation_id: ID.create, method: 'POST', host: `${CANARY}.example`, endpoint: `/${CANARY}/{var1}`, last_updated: '2026-01-01T00:00:00Z' }, { operation_id: ID.strangerApi, method: 'GET', host: CANARY, endpoint: '/' }],
  'controls.read-gateway-rules/default': [
    { id: ID.office, name: CANARY, precedence: 30, action: 'allow', enabled: true, filters: ['http'], traffic: '', identity: `identity.email == "${CANARY}@example.com"`, device_posture: '' },
    { id: ID.strangerGateway, name: CANARY, precedence: 10, action: 'block', enabled: true, filters: ['dns'], traffic: CANARY },
    { id: ID.malware, name: CANARY, precedence: 20, action: 'block', enabled: true, filters: ['dns'], traffic: `any(dns.security_category[*] in {${CANARY}})` },
  ],
};
export const POLICIES: Readonly<Record<string, unknown>> = {
  [ID.admin]: [
    { id: 'p-a', name: CANARY, decision: 'deny', precedence: 2, include: [{ everyone: {} }] },
    { id: 'p-b', name: CANARY, decision: 'allow', precedence: 1, reusable: true, include: [{ email: { email: `${CANARY}@example.com` } }, { email: { email: `b.${CANARY}@example.com` } }, { okta: { name: CANARY } }], require: [{ geo: { country_code: 'XX' } }], exclude: [{ [CANARY]: {} }] },
  ],
  [ID.docs]: [{ id: 'p-9', name: CANARY, decision: 'bypass', precedence: 1, include: [{ everyone: {} }] }],
};
const text = (v: unknown): v is string => typeof v === 'string';
/** A string stands for a failure of that kind. */
export const provider = (more: Readonly<Record<string, unknown>> = {}, rules: Readonly<Record<string, unknown>> = RULES, policies: Readonly<Record<string, unknown>> = POLICIES): Script => ({ operation, scope }) => {
  const answer = operation === 'controls.read-ruleset/default' ? { ...rules, ...(more[operation] as object) }[scope.path['ruleset_id']!] : operation === 'controls.read-access-policies/default' ? policies[scope.path['app_id']!] : { ...ANSWERS, ...more }[operation];
  return text(answer) ? failure(answer as 'DENIED') : page(answer ?? null);
};

export interface Data { readonly snapshotRef: string; readonly target: string; readonly parts: readonly Part[]; readonly items: readonly Control[] }
export const dataOf = (r: Result): Data => { assert.ok(r.data, `${r.status} ${r.error?.code}`); return r.data as Data; };
/** Checks each control against the exact shape of its type, which is closer than the shape of the list. */
export function exact(view: View, controls: readonly Control[]): void {
  for (const c of controls) {
    const schema = CONTROLS[view].find((s) => (s['properties'] as Record<string, { const?: string }>)['type']!.const === c.type);
    assert.deepEqual(validate(schema, c).errors, [], JSON.stringify(c));
  }
}

export function setup(answer: Script = provider(), scope: AssignedScope = SCOPE, more: { readonly maxReads?: number; readonly snapshots?: Snapshots } = {}) {
  const w = world(scope);
  w.answer = answer;
  w.decision = () => 'approved';
  const inventory = createInventory({ ...w.ports, catalog, readers: READERS, declaration: null, refKey: REF_KEY, random: counter(), ...(more.maxReads === undefined ? {} : { maxReads: more.maxReads }) });
  const controls = createControls({ session: inventory.session, ...(more.snapshots ? { snapshots: more.snapshots } : {}) });
  const ref = (alias: string, kind?: string): string => inventory.session.refOf([...inventory.graph().nodes.values()].find((n) => n.alias === alias && (!kind || n.kind === kind))!.key);
  const ask = (view: View | string, target = ref(['access', 'gateway'].includes(view) ? 'main' : 'site'), extra: object = {}): Promise<Result> => controls.call('controls.inspect', { v: 1, requestId: REQUEST_ID, target, view, ...extra });
  const items = async (view: View): Promise<readonly Control[]> => { const d = dataOf(await ask(view)); exact(view, d.items); return d.items; };
  return { w, inventory, controls, ref, ask, items, calls: () => w.attempts.map((a) => [a.operation.replace('controls.', '').replace('/default', ''), a.scope.zoneId ?? a.scope.accountId, ...Object.values(a.scope.path)].join(' ')) };
}
/** The part of a control that a test compares, as one line. */
export const line = (c: Control, ...facts: string[]): string => [c.type, c.state, ...c.reasons, ...facts.map((f) => (c[f] === undefined ? '-' : [c[f]].flat().join('+')))].join(' ');
