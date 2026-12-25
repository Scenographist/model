// Turns the planner's one write and its reads into fixed Cloudflare calls for one
// development Worker. The transport is injected, and this repository only has
// simulated ones. Paths come from handles, never from a request.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import {
  iso, KINDS, parseTime, refFor, stateDigest, within, type Binding, type DispatchRequest, type DispatchResult, type Environment, type Kind, type Observer, type Provider, type Snapshot, type Value,
} from '../planner/index.ts';

/** The same seam as the adapters of #72 and the simulator of #74. */
export interface ApiRequest { readonly operationId: string; readonly method: 'GET' | 'POST'; readonly path: string; readonly query?: Readonly<Record<string, string | number>>; readonly body?: JsonObject }
export interface SendContext { readonly credential: { readonly ref: string; readonly secret: string }; readonly requestId: string; readonly timeoutMs?: number }
export interface ApiAnswer { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: string }
export interface Transport { send(request: ApiRequest, context: SendContext): Promise<ApiAnswer> }

/** What a handle stands for. Only the broker sees the provider's identifiers. */
export interface WorkerEntry {
  readonly versionTarget: string;
  readonly deploymentTarget: string;
  readonly trigger: { readonly ref: string; readonly uuid: string } | null;
  readonly alias: string;
  readonly scopeRef: string;
  readonly environment: Environment;
  /** Attested by the inventory: shares nothing with preview or production. */
  readonly isolated: boolean;
  readonly accountId: string;
  readonly scriptName: string;
  /** The Builds API wants this tag, not the name. */
  readonly scriptTag: string;
  readonly credentialRef: string;
  /** Resources that bindings may point at. `id` is what the provider calls them. */
  readonly resources: readonly { readonly ref: string; readonly type: Binding['type']; readonly id: string }[];
}
export interface Directory { find(ref: string): Promise<WorkerEntry | null> }

export interface Payload {
  readonly main: string;
  readonly modules: readonly { readonly name: string; readonly text: string }[];
  /** Plain settings that the bindings refer to by the handle of their digest. */
  readonly settings: Readonly<Record<string, JsonObject | string>>;
}
export interface Payloads { get(artifactDigest: string): Promise<Payload | null> }
/** What the build that made an artifact recorded about it. Whoever keeps the artifacts attests this, not the caller. */
export interface BuildRecord {
  readonly artifactDigest: string;
  readonly sourceCommit: string;
  readonly buildCommand: string;
  readonly lockfileDigest: string;
  /** Digest of the static files that the same build made for the Worker. Null when it made none. */
  readonly assetsDigest: string | null;
}
export interface BuildRecords { get(artifactDigest: string): Promise<BuildRecord | null> }
/** Order and nothing else about the module list is ignored. */
export const artifactDigest = (p: Pick<Payload, 'main' | 'modules'>): string =>
  digestJson({ main: p.main, modules: [...p.modules].map((m) => ({ name: m.name, text: m.text })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) });
export const settingRef = (value: JsonObject | string): string => refFor('setting', value);

export interface TriggerDefinition {
  /** Empty unless the trigger has exactly one plain branch. */
  readonly branch: string;
  readonly buildCommand: string; readonly deployCommand: string; readonly rootDirectory: string;
  /** Digest of everything else Cloudflare says about the trigger, so a change of it shows. */
  readonly rest: string;
  /** Other triggers of the same Worker. They could deploy on their own. */
  readonly others: number;
}
/** What the trigger's own fields and its timestamps leave over. */
export const triggerRest = (raw: JsonObject): string =>
  digestJson(Object.fromEntries(Object.entries(raw).filter(([k]) => !['branch_includes', 'build_command', 'deploy_command', 'root_directory', 'created_on', 'modified_on'].includes(k))));
