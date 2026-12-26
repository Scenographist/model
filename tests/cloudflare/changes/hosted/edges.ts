import { HANDLES } from '../../../../src/cloudflare/changes/hosted/index.ts';
import { type Action, type ChangePlan, iso, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { SCOPE } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { applyEdge, EDGE_KINDS, EdgeAdapter, type EdgeEntry, type EdgeReview, type EdgeWork, planEdge } from '../../../../src/cloudflare/changes/edge-changes/index.ts';
import { CREDENTIAL, EdgeWorld, REFS } from '../../../../src/cloudflare/changes/edge-changes/testing.ts';
import type { HandleKind, TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { APPROVER, catalogue, HostedWorld, requestId, type Resource } from './support.ts';

export interface Variant {
  readonly name: string;
  readonly action: Action;
  /** In the lab, before the profile gives it a handle. */
  readonly lab: string;
  /** What the profile lists for it. */
  readonly listed: readonly [kind: HandleKind, alias: string, parent: 'main' | 'site'];
  /** Two good changes. The second is another plan for the same target. */
  readonly values: readonly [Value, Value];
}
const rule = (score: string): Value => ({ zoneRef: REFS.zone, rulesetRef: REFS.ruleset, action: 'managed_challenge', enabled: true, position: 3, match: 'all', conditions: [{ field: 'cf.threat_score', operator: 'ge', values: [score] }] });
const record = (content: string): Value => ({ zoneRef: REFS.zone, name: 'new.lab.example', type: 'A', content, proxied: true });
/** The nine variants of `edge.configure`. */
export const VARIANTS: readonly Variant[] = [
  { name: 'dns-create', action: 'create', lab: REFS.newRecord, listed: ['dns-record', 'new', 'site'], values: [record('192.0.2.20'), record('192.0.2.21')] },
  { name: 'dns-edit', action: 'update', lab: REFS.record, listed: ['dns-record', 'app', 'site'], values: [{ content: '192.0.2.11' }, { content: '192.0.2.12' }] },
  { name: 'route-edit', action: 'update', lab: REFS.route, listed: ['route', 'app', 'site'], values: [{ pattern: 'app.lab.example/api/v2/*' }, { pattern: 'app.lab.example/api/v3/*' }] },
  { name: 'tls-setting', action: 'configure', lab: REFS.tls, listed: ['zone', 'site', 'site'], values: [{ value: '1.3' }, { value: '1.1' }] },
  { name: 'waf-create', action: 'create', lab: REFS.newRule, listed: ['ruleset', 'score', 'site'], values: [rule('50'), rule('60')] },
  { name: 'waf-edit', action: 'update', lab: REFS.rule, listed: ['ruleset', 'paths', 'site'], values: [{ action: 'managed_challenge' }, { action: 'js_challenge' }] },
  { name: 'access-policy', action: 'update', lab: REFS.policy, listed: ['access-policy', 'admins', 'main'], values: [{ sessionMinutes: 60 }, { sessionMinutes: 90 }] },
  { name: 'worker-settings', action: 'configure', lab: REFS.settings, listed: ['worker', 'dev-lab', 'main'], values: [{ compatibilityDate: '2026-06-02' }, { compatibilityDate: '2026-06-03' }] },
  { name: 'worker-secret', action: 'configure', lab: REFS.secret, listed: ['worker', 'dev-lab', 'main'], values: [{ secretVersion: 4 }, { secretVersion: 2 }] },
];
const WRITES = [['Workers Scripts Write', 'main'], ['Access: Apps and Policies Write', 'main'], ['DNS Write', 'site'], ['Workers Routes Write', 'site'], ['Zone Settings Write', 'site'], ['Zone WAF Write', 'site']] as const;
const READS = [['Workers Routes Read', 'site'], ['Access: Apps and Policies Read', 'main']] as const;

export interface Made { readonly plan: ChangePlan; readonly review: EdgeReview }
/** One variant in a zone and a Worker of the lab, under the handle that the signed profile gives its target. */
export async function openEdge(v: Variant, { without = null }: { readonly without?: string | null } = {}) {
  const w = new EdgeWorld(), [kind, alias, parent] = v.listed;
  let adapter!: EdgeAdapter;
  const h = await HostedWorld.open({
    environment: 'development', world: w.world, lab: w.lab, secret: CREDENTIAL, ownership: w.ctx.ownership,
    resources: kind === 'zone' ? [] : [[kind as Resource['kind'], alias, parent]],
    ...(without === null ? {} : { without }), grants: [...READS.map(([g, s]) => ['read', g, s] as const), ...WRITES.filter(([g]) => g !== 'Workers Scripts Write').map(([g, s]) => ['development', g, s] as const)],
    executors: (transport) => { adapter = new EdgeAdapter({ ...w.ports, transport, credentials: HANDLES }); return [{ kinds: EDGE_KINDS, adapter }, { kinds: ['d1.database', 'r2.bucket'], adapter: w.world.cloud }]; },
  });
  const ref = h.ref(kind, alias), old = w.entries.get(v.lab)!;
  w.entries.delete(v.lab);
  // Every entry is in the account of the profile, and so is what belongs to it.
  for (const e of [...w.entries.values(), { ...old, ref }]) w.entries.set(e.ref, { ...e, scopeRef: h.account, scopes: e.scopes.map((s) => (s.boundaryRef === SCOPE ? { ...s, boundaryRef: h.account } : s)) });
  for (const [k, r] of [...w.names]) { w.names.delete(k); w.names.set(k.replace(SCOPE, h.account), r === v.lab ? ref : r); }
  const kept = w.secretNow.get(v.lab);
  if (kept) w.secretNow.set(ref, kept);
  // What the Worker is bound to is assigned as well.
  for (const [lab, mine] of [[REFS.db, h.ref('d1', 'scenes')], [REFS.bucket, h.ref('r2', 'assets')]] as const) {
    w.world.cloud.resources.set(mine, { ...w.world.cloud.resources.get(lab)!, ref: mine, scopeRef: h.account });
    for (const [k, r] of w.names) if (r === lab) w.names.set(k, mine);
  }
  const over = (host: HostedWorld, s: TrustedSession): EdgeWork => ({ ...w.ctx, catalogue, ...host.hosted.for(s), adapter });
  const target = { ref, kind: old.kind };
  const plan = async (s: TrustedSession, change: Value = v.values[0], ctx: EdgeWork = over(h, s)): Promise<Made> => {
    const made = await h.hosted.reading(s, target, async () => planEdge(await w.ask(v.action, ref, v.action === 'create' ? change : await w.value(ref, change)), ctx));
    return { plan: made.plan, review: made.review! };
  };
  const confirm = ({ plan: p, review }: Made): void => { w.confirmations.set(p.ref, { planRef: p.ref, reviewRef: review.ref, codes: review.findings.map((f) => f.code), principalRef: APPROVER, principalKind: 'human', at: iso(w.clock.now()) }); };
  let n = 0;
  const apply = (s: TrustedSession, p: ChangePlan, grant: string) => applyEdge(p, grant, { requestId: requestId(++n) }, over(h, s));
  const entry = (change: Partial<EdgeEntry>): void => { w.entries.set(ref, { ...w.entries.get(ref)!, ...change }); };
  return { w, h, ref, target, over, plan, confirm, apply, entry };
}
