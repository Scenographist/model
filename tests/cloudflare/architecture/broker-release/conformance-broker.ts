// One deployment for each project and environment, behind the adapter of #102.
// The host's part, which is ownership and references, is the simulator's state.
import { sha256 } from '../../../../src/core/digest.ts';
import type { TrustedSession } from '../../../../src/cloudflare/architecture/boundary/port.ts';
import { type Catalog, operationId } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type Broker, type BrokerFactory, operationOf, type Who } from '../../../../src/cloudflare/verification/conformance/index.ts';
import { type Resource, scopeOf } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { Deployment, Installation } from '../../../../src/cloudflare/architecture/broker-release/index.ts';
import { ADAPTER, configuration, type Kind, meta, release, wireOver } from './support.ts';

const KIND: Readonly<Record<string, string>> = { 'worker-version': 'version', 'dns-record': 'dns' };
export const deployments = (catalog: Catalog, kind: Kind): BrokerFactory => {
  const built = release({ ...meta(), catalogDigest: catalog.digest, operations: catalog.operations.map(operationId) });
  return ({ sim }): Broker => {
    const log: Record<string, unknown>[] = [], refs = new Map<string, { readonly owner: string; readonly resource: Resource }>(), open = new Map<string, Deployment>();
    let works = true, serial = 0;
    const fresh = (): string => sha256(`conformance ${serial++}`).slice(0, 40);
    const own = (w: Omit<Who, 'subject'>, r: Resource | undefined): r is Resource => r !== undefined && r.tenant === w.tenant && r.accountId === scopeOf(w.tenant, w.environment).accountId && (r.environment === null || r.environment === w.environment);
    const refOf = (w: Omit<Who, 'subject'>, resource: Resource): string => {
      const owner = `${w.tenant} ${w.environment}`, known = [...refs].find(([, x]) => x.owner === owner && x.resource.id === resource.id);
      if (known) return known[0];
      const ref = `ref_${fresh()}`; refs.set(ref, { owner, resource }); return ref;
    };
    const start = (w: Who): Deployment => {
      const { accountId, zoneId } = scopeOf(w.tenant, w.environment), owner = `${w.tenant} ${w.environment}`;
      const inAccount = (kind: string, field: string, v: unknown) => sim.resources({ kind: kind as 'worker' }).find((r) => r.accountId === accountId && r.data[field] === v);
      const byId = (id: unknown) => sim.resources().find((r) => r.id === id);
      const installation = new Installation(w.tenant, sim.clock, ADAPTER, () => 0);
      installation.install(built, configuration(w.tenant, { environment: w.environment }));
      return new Deployment(installation, {
        clock: sim.clock, catalog, source: { kind: 'simulated', wire: wireOver(sim, kind) }, random: () => 0.5, newId: fresh,
        authorize: (s, spec, input) => {
          const found = refs.get(String(input.target));
          if (found?.owner !== owner || !spec.scope.targets.some((t) => (KIND[t] ?? t) === found.resource.kind)) return null;
          return { tenant: w.tenant, subject: s.subject, environment: w.environment, credentialRef: `${w.tenant}-${w.environment}-read`, credentialGeneration: s.credentialGeneration, policyRevision: s.policyRevision, values: { 'account.id': accountId, 'zone.id': zoneId, 'target.id': found.resource.id, 'target.name': String(found.resource.data['name'] ?? '') } };
        },
        credentials: { lease: async (s) => sim.credentials.resolve(s.credentialRef) },
        refs: { mint: (_s, _o, field, v) => {
          if (field !== 'relations') { const r = byId(v) ?? inAccount('worker', 'name', v); return own(w, r) ? refOf(w, r) : null; }
          const bound = (v as Record<string, unknown>[]).filter((b) => !['plain_text', 'secret_text'].includes(String(b['type'])));
          const found = bound.map((b) => byId(b['id'] ?? b['namespace_id']) ?? inAccount('r2', 'name', b['bucket_name']) ?? inAccount('queue', 'queue_name', b['queue_name'])).filter((r) => own(w, r)).map((r) => refOf(w, r!));
          return found.length === bound.length ? found : { refs: found, incomplete: true };
        } },
        supply: { item: (scope, spec, row) => {
          const target = byId(scope.values['target.id'])!, shown = refs.get(String(row['ref']))?.resource, named = shown?.kind === 'worker' || shown?.kind === 'zone' ? shown : target;
          return { ref: refOf(w, target), kind: shown?.kind === 'version' ? 'worker-version' : spec.projection.collection === null ? target.kind : shown!.kind, environment: w.environment, observedAt: new Date(sim.clock.now()).toISOString(), source: 'fixture', relations: [], nameAlias: String(named.data['name']) };
        } },
        audit: { begin: async (i) => { if (!works) throw new Error('disk'); log.push({ ...i }); }, end: async (id, o) => { log.push({ id, ...o }); } },
      });
    };
    const at = (w: Who): Deployment => { const k = `${w.tenant} ${w.environment}`; if (!open.has(k)) open.set(k, start(w)); return open.get(k)!; };
    const whoOf = (s: unknown): Who => { const t = s as TrustedSession; return { tenant: t.project as Who['tenant'], environment: t.environment, subject: t.subject }; };
    return {
      blocked: (operation) => (catalog.operations.find((s) => operationOf(s) === operation)!.provider.kind === 'local' ? 'the planner belongs to issue 89' : null),
      open: (w) => at(w).sessions.issue({ subject: w.subject, project: w.tenant, environment: w.environment, policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: sim.clock.now() + 86_400_000 }),
      handle: (s, { id }) => { const w = whoOf(s), r = sim.resources().find((x) => x.id === id); return own(w, r) ? refOf(w, r) : null; },
      reveal: (h) => refs.get(h)?.resource.id ?? null,
      approve: () => { throw new Error('approvals belong to issue 83'); },
      call: (e, s, signal) => at(whoOf(s)).call(e as any, s as TrustedSession, signal),
      audit: () => [...log],
      breakAudit: () => { works = false; },
    };
  };
};
