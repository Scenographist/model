// Project alpha on the #74 simulator, behind policy. Shared by the tests of #83 and #84.
import { digestJson } from '../../../../src/core/digest.ts';
import type { ActionRequest, DispatchContext, LeaseFor, PolicyOptions } from '../../../../src/cloudflare/identity/policy/index.ts';
import { SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';
import { SecretValue, type Slot, type TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { accountOf, idFor, type Json, Simulator, zoneOf } from '../../../../src/cloudflare/verification/simulator/index.ts';

export type DnsRecord = Readonly<Record<string, Json>>;
const RECORD = '/zones/{zone_id}/dns_records/{id}';
const SIM_SLOT: Readonly<Record<Slot, string>> = { read: 'read', 'sensitive-read': 'read', development: 'develop', production: 'write', destructive: 'destroy' };

/** Project alpha stands on the simulator's aurora production environment. */
export class Wired {
  readonly sim = new Simulator({ seed: 83, operations: [{ operationId: 'test.read/record', method: 'GET', path: RECORD }, { operationId: 'test.write/record', method: 'PATCH', path: RECORD }] });
  readonly p: SyntheticPolicy;
  readonly path: string;
  n = 0;
  between: (() => void) | null = null;
  constructor(policy: Partial<PolicyOptions> = {}) {
    const sim = this.sim;
    const simRef = (ref: string): string => `aurora-production-${SIM_SLOT[ref.replace('cred-ref:alpha-production-', '') as Slot]}`;
    this.path = `/zones/${zoneOf('aurora', 'production')}/dns_records/${idFor('dns', 'aurora', 'production', 2)}`;
    this.p = new SyntheticPolicy('alpha', {
      environment: 'production',
      authority: {
        credentials: {
          status: (ref) => ({ generation: 1, state: sim.credentials.resolve(simRef(ref)) ? 'active' : 'revoked', expiresAt: null }),
          open: async (ref) => new SecretValue(sim.credentials.resolve(simRef(ref))!.secret),
        },
      },
      policy: { ...policy, observe: async (session, target, lease) => { const d = digestJson(await this.read(session, target, lease)); this.between?.(); return d; } },
    });
    const now = this.p.t.clock.now();
    const accountId = accountOf('aurora', 'production');
    const zoneId = zoneOf('aurora', 'production');
    const put = (alias: string, id: string, zone: string | null): void => { this.p.t.directory.set(`res-ref:alpha-production-${alias}`, { id, accountId, zoneId: zone, observedAt: now }); };
    this.p.t.directory.set('acct-ref:alpha-production-main', { id: accountId, accountId, zoneId: null, observedAt: now });
    this.p.t.directory.set('zone-ref:alpha-production-site', { id: zoneId, accountId, zoneId, observedAt: now });
    put('www', idFor('dns', 'aurora', 'production', 2), zoneId);
    put('api', idFor('worker', 'aurora', 'production'), null);
  }
  async #send(session: TrustedSession, ref: string, lease: LeaseFor, method: 'GET' | 'PATCH', group: string, operationId: string, body?: DnsRecord): Promise<DnsRecord> {
    const scope = this.p.t.authority.scope(session, ref);
    const credential = await lease(group, ref);
    return credential.use(async (secret) => {
      const reply = await this.sim.settle(this.sim.transport.send(
        { operationId, method, path: `/zones/${scope.zoneId}/dns_records/${scope.id}`, ...(body ? { body } : {}) },
        { credential: { ref: `aurora-production-${method === 'GET' ? 'read' : 'write'}`, secret }, requestId: `r${this.n++}`, timeoutMs: 5_000 }));
      const parsed = JSON.parse(reply.body) as { success: boolean; result: DnsRecord };
      if (!parsed.success) throw new Error('the provider refused');
      return Object.fromEntries(['type', 'name', 'content', 'proxied', 'ttl'].map((k) => [k, parsed.result[k] ?? null]));
    });
  }
  read(session: TrustedSession, ref: string, lease: LeaseFor): Promise<DnsRecord> { return this.#send(session, ref, lease, 'GET', 'DNS Read', 'test.read/record'); }
  readonly change = ({ target, lease }: DispatchContext, session: TrustedSession): Promise<DnsRecord> => this.#send(session, target.ref, lease, 'PATCH', 'DNS Write', 'test.write/record', { ttl: 300 });

  /** A session with an approved change, and the state the plan was made from. */
  async ready(): Promise<{ s: TrustedSession; action: ActionRequest; run: () => Promise<DnsRecord> }> {
    await this.p.t.healthy();
    const s = this.p.session();
    const before = digestJson(await this.p.engine.dispatch(s, { operation: 'test.read/record', target: this.p.target(s, 'www') }, (c) => this.read(s, c.target.ref, c.lease)));
    const action = this.p.planned(s, 'test.write/record', 'www', { beforeDigest: before });
    this.p.approve(s, action);
    return { s, action, run: () => this.p.engine.dispatch(s, action, (c) => this.change(c, s)) };
  }
}
