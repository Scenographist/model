import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { FIXTURE_EPOCH, ManualClock } from '../../../../src/core/clock.ts';
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { compileCatalog, operationId, reviewedAs, type ScopeValue } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { activate, type Activation, type Configuration, describeRelease, Deployment, type DeploymentPorts, fixedWire, type HttpPort, Installation, type ReleaseMeta, sdkWire, type VerifiedRelease, verifyGraph, verifyRelease } from '../../../../src/cloudflare/architecture/broker-release/index.ts';
import type { Wire } from '../../../../src/cloudflare/architecture/transport/index.ts';
import { type Environment, Simulator, SimulatorClock, type Tenant } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { type Audit, fragment, QUERY, scope as scopeOf, UPLOAD } from '../transport/support.ts';
import { fakeSdk } from './fake-sdk.ts';

export const PR = 'https://github.com/Scenographist/model/pull/1';
export const catalog = compileCatalog([fragment], { reviewed: compileCatalog([fragment], { ungated: true }).operations.map((o) => reviewedAs(o, PR)) });
export const PIN = { name: 'cloudflare', version: '5.2.0', integrity: 'sha512-dVzqDpPFYR9ApEC9e+JJshFJZXcw4HzM8W+3DHzO5oy9+8rLC53G7x6fEf9A7/gSuSCxuvndzui5qJKftfIM9A==', license: 'Apache-2.0', source: 'https://registry.npmjs.org/cloudflare/-/cloudflare-5.2.0.tgz' };
export const FILES = { 'src/cloudflare/index.ts': "import '../core/refusal.ts';", 'src/core/refusal.ts': 'export {};' };
export const meta = (more: Partial<ReleaseMeta> = {}): ReleaseMeta => ({ version: '1.0.0', contract: '1.0', profileSchemas: [1], state: { reads: [1], writes: 1 }, node: '>=22.18.0 <23', pins: [PIN], commit: 'c'.repeat(40), catalogDigest: catalog.digest, operations: catalog.operations.map(operationId), entry: 'src/cloudflare/index.ts', host: 'none', ...more });
export const importsOf = (text: string): string[] => ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName);
export const release = (more: Partial<ReleaseMeta> = {}, files: Readonly<Record<string, string>> = FILES): VerifiedRelease => { const r = describeRelease(files, meta(more)); const v = verifyRelease(r.manifest, files, r.digest); verifyGraph(v, files, importsOf); return v; };
export const configuration = (project = 'aurora', more: Partial<Configuration> = {}): Configuration => ({ project, environment: 'production', revision: 1, profileSchema: 1, needsContract: '1.0', cacheMs: 0, concurrency: 4, ...more });
const read = (f: string) => JSON.parse(readFileSync(`contracts/cloudflare/architecture/broker-release/${f}`, 'utf8'));
/** Everything that `activate` asks for, made up. Only ever used with a sender that is a stub. */
export function gate(built: VerifiedRelease = release({ host: 'separate-package' }), config = configuration()) {
  const checklist = read('activation-checklist.v1.json');
  const confirmations = checklist.items.map((i: any) => ({ id: i.id, confirmedBy: 'reviewer', record: 'https://github.com/Scenographist/model/issues/106#issuecomment-1', releaseDigest: built.digest }));
  const host = { host: 'separate-package', decidedBy: 'owner', decidedOn: '2026-12-24', record: 'https://github.com/Scenographist/model/issues/72' } as const;
  return { host, release: built, catalog, configuration: config as any, policy: { releaseDigest: built.digest, configurationDigest: digestJson(config), author: 'author', reviewers: ['reviewer'] }, checklist, confirmations };
}
export const activation = (built?: VerifiedRelease): Activation => activate(gate(built));
export const ADAPTER = { kind: 'adapter', adapter: 'library', needsContract: '1.0' } as const;