/** These serve people, or more than one team, whatever an inventory says. */
export const PROTECTED_WORKERS: readonly string[] = ['scenographist', 'scenographist-preview', 'scenographist-production'];
export const triggerDigest = (t: TriggerDefinition): string => digestJson(t);
/** The only commands a development trigger may run. The usual default, `npx wrangler deploy`, would serve traffic. */
export const PINNED_BUILD_COMMAND = 'npm ci --ignore-scripts && npm run build';
export const STAGE_ONLY_COMMAND = 'npx wrangler versions upload';
export function triggerProblems(t: TriggerDefinition): string[] {
  return [
    ...(t.buildCommand === PINNED_BUILD_COMMAND ? [] : ['BUILD_COMMAND_NOT_PINNED']), ...(t.deployCommand === STAGE_ONLY_COMMAND ? [] : ['TRIGGER_SIDE_EFFECT']),
    ...(['/', ''].includes(t.rootDirectory) ? [] : ['BUILD_DIRECTORY']), ...(t.branch ? [] : ['TRIGGER_BRANCH']), ...(t.others ? ['TRIGGER_OTHERS'] : []),
  ];
}

/** How many of the newest versions are searched for one of ours. */
const LOOK_BACK = 20;
const MAX_BUILD_PAGES = 20;
export interface VersionFacts { readonly versionRef: string; readonly value: Value | null; readonly unknownFields: readonly string[]; /** The build that made it. */ readonly buildUuid: string | null }
export interface BuildFacts { readonly state: 'waiting' | 'succeeded' | 'failed'; readonly code: string; readonly buildUuid: string | null }

export interface AdapterPorts {
  readonly clock: Clock;
  readonly transport: Transport;
  readonly credentials: { resolve(ref: string): { readonly ref: string; readonly secret: string } | null };
  readonly directory: Directory;
  readonly payloads: Payloads;
  readonly requestId: string;
  readonly timeoutMs?: number;
}

/** Refused by the provider, or never sent. Everything else that goes wrong is an unknown outcome. */
class Refused extends Error {}
/** A definite "no". Any other status leaves open what happened. */
const REFUSALS: ReadonlySet<number> = new Set([400, 401, 403, 404, 405, 409, 413, 415, 422, 429]);

