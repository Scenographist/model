// The Cloudflare calls of a release and of a rollback: one Worker and the Pages
// site in front of it. The transport is injected, and writes leave only for a
// simulator. Paths come from handles, never from a request.
import type { JsonObject } from '../../../core/json-schema.ts';
import { readBindings, type WorkerEntry } from '../dev-release/index.ts';
import {
  asArray, asObject, asText, iso, KINDS, normalize, operationOf, refFor, Refused, segment, stateDigest, Wire, type DispatchRequest, type DispatchResult, type Environment, type Kind, type Observer, type Provider, type Snapshot, type Value, type WirePorts,
} from '../planner/index.ts';
import type { VersionFacts, WebFacts } from './rules.ts';

/** One service that people use: its API Worker and its frontend. Only the broker sees the identifiers. */
export interface ServiceEntry {
  readonly workerTarget: string;
  readonly webTarget: string;
  readonly environment: Environment;
  readonly scopeRef: string;
  readonly isolated: boolean;
  readonly accountId: string;
  readonly scriptName: string;
  readonly projectName: string;
  /** The service binding through which the frontend reaches the API. */
  readonly apiBinding: string;
  readonly credentialRef: string;
  readonly resources: WorkerEntry['resources'];
}
export interface ServiceDirectory { find(target: string): Promise<ServiceEntry | null> }
export interface RecoveryAdapterPorts extends WirePorts {
  readonly directory: ServiceDirectory;
  /** `simulator` is the only place where a write may go. Anything else only reads. */
  readonly execution: 'simulator' | 'read-only';
}

/** #86 owns `worker.inspect`; its fragment does not have all of these yet. */
export const READS = { versions: 'worker.inspect/versions', version: 'worker.inspect/version', deployments: 'worker.inspect/deployments', project: 'pages.inspect/project', releases: 'pages.inspect/deployments' } as const;
const COMMIT = /^[0-9a-f]{40}$/;
const WORKER_NOTE = /^artifact=([0-9a-f]{64})$/;
/** What a frontend deployment must carry as its commit message, so that it can be recognized later. */
export const webNote = (artifactDigest: string, buildId: string): string => `artifact=${artifactDigest} build=${buildId}`;
const WEB_NOTE = /^artifact=([0-9a-f]{64}) build=([a-z0-9]{8,64})$/;
/** The same content of the same project has the same handle, whichever deployment carries it. */
export const webRef = (project: string, commit: string, artifactDigest: string): string => refFor('web', { project, commit, artifactDigest });
const PAGES_PER_PAGE = 25;
const MAX_PAGES = 4;

interface StoredRelease { readonly id: string; readonly ref: string; readonly commit: string | null; readonly value: Value; readonly unknownFields: readonly string[] }
export interface Traffic { readonly value: Value; readonly versions: readonly { readonly percentage: number; readonly facts: VersionFacts }[] }
/** The artifact of a split is that of the larger part. */
export const mainFirst = <T extends { readonly percentage: number; readonly versionRef: string }>(list: readonly T[]): T[] => [...list].sort((a, b) => b.percentage - a.percentage || (a.versionRef < b.versionRef ? -1 : 1));

const markOf = (d: JsonObject | undefined): unknown => asObject(d?.['annotations'] ?? {})['workers/message'];
const shape = (split: readonly { readonly versionRef: string; readonly percentage: number }[]): string => split.map((v) => `${v.versionRef} ${v.percentage}`).sort().join();

export class RecoveryAdapter implements Provider, Observer {
  readonly #p: RecoveryAdapterPorts;
  readonly #wire: Wire;
  constructor(ports: RecoveryAdapterPorts) { this.#p = ports; this.#wire = new Wire(ports); }

  async #entry(target: string): Promise<ServiceEntry> {
    const e = await this.#p.directory.find(target);
    if (!e || (e.workerTarget !== target && e.webTarget !== target)) throw new Refused('unknown handle');
    return e;
  }
  #worker(e: ServiceEntry): string { return `/accounts/${segment(e.accountId)}/workers/scripts/${segment(e.scriptName)}`; }
  #project(e: ServiceEntry): string { return `/accounts/${segment(e.accountId)}/pages/projects/${segment(e.projectName)}`; }
  #versionRef(e: ServiceEntry, id: string): string { return refFor('version', { account: e.accountId, script: e.scriptName, id }); }