/** The simulator behind the HTTP port of a host. */
export const httpOver = (sim: Simulator, operationId_: string, requestId: string, timeoutMs: number | undefined): HttpPort => ({
  async send(r) {
    const url = new URL(r.url), query = Object.fromEntries(url.searchParams), secret = (r.headers['authorization'] ?? '').replace('Bearer ', '');
    return sim.transport.send({ operationId: operationId_, method: r.method as 'GET', path: decodeURIComponent(url.pathname).replace('/client/v4', ''), ...(Object.keys(query).length ? { query } : {}), ...(r.body === null ? {} : { body: JSON.parse(r.body) }) }, { credential: { ref: 'unused', secret }, requestId, ...(r.signal ? { signal: r.signal } : {}), ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  },
});
export type Kind = 'direct' | 'fixed' | 'sdk';
export function wireOver(sim: Simulator, kind: Kind): Wire {
  if (kind === 'direct') return sim.transport as Wire;
  return { send: (r, c) => { const http = httpOver(sim, r.operationId, c.requestId, c.timeoutMs); return (kind === 'fixed' ? fixedWire(http) : sdkWire(fakeSdk({ CLOUDFLARE_API_KEY: 'ambient-key', CLOUDFLARE_EMAIL: 'ambient', CLOUDFLARE_BASE_URL: 'https://elsewhere.example' }) as any, http)).send(r, c); } };
}

let made = 0;
export const newSim = (options: object = {}): Simulator => new Simulator({ seed: 106, clock: new SimulatorClock(), ...options });
/** One project's deployment with its own references, audit trail, cache and sessions. */
export function deploy(sim: Simulator, tenant: Tenant, { kind = 'direct' as Kind, environment = 'production' as Environment, slot = 'read', config = {} as Partial<Configuration>, ports = {} as Partial<DeploymentPorts>, installed = undefined as VerifiedRelease | undefined, values = {} as Partial<Record<ScopeValue, string>> } = {}) {
  const audits: Audit[] = [], refs = new Map<string, unknown>(), claimed = new Set<string>(), number = ++made;
  let n = 0, open = 0;
  const id = (what: string): string => sha256(`${what} ${number} ${n++}`).slice(0, 40);
  const installation = new Installation(tenant, sim.clock, ADAPTER, () => open);
  installation.install(installed ?? release(), configuration(tenant, { environment, ...config }));
  const all: DeploymentPorts = {
    clock: sim.clock, catalog, source: { kind: 'simulated', wire: wireOver(sim, kind) }, templates: { requests: QUERY, upload: UPLOAD },
    authorize: (s, _spec, input) => (input.target === `ref_target-of-${tenant}-0000` ? { ...scopeOf(tenant, environment, slot, values), subject: s.subject } : null),
    credentials: { lease: async (s) => sim.credentials.resolve(s.credentialRef) },
    refs: { mint: (_s, _o, _f, v) => { const ref = `ref_${id('ref')}`; refs.set(ref, v); return ref; } }, supply: { item: () => ({}), beside: () => ({ unit: 'requests' }) },
    audit: { begin: async (intent) => { audits.push({ intent, outcome: null }); }, end: async (a, outcome) => { audits.find((x) => x.intent.auditId === a)!.outcome = outcome; } },
    writes: { claim: async (_s, o, r) => !claimed.has(`${o} ${r}`) && Boolean(claimed.add(`${o} ${r}`)) }, random: () => 0.5, newId: () => id('new'), ...ports,
  };
  const start = () => new Deployment(installation, all);
  const deployment = start();
  const session = (d = deployment) => d.sessions.issue({ subject: 'agent', project: tenant, environment, policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: FIXTURE_EPOCH + 86_400_000 });
  const input = (k = 1, more: object = {}) => ({ v: 1, requestId: `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`, target: `ref_target-of-${tenant}-0000`, ...more });
  const mine = session();
  const call = (tool: string, given: object = input(), who = mine, d = deployment, signal = new AbortController().signal) => sim.settle(d.call({ tool, input: given as any }, who, signal));
  return { deployment, installation, audits, refs, claimed, session, input, call, start, mine, setOpen: (k: number) => { open = k; } };
}
export { ManualClock };