const text = (v: unknown): string => { if (typeof v !== 'string' || !v || v.length > 500) throw new Error('unexpected answer'); return v; };
const object = (v: unknown): JsonObject => { if (!isPlainObject(v)) throw new Error('unexpected answer'); return v; };
const array = (v: unknown): unknown[] => { if (!Array.isArray(v) || v.length > 1000) throw new Error('unexpected answer'); return v; };
/** An identifier goes into a path, so it may hold nothing that changes the path. */
const segment = (v: string): string => { if (!/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new Refused('bad identifier'); return v; };

const PROVIDER_TYPE: Readonly<Record<Binding['type'], readonly [type: string, idField: string | null]>> = {
  d1: ['d1', 'id'], r2: ['r2_bucket', 'bucket_name'], kv: ['kv_namespace', 'namespace_id'], queue: ['queue', 'queue_name'], 'durable-object': ['durable_object_namespace', 'namespace_id'], service: ['service', 'service'],
  secret: ['secret_text', null], ratelimit: ['ratelimit', null], 'var-digest': ['plain_text', null], ai: ['ai', null], assets: ['assets', null], 'version-metadata': ['version_metadata', null],
};
/** Everything else a binding says would be lost by comparing names and identifiers only, such as another jurisdiction or entrypoint. */
const EXPECTED: Readonly<Partial<Record<Binding['type'], readonly string[]>>> = { 'durable-object': ['class_name'], ratelimit: ['namespace_id', 'simple'], 'var-digest': ['text'] };
const BINDING_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** A setting is only ever the part of a binding that its type has. */
const goodSetting = (type: Binding['type'], v: JsonObject | string): boolean => {
  if (type === 'var-digest') return typeof v === 'string';
  if (type !== 'ratelimit' || typeof v === 'string' || Object.keys(v).sort().join() !== 'namespace_id,simple' || typeof v['namespace_id'] !== 'string') return false;
  const s = v['simple'];
  return isPlainObject(s) && Object.keys(s).sort().join() === 'limit,period' && Object.values(s).every((n) => Number.isSafeInteger(n));
};
/** Bindings as the planner writes them, and a pointer for each that is not fully understood. */
export function readBindings(raw: unknown, resources: WorkerEntry['resources']): { bindings: Binding[]; unknown: string[] } {
  const unknown: string[] = [];
  const bindings = array(raw).map((b): Binding => {
    const o = object(b);
    // A name outside the pattern could be any text, so it is not repeated.
    const name = typeof o['name'] === 'string' && BINDING_NAME.test(o['name']) ? o['name'] : 'UNREADABLE';
    const type = (Object.keys(PROVIDER_TYPE) as Binding['type'][]).find((t) => PROVIDER_TYPE[t][0] === o['type']);
    if (!type) { unknown.push(`/bindings/${name}`); return { name, type: 'ai', ref: null }; }
    const idField = PROVIDER_TYPE[type][1];
    const expected = ['name', 'type', ...(idField ? [idField] : []), ...(EXPECTED[type] ?? [])];
    if (name === 'UNREADABLE' || Object.keys(o).some((k) => !expected.includes(k))) unknown.push(`/bindings/${name}`);
    let ref: string | null = null;
    if (idField || type === 'secret') {
      ref = resources.find((r) => r.type === type && r.id === (idField ? o[idField] : name))?.ref ?? null;
      // Bound to something that the inventory does not know, perhaps in another environment.
      if (ref === null) unknown.push(`/bindings/${name}/ref`);
    } else if (type === 'var-digest') ref = settingRef(typeof o['text'] === 'string' ? o['text'] : '');
    else if (type === 'ratelimit') ref = settingRef({ namespace_id: o['namespace_id'] ?? null, simple: o['simple'] ?? null });
    return { name, type, ref };
  });
  return { bindings, unknown };
}
const ANNOTATION = /^artifact=([0-9a-f]{64})$/;

/** The reads this adapter makes. #86 owns `worker.inspect`; its fragment does not have all of these yet. */
export const READS = {
  versions: 'worker.inspect/versions', version: 'worker.inspect/version', deployments: 'worker.inspect/deployments', triggers: 'worker.inspect/triggers', builds: 'worker.inspect/builds', build: 'worker.inspect/build', buildOfVersion: 'worker.inspect/build-of-version',
} as const;

/** The provider and observer for one request. It stores nothing. */
export class WorkerAdapter implements Provider, Observer {
  readonly #p: AdapterPorts;
  constructor(ports: AdapterPorts) { this.#p = ports; }

  async #call(e: WorkerEntry, operationId: string, method: 'GET' | 'POST', path: string, more: Pick<ApiRequest, 'query' | 'body'> = {}): Promise<unknown> {
    const credential = this.#p.credentials.resolve(e.credentialRef);
    if (!credential || credential.ref !== e.credentialRef) throw new Refused('no credential');
    const timeoutMs = this.#p.timeoutMs ?? 5_000;
    const answer = await within(this.#p.clock, timeoutMs, () => this.#p.transport.send({ operationId, method, path, ...more }, { credential, requestId: this.#p.requestId, timeoutMs }));
    if (REFUSALS.has(answer.status)) throw new Refused('refused');
    if (answer.status !== 200 && answer.status !== 201) throw new Error('no usable answer');
    const envelope = object(JSON.parse(answer.body));
    if (envelope['success'] !== true) throw new Error('no usable answer');
    return envelope['result'];
  }
  async #entry(ref: string): Promise<WorkerEntry> {
    const e = await this.#p.directory.find(ref);
    if (!e || ![e.versionTarget, e.deploymentTarget, e.trigger?.ref].includes(ref)) throw new Refused('unknown handle');
    // Checked here again: nothing in this file may ever reach another environment.
    if (e.environment !== 'development' || !e.isolated || PROTECTED_WORKERS.includes(e.scriptName)) throw new Refused('not an isolated development Worker');
    return e;
  }
  #worker(e: WorkerEntry): string { return `/accounts/${segment(e.accountId)}/workers/scripts/${segment(e.scriptName)}`; }
  #builds(e: WorkerEntry): string { return `/accounts/${segment(e.accountId)}/builds`; }
  #versionRef(e: WorkerEntry, id: string): string { return refFor('version', { account: e.accountId, script: e.scriptName, id }); }

  // --- reads ---
  async #versionIds(e: WorkerEntry): Promise<string[]> {
    // Traffic can only go to one of the newest 100, so one page is all there is to look at.
    const page = object(await this.#call(e, READS.versions, 'GET', `${this.#worker(e)}/versions`, { query: { page: 1, per_page: 100 } }));
    return array(page['items']).map((v) => segment(text(object(v)['id'])));
  }
  async #version(e: WorkerEntry, id: string): Promise<VersionFacts> { return this.#facts(e, id, await this.#detail(e, id)); }
  #detail(e: WorkerEntry, id: string): Promise<unknown> { return this.#call(e, READS.version, 'GET', `${this.#worker(e)}/versions/${id}`); }
  async #facts(e: WorkerEntry, id: string, detail: unknown): Promise<VersionFacts> {
    const d = object(detail);
    if (d['id'] !== id) throw new Error('unexpected answer');
    const resources = object(d['resources']);
    const runtime = object(resources['script_runtime']);
    const annotations = isPlainObject(d['annotations']) ? d['annotations'] : {};
    const { bindings, unknown } = readBindings(resources['bindings'], e.resources);
    const digest = text(object(resources['script'])['etag']);
    // Who made this version: our own upload says so, and a build is known to the Builds API.
    let origin: Value | null = null;
    let buildUuid: string | null = null;
    const commit = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) ? v : null);
    const claimed = ANNOTATION.exec(typeof annotations['workers/message'] === 'string' ? annotations['workers/message'] : '')?.[1];
    const tag = commit(annotations['workers/tag']);
    if (claimed !== undefined) origin = tag === null ? null : { recipe: 'direct-upload', triggerRef: null, sourceCommit: tag };
    else if (e.trigger) {
      const found = array(await this.#call(e, READS.buildOfVersion, 'GET', `${this.#builds(e)}/builds`, { query: { version_ids: id } })).map(object)[0];
      const meta = found && isPlainObject(found['build_trigger_metadata']) ? found['build_trigger_metadata'] : null;
      const from = commit(meta?.['commit_hash']);
      if (found && from && found['trigger_uuid'] === e.trigger.uuid) { origin = { recipe: 'workers-build', triggerRef: e.trigger.ref, sourceCommit: from }; buildUuid = segment(text(found['build_uuid'])); }
    }
    if (!origin) unknown.push('/sourceCommit');
    if (claimed !== undefined && claimed !== digest) unknown.push('/artifactDigest');
    const value: Value = {
      worker: e.scriptName, artifactDigest: digest, ...(origin ?? { recipe: 'direct-upload', triggerRef: null, sourceCommit: '0'.repeat(40) }),
      compatibilityDate: text(runtime['compatibility_date']), compatibilityFlags: array(runtime['compatibility_flags'] ?? []).map(text), migrationTag: runtime['migration_tag'] ?? null, bindings: bindings.map((b) => ({ ...b })),
    };
    return { versionRef: this.#versionRef(e, id), value, unknownFields: [...new Set(unknown)], buildUuid };
  }
  /** One version by its handle. Null when it is not among those that can still get traffic. */
  async version(target: string, versionRef: string): Promise<VersionFacts | null> {
    const e = await this.#entry(target);
    const id = (await this.#versionIds(e)).find((x) => this.#versionRef(e, x) === versionRef);
    return id === undefined ? null : this.#version(e, id);
  }
  async newest(target: string): Promise<VersionFacts | null> {
    const e = await this.#entry(target);
    const id = (await this.#versionIds(e))[0];
    return id === undefined ? null : this.#version(e, id);
  }
  /** The newest version that fits. Someone else may have uploaded after us, so a few are looked at. */
  async find(target: string, fits: (v: VersionFacts) => boolean): Promise<VersionFacts | null> {
    const e = await this.#entry(target);
    for (const id of (await this.#versionIds(e)).slice(0, LOOK_BACK)) {
      const detail = await this.#detail(e, id);
      // A version without a runtime is not of our making, so it does not end the search. Any other odd answer does.
      const d = object(detail);
      if (d['id'] === id && isPlainObject(d['resources']) && d['resources']['script_runtime'] === undefined) continue;
      const v = await this.#facts(e, id, detail);
      if (fits(v)) return v;
    }
    return null;
  }
  async #deployment(e: WorkerEntry): Promise<{ value: Value; unknownFields: string[] } | null> {
    const d = array(object(await this.#call(e, READS.deployments, 'GET', `${this.#worker(e)}/deployments`))['deployments'])[0];
    if (d === undefined) return null;
    const versions = array(object(d)['versions']).map(object).map((v) => ({ id: segment(text(v['version_id'])), percentage: Number(v['percentage']) }));
    const main = [...versions].sort((a, b) => b.percentage - a.percentage)[0];
    if (!main) throw new Error('unexpected answer');
    const facts = await this.#version(e, main.id);
    return { value: { worker: e.scriptName, versions: versions.map((v) => ({ versionRef: this.#versionRef(e, v.id), percentage: v.percentage })), artifactDigest: facts.value?.['artifactDigest'] ?? '' }, unknownFields: facts.unknownFields.filter((f) => f === '/artifactDigest') };
  }
  async trigger(target: string): Promise<TriggerDefinition | null> {
    const e = await this.#entry(target);
    return e.trigger ? this.#trigger(e, e.trigger.uuid) : null;
  }
  async #trigger(e: WorkerEntry, uuid: string): Promise<TriggerDefinition | null> {
    const all = array(await this.#call(e, READS.triggers, 'GET', `${this.#builds(e)}/workers/${segment(e.scriptTag)}/triggers`)).map(object);
    const t = all.find((x) => x['trigger_uuid'] === uuid);
    if (!t) return null;
    const branches = array(t['branch_includes']);
    const branch = branches.length === 1 && typeof branches[0] === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(branches[0]) ? branches[0] : '';
    return { branch, rest: triggerRest(t), others: all.length - 1, buildCommand: String(t['build_command'] ?? ''), deployCommand: String(t['deploy_command'] ?? ''), rootDirectory: String(t['root_directory'] ?? '') };
  }
  async #buildList(e: WorkerEntry, uuid: string): Promise<{ uuid: string; commit: string }[]> {
    // Builds are counted, so all of them are needed. One that starts meanwhile only shifts the pages, and then some come twice.
    const all = new Map<string, JsonObject>();
    for (let page = 1; ; page++) {
      const list = array(await this.#call(e, READS.builds, 'GET', `${this.#builds(e)}/workers/${segment(e.scriptTag)}/builds`, { query: { page, per_page: 50 } })).map(object);
      for (const b of list) all.set(segment(text(b['build_uuid'])), b);
      if (list.length < 50) break;
      if (page >= MAX_BUILD_PAGES) throw new Error('too many builds to count');
    }
    return [...all].filter(([, b]) => b['trigger_uuid'] === uuid).map(([id, b]) => ({ uuid: id, commit: text(object(b['build_trigger_metadata'])['commit_hash']) }));
  }
  /** How often this trigger built a commit so far. */
  async builds(target: string, sourceCommit: string): Promise<number> {
    const e = await this.#entry(target);
    return e.trigger ? (await this.#buildList(e, e.trigger.uuid)).filter((b) => b.commit === sourceCommit).length : 0;
  }
  /** The state of one run of one commit. */
  async build(target: string, wanted: Value): Promise<BuildFacts> {
    const e = await this.#entry(target);
    if (!e.trigger) return { state: 'failed', code: 'TRIGGER_MISSING', buildUuid: null };
    const runs = (await this.#buildList(e, e.trigger.uuid)).filter((b) => b.commit === wanted['sourceCommit']).reverse();
    const run = runs[Number(wanted['run']) - 1];
    if (!run) return { state: 'waiting', code: 'BUILD_NOT_LISTED', buildUuid: null };
    const b = object(await this.#call(e, READS.build, 'GET', `${this.#builds(e)}/builds/${run.uuid}`));
    const meta = object(b['build_trigger_metadata']);
    if (b['build_uuid'] !== run.uuid || meta['commit_hash'] !== wanted['sourceCommit']) return { state: 'failed', code: 'BUILD_OTHER_COMMIT', buildUuid: run.uuid };
    // The commands this very run used, not the ones the trigger has now.
    if (meta['build_command'] !== PINNED_BUILD_COMMAND || meta['deploy_command'] !== STAGE_ONLY_COMMAND) return { state: 'failed', code: 'BUILD_OTHER_COMMANDS', buildUuid: run.uuid };
    if (b['build_outcome'] === null || b['build_outcome'] === undefined) return { state: 'waiting', code: b['status'] === 'running' ? 'BUILD_RUNNING' : 'BUILD_QUEUED', buildUuid: run.uuid };
    if (b['build_outcome'] === 'success') return { state: 'succeeded', code: 'BUILD_SUCCEEDED', buildUuid: run.uuid };
    return { state: 'failed', code: /^cancel/.test(String(b['build_outcome'])) ? 'BUILD_CANCELLED' : 'BUILD_FAILED', buildUuid: run.uuid };
  }

  async read(targetRef: string, kind: Kind): Promise<Snapshot> {
    const e = await this.#entry(targetRef);
    let found: { value: Value | null; unknownFields: readonly string[] } | null = null;
    if (kind === 'worker.version' && targetRef === e.versionTarget) found = await this.newest(targetRef);
    else if (kind === 'worker.deployment' && targetRef === e.deploymentTarget) found = await this.#deployment(e);
    else if (kind === 'worker.build' && targetRef === e.trigger?.ref) {
      const [t, builds] = [await this.#trigger(e, e.trigger.uuid), await this.#buildList(e, e.trigger.uuid)];
      if (!t) throw new Error('the trigger is gone');
      const last = builds[0];
      if (last) found = { value: { worker: e.scriptName, triggerRef: targetRef, triggerDigest: triggerDigest(t), sourceCommit: last.commit, run: builds.filter((b) => b.commit === last.commit).length }, unknownFields: [] };
    } else throw new Refused('this handle is another kind of resource');
    const value = found?.value ?? null;
    const body = {
      targetRef, kind, environment: e.environment, scopeRef: e.scopeRef, alias: e.alias, state: value ? 'present' : 'absent', aliasTaken: false, complete: true, value, digest: stateDigest(kind, value),
      observedAt: iso(this.#p.clock.now()), isolated: e.isolated, unknownFields: found?.unknownFields ?? [], dependents: [],
    } as const;
    return { ref: refFor('snap', body), ...body };
  }

  /** A deployment carries the key of the write that made it. The other kinds have no such mark. */
  async landed(targetRef: string, kind: Kind, idempotencyDigest: string): Promise<boolean> {
    if (kind !== 'worker.deployment') return false;
    const e = await this.#entry(targetRef);
    const live = array(object(await this.#call(e, READS.deployments, 'GET', `${this.#worker(e)}/deployments`))['deployments'])[0];
    const notes = live === undefined ? null : object(live)['annotations'];
    return targetRef === e.deploymentTarget && isPlainObject(notes) && notes['workers/message'] === idempotencyDigest;
  }

  // --- the one write ---
  async dispatch(q: DispatchRequest): Promise<DispatchResult> {
    let e: WorkerEntry;
    let path: string;
    let body: JsonObject;
    try {
      if (q.environment !== 'development' || q.value === null) throw new Refused('refused');
      e = await this.#entry(q.targetRef);
      if (q.value['worker'] !== e.scriptName) throw new Refused('another Worker');
      ({ path, body } = await this.#write(e, q, q.value));
    } catch { return { kind: 'not-sent', code: 'NOT_PREPARED' }; }
    if (!(parseTime(q.notAfter) > this.#p.clock.now())) return { kind: 'not-sent', code: 'TOO_LATE' };
    try {
      const result = object(await this.#call(e, q.operationId, 'POST', path, { body }));
      return { kind: 'accepted', receiptRef: refFor('rcpt', { operation: q.operationId, id: text(result['id'] ?? result['build_uuid']) }) };
    } catch (error) {
      if (error instanceof Refused) return { kind: 'rejected', code: 'PROVIDER' };
      throw error;
    }
  }
  async #write(e: WorkerEntry, q: DispatchRequest, value: Value): Promise<{ path: string; body: JsonObject }> {
    if (q.operationId === KINDS['worker.build'].operations.update?.id && q.targetRef === e.trigger?.ref) {
      const t = await this.#trigger(e, e.trigger.uuid);
      if (!t || triggerDigest(t) !== value['triggerDigest'] || triggerProblems(t).length) throw new Refused('the trigger is not the approved one');
      return { path: `${this.#builds(e)}/triggers/${segment(e.trigger.uuid)}/builds`, body: { branch: t.branch, commit_hash: value['sourceCommit'] } };
    }
    if (q.operationId === KINDS['worker.version'].operations.update?.id && q.targetRef === e.versionTarget) {
      if (value['recipe'] !== 'direct-upload') throw new Refused('a build uploads its own version');
      const p = await this.#p.payloads.get(String(value['artifactDigest']));
      if (!p || artifactDigest(p) !== value['artifactDigest']) throw new Refused('the payload is not the approved artifact');
      const bindings = (value['bindings'] as readonly Binding[]).filter((b) => b.type !== 'secret').map((b): JsonObject => {
        const [type, idField] = PROVIDER_TYPE[b.type];
        if (idField) {
          const id = e.resources.find((r) => r.ref === b.ref && r.type === b.type)?.id;
          if (id === undefined) throw new Refused('unknown resource');
          return { name: b.name, type, [idField]: id };
        }
        if (b.ref === null) return { name: b.name, type };
        const setting = p.settings[b.name];
        if (setting === undefined || settingRef(setting) !== b.ref || !goodSetting(b.type, setting)) throw new Refused('another setting');
        return typeof setting === 'string' ? { text: setting, name: b.name, type } : { ...setting, name: b.name, type };
      });
      return {
        path: `${this.#worker(e)}/versions`,
        // Really a multipart form. Secrets are kept by name, so no value is ever here.
        body: {
          metadata: {
            main_module: p.main, compatibility_date: value['compatibilityDate'], compatibility_flags: value['compatibilityFlags'], bindings, keep_bindings: ['secret_text'],
            // The files of the newest version, like the secrets. `prepare` checked that they are those of this build.
            keep_assets: bindings.some((b) => b['type'] === 'assets'),
            annotations: { 'workers/tag': value['sourceCommit'], 'workers/message': `artifact=${String(value['artifactDigest'])}` },
          },
          modules: p.modules.map((m) => ({ name: m.name, text: m.text })),
        },
      };
    }
    if (q.operationId === KINDS['worker.deployment'].operations.deploy?.id && q.targetRef === e.deploymentTarget) {
      const ids = await this.#versionIds(e);
      const versions: JsonObject[] = [];
      for (const v of value['versions'] as readonly { versionRef: string; percentage: number }[]) {
        const id = ids.find((x) => this.#versionRef(e, x) === v.versionRef);
        if (id === undefined) throw new Refused('the version is gone');
        const facts = await this.#version(e, id);
        if (facts.unknownFields.length || (versions.length === 0 && facts.value?.['artifactDigest'] !== value['artifactDigest'])) throw new Refused('another artifact');
        versions.push({ version_id: id, percentage: v.percentage });
      }
      return { path: `${this.#worker(e)}/deployments`, body: { strategy: 'percentage', versions, annotations: { 'workers/message': q.idempotencyDigest } } };
    }
    throw new Refused('not an operation of this adapter');
  }
}