  // --- the Worker ---
  /** The newest 100. Traffic can only go to one of these. */
  async #reachable(e: ServiceEntry): Promise<{ id: string; secret: boolean }[]> {
    const page = asObject(await this.#wire.call(e.credentialRef, READS.versions, 'GET', `${this.#worker(e)}/versions`, { query: { page: 1, per_page: 100 } }));
    return asArray(page['items']).map(asObject).map((v) => ({ id: segment(asText(v['id'])), secret: (v['annotations'] as JsonObject | undefined)?.['workers/triggered_by'] === 'secret' }));
  }
  async #detail(e: ServiceEntry, id: string): Promise<JsonObject> {
    const d = asObject(await this.#wire.call(e.credentialRef, READS.version, 'GET', `${this.#worker(e)}/versions/${id}`));
    if (d['id'] !== id) throw new Error('unexpected answer');
    return d;
  }
  async #facts(e: ServiceEntry, id: string, reachable: readonly { id: string; secret: boolean }[], detail?: JsonObject): Promise<VersionFacts> {
    const d = detail ?? await this.#detail(e, id);
    const [resources, notes] = [asObject(d['resources']), asObject(d['annotations'] ?? {})];
    const runtime = asObject(resources['script_runtime']);
    const { bindings, unknown } = readBindings(resources['bindings'], e.resources);
    const artifact = asText(asObject(resources['script'])['etag']);
    const [tag, note] = [notes['workers/tag'], notes['workers/message']];
    const commit = typeof tag === 'string' && COMMIT.test(tag) ? tag : null;
    if (commit === null) unknown.push('/sourceCommit');
    if (typeof note !== 'string' || WORKER_NOTE.exec(note)?.[1] !== artifact) unknown.push('/artifactDigest');
    const at = reachable.findIndex((v) => v.id === id);
    return {
      versionRef: this.#versionRef(e, id), unknownFields: [...new Set(unknown)], secretSince: reachable.slice(0, Math.max(0, at)).some((v) => v.secret),
      value: normalize('worker.version', {
        worker: e.scriptName, artifactDigest: artifact, sourceCommit: commit ?? '0'.repeat(40), recipe: 'direct-upload', triggerRef: null, compatibilityDate: asText(runtime['compatibility_date']),
        compatibilityFlags: asArray(runtime['compatibility_flags'] ?? []).map(asText), migrationTag: runtime['migration_tag'] ?? null, bindings: bindings.map((b) => ({ ...b })),
      }),
    };
  }
  async #deployments(e: ServiceEntry): Promise<JsonObject[]> {
    return asArray(asObject(await this.#wire.call(e.credentialRef, READS.deployments, 'GET', `${this.#worker(e)}/deployments`))['deployments']).map(asObject);
  }
  async #split(e: ServiceEntry): Promise<{ id: string; versionRef: string; percentage: number }[]> { return this.#splitOf(e, (await this.#deployments(e))[0]); }
  #splitOf(e: ServiceEntry, d: unknown): { id: string; versionRef: string; percentage: number }[] {
    const versions = asArray(asObject(d)['versions']).map(asObject).map((v) => { const id = segment(asText(v['version_id'])); return { id, versionRef: this.#versionRef(e, id), percentage: Number(v['percentage']) }; });
    if (!versions.length) throw new Error('unexpected answer');
    return mainFirst(versions);
  }
  /** Everything that has traffic now. */
  async traffic(workerTarget: string): Promise<Traffic> {
    const e = await this.#entry(workerTarget);
    const [split, reachable] = [await this.#split(e), await this.#reachable(e)];
    const versions = [];
    for (const v of split) versions.push({ percentage: v.percentage, facts: await this.#facts(e, v.id, reachable) });
    return { versions, value: this.#trafficValue(e, split, String(versions[0]?.facts.value['artifactDigest'])) };
  }
  /** A deployment of the Worker carries the key of the write that made it. A Pages rollback leaves no mark. */
  async landed(targetRef: string, kind: Kind, idempotencyDigest: string): Promise<boolean> {
    if (kind !== 'worker.deployment') return false;
    const e = await this.#entry(targetRef);
    return targetRef === e.workerTarget && markOf((await this.#deployments(e))[0]) === idempotencyDigest;
  }
  /** Whether other traffic was served after `since`, although the present one is back. The provider lists its latest deployments. */
  async interrupted(workerTarget: string, since: number): Promise<boolean> {
    const e = await this.#entry(workerTarget);
    const list = await this.#deployments(e);
    const now = shape(this.#splitOf(e, list[0]));
    return list.some((d) => {
      const at = Date.parse(asText(d['created_on']));
      if (Number.isNaN(at)) throw new Error('unexpected answer');
      return at > since && shape(this.#splitOf(e, d)) !== now;
    });
  }
  /** The state that the write with this key replaced. Null when the list does not say. */
  async replaced(workerTarget: string, idempotencyDigest: string): Promise<string | null> {
    const e = await this.#entry(workerTarget);
    const list = await this.#deployments(e);
    const mine = list.findIndex((d) => markOf(d) === idempotencyDigest);
    if (mine < 0 || !list[mine + 1]) return null;
    const split = this.#splitOf(e, list[mine + 1]);
    const top = await this.#detail(e, String(split[0]?.id));
    return stateDigest('worker.deployment', this.#trafficValue(e, split, asText(asObject(asObject(top['resources'])['script'])['etag'])));
  }
  #trafficValue(e: ServiceEntry, split: readonly { versionRef: string; percentage: number }[], artifactDigest: string): Value {
    return { worker: e.scriptName, versions: split.map(({ versionRef, percentage }) => ({ versionRef, percentage })), artifactDigest };
  }
  /** One version by its handle, or by what it was built from. Null when no traffic could go to it. */
  async version(workerTarget: string, wanted: { readonly versionRef: string } | { readonly commit: string; readonly artifactDigest: string }): Promise<VersionFacts | null> {
    const e = await this.#entry(workerTarget);
    const reachable = await this.#reachable(e);
    if ('versionRef' in wanted) {
      const id = reachable.find((v) => this.#versionRef(e, v.id) === wanted.versionRef)?.id;
      return id === undefined ? null : this.#facts(e, id, reachable);
    }
    // The newest few: a release goes out soon after its upload.
    for (const v of reachable.slice(0, 5)) {
      const detail = await this.#detail(e, v.id);
      // A version without a runtime was not made by a release, so it does not end the search.
      if (asObject(detail['resources'])['script_runtime'] === undefined) continue;
      const facts = await this.#facts(e, v.id, reachable, detail);
      if (facts.value['sourceCommit'] === wanted.commit && facts.value['artifactDigest'] === wanted.artifactDigest) return facts;
    }
    return null;
  }

  // --- the frontend ---
  #release(e: ServiceEntry, raw: JsonObject, apiWorker: string | null): StoredRelease {
    const meta = asObject(asObject(raw['deployment_trigger'])['metadata']);
    const note = WEB_NOTE.exec(typeof meta['commit_message'] === 'string' ? meta['commit_message'] : '');
    const commit = typeof meta['commit_hash'] === 'string' && COMMIT.test(meta['commit_hash']) ? meta['commit_hash'] : null;
    const id = segment(asText(raw['id']));
    const known = note !== null && commit !== null;
    const artifactDigest = known ? String(note[1]) : '0'.repeat(64);
    const ref = known ? webRef(e.projectName, commit, artifactDigest) : refFor('web', { project: e.projectName, id });
    return {
      id, ref, commit: known ? commit : null, unknownFields: [...(known ? [] : ['/artifactDigest']), ...(apiWorker === null ? ['/apiWorker'] : [])],
      value: { project: e.projectName, releaseRef: ref, artifactDigest, buildId: known ? String(note[2]) : 'unknown0', apiWorker: apiWorker ?? 'unknown' },
    };
  }
  async #site(e: ServiceEntry): Promise<{ apiWorker: string | null; live: JsonObject }> {
    const p = asObject(await this.#wire.call(e.credentialRef, READS.project, 'GET', this.#project(e)));
    const services = ((p['deployment_configs'] as JsonObject | undefined)?.['production'] as JsonObject | undefined)?.['services'] as JsonObject | undefined;
    const service = (services?.[e.apiBinding] as JsonObject | undefined)?.['service'];
    return { apiWorker: typeof service === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(service) ? service : null, live: asObject(p['canonical_deployment']) };
  }
  /** The frontend that people get now. */
  async site(webTarget: string): Promise<Omit<WebFacts, 'missing'>> {
    const e = await this.#entry(webTarget);
    const { apiWorker, live } = await this.#site(e);
    const { ref, commit, value, unknownFields } = this.#release(e, live, apiWorker);
    return { releaseRef: ref, commit, value, unknownFields };
  }
  /** An earlier production deployment that was a success and still exists. */
  async #stored(e: ServiceEntry, releaseRef: string): Promise<StoredRelease | null> {
    const { apiWorker } = await this.#site(e);
    for (let page = 1; page <= MAX_PAGES; page++) {
      const got = asArray(await this.#wire.call(e.credentialRef, READS.releases, 'GET', `${this.#project(e)}/deployments`, { query: { env: 'production', page, per_page: PAGES_PER_PAGE } })).map(asObject);
      for (const raw of got) {
        const stage = asObject(raw['latest_stage']);
        if (raw['environment'] !== 'production' || stage['name'] !== 'deploy' || stage['status'] !== 'success') continue;
        const r = this.#release(e, raw, apiWorker);
        if (r.ref === releaseRef) return r;
      }
      if (got.length < PAGES_PER_PAGE) return null;
    }
    return null;
  }
  async release(webTarget: string, releaseRef: string): Promise<Omit<WebFacts, 'missing'> | null> {
    const r = await this.#stored(await this.#entry(webTarget), releaseRef);
    return r && { releaseRef: r.ref, commit: r.commit, value: r.value, unknownFields: r.unknownFields };
  }

  async read(target: string, kind: Kind): Promise<Snapshot> {
    const e = await this.#entry(target);
    let found: { value: Value; unknownFields: readonly string[] };
    if (kind === 'worker.deployment' && target === e.workerTarget) {
      const split = await this.#split(e);
      const facts = await this.#facts(e, split[0]?.id ?? '', []);
      found = { value: this.#trafficValue(e, split, String(facts.value['artifactDigest'])), unknownFields: facts.unknownFields.filter((f) => f === '/artifactDigest') };
    } else if (kind === 'pages.deployment' && target === e.webTarget) found = await this.site(target);
    else throw new Refused('this handle is another kind of resource');
    const body = {
      targetRef: target, kind, environment: e.environment, scopeRef: e.scopeRef, alias: kind === 'worker.deployment' ? e.scriptName : e.projectName, state: 'present', aliasTaken: false, complete: true, value: found.value, digest: stateDigest(kind, found.value),
      observedAt: iso(this.#p.clock.now()), isolated: e.isolated, unknownFields: found.unknownFields, dependents: [],
    } as const;
    return { ref: refFor('snap', body), ...body };
  }

  // --- the one write ---
  async dispatch(q: DispatchRequest): Promise<DispatchResult> {
    return this.#wire.write(q, async () => {
      if (this.#p.execution !== 'simulator') throw new Refused('writes only go to a simulator');
      const e = await this.#entry(q.targetRef);
      const { value } = q;
      if (value === null || e.environment !== q.environment) throw new Refused('refused');
      const [promote, back, webBack] = [operationOf('worker.deployment', 'deploy', e.environment), KINDS['worker.deployment'].operations.rollback, KINDS['pages.deployment'].operations.rollback];
      if (q.targetRef === e.workerTarget && value['worker'] === e.scriptName && (q.operationId === promote?.id || q.operationId === back?.id)) {
        const wanted = value['versions'] as readonly { versionRef: string; percentage: number }[];
        if (q.operationId === back?.id && wanted.length !== 1) throw new Refused('a rollback has one version');
        const reachable = await this.#reachable(e);
        const versions: JsonObject[] = [];
        for (const v of mainFirst(wanted)) {
          const id = reachable.find((x) => this.#versionRef(e, x.id) === v.versionRef)?.id;
          if (id === undefined) throw new Refused('the version is gone');
          if (!versions.length && (await this.#facts(e, id, reachable)).value['artifactDigest'] !== value['artifactDigest']) throw new Refused('another artifact');
          versions.push({ version_id: id, percentage: v.percentage });
        }
        // Never `?force=true`: it would bring back an older secret without a word.
        return { credentialRef: e.credentialRef, method: 'POST', path: `${this.#worker(e)}/deployments`, body: { strategy: 'percentage', versions, annotations: { 'workers/message': q.idempotencyDigest } } };
      }
      if (q.targetRef === e.webTarget && q.operationId === webBack?.id && value['project'] === e.projectName) {
        const r = await this.#stored(e, String(value['releaseRef']));
        if (!r || r.unknownFields.length || stateDigest('pages.deployment', r.value) !== q.afterDigest) throw new Refused('the frontend is gone or another one');
        return { credentialRef: e.credentialRef, method: 'POST', path: `${this.#project(e)}/deployments/${r.id}/rollback`, body: {} };
      }
      throw new Refused('not an operation of this adapter');
    });
  }
}
