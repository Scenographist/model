// worker.inspect for one trusted session.
import type { Json, JsonObject } from '../../../core/json-schema.ts';
import type { ResourceKind, Result } from '../../architecture/catalog/index.ts';
import {
  type Answer, type AssignedResource, type AssignedScope, childKey, codeOf, type Coverage, failureOf, type Graph, type GraphSession, type Handler, type Listed, type Read, unavailable,
} from '../graph/index.ts';
import { configFindings, type PagesConfig, type WorkerConfig } from './config.ts';
import {
  type Child, type Children, readBuilds, readDeployments, readPagesDeployments, readPagesProject, readRoutes, readSettings, readSource, readVersions, type SeenBinding, type Subject,
} from './readers.ts';
import { pairRelease, type ReleaseEvidence } from './release.ts';

export interface WorkerMapOptions {
  /** From createInventory, so that the graph shows what an inspection found. */
  readonly session: GraphSession;
  readonly worker: WorkerConfig | null;
  readonly pages: PagesConfig | null;
  /** Runtime probes and deployment receipts that somebody verified (#92, product receipts). */
  readonly evidence?: () => readonly ReleaseEvidence[];
  /** Digests of artifacts that were built and checked outside the provider. */
  readonly artifacts?: (workerAlias: string) => readonly { readonly digest: string; readonly commit: string }[];
}
export interface WorkerMap { call(tool: string, input: unknown): Promise<Result> }

/** Types whose names say nothing private. Others are only counted unless the configuration names them. */
const PLAIN_TYPES: ReadonlySet<string> = new Set(['ai', 'assets', 'd1', 'durable_object_namespace', 'kv_namespace', 'queue', 'r2_bucket', 'ratelimit', 'service', 'vectorize', 'version_metadata', 'workflow', 'browser', 'images', 'hyperdrive', 'analytics_engine']);
const EXPECTED: ReadonlySet<string> = new Set(['NOT_FOUND']);
const codes = (...all: readonly Coverage[]): string[] => all.filter((c) => c.state !== 'complete' || c.reasons.length).flatMap((c) => c.reasons.map(codeOf));
const times = (...all: readonly Coverage[]): string[] => all.map((c) => c.observedAt);
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const linkOf = (r: AssignedResource): string => r.declaredAs ?? r.providerId;

export function createWorkerMap({ session, worker, pages, evidence = () => [], artifacts = () => [] }: WorkerMapOptions): WorkerMap {
  /** The assigned resource behind a target, or the one refusal. */
  const subject = (scope: AssignedScope, read: Read, ref: string, kind: ResourceKind): Subject & { readonly key: string } => {
    const node = session.node(session.graph(scope), ref);
    if (node.kind !== kind) throw unavailable();
    return { scope, read, on: session.assigned(scope, node), key: node.key };
  };
  const refOf = ({ scope, on }: Subject, kind: ResourceKind, id: string): string => {
    const account = scope.accounts.find((a) => a.alias === on.account)!.accountId;
    const zone = on.zone === undefined ? null : scope.zones.find((z) => z.alias === on.zone)!.zoneId;
    return childKey(scope, account, zone, on, { kind, providerId: id });
  };
  const show = (graph: Graph, related: ReturnType<GraphSession['relations']>, key: string, extra: JsonObject): JsonObject => {
    const { state: _s, freshness: _f, drift: _d, reasons: _r, ...resource } = session.present(graph.nodes.get(key)!, related);
    return { ...resource, ...extra };
  };
  /** One listing as items. `more` adds what depends on the whole list. */
  const list = (s: Subject, parts: readonly (Children<Child> & { kind: ResourceKind })[], more: (c: Child) => JsonObject = () => ({}), note: readonly string[] = []): Listed => {
    const all = parts.map((p) => p.coverage);
    const failed = all.map(failureOf);
    // With several sources, one that answered is worth showing.
    if (failed.every((f) => f)) return { items: [], observedAt: times(...all), warnings: codes(...all), failure: failed[0]! };
    session.learn(s.scope, parts.map((p) => p.observation));
    const graph = session.graph(s.scope);
    const related = session.relations(graph);
    const items = parts.flatMap((p) => p.items.map((c) => show(graph, related, refOf(s, p.kind, c.id), { ...c.extra, ...more(c) })));
    return { items, observedAt: times(...all), warnings: [...codes(...all), ...note] };
  };

  async function settings(s: Subject & { key: string }): Promise<Answer> {
    const got = await readSettings(s);
    if (!('observation' in got)) {
      if (got.gone) session.learn(s.scope, [got.gone]);
      return { data: {}, observedAt: [], warnings: codes(got.coverage), failure: failureOf(got.coverage) ?? { status: 'failed', code: 'PROVIDER' } };
    }
    session.learn(s.scope, [got.observation]);
    const graph = session.graph(s.scope);
    const declared = worker !== null && linkOf(s.on) === worker.name ? worker : null;
    const edges = new Map(graph.edges.filter((e) => e.from === s.key && e.label !== null && e.source !== 'declared').map((e) => [e.label, e]));
    const view = (b: SeenBinding): JsonObject => {
      const want = declared?.bindings.find((d) => d.name === b.name);
      const edge = edges.get(b.name);
      const targetState = b.target === null ? 'none' : b.target === 'unknown' ? 'unknown' : edge ? 'assigned' : 'not-assigned';
      const state = !want ? 'undeclared' : want.type !== b.type ? 'drifted' : b.target === null ? 'matched' : b.target === 'unknown' ? 'unknown' : edge?.source === 'both' ? 'matched' : 'drifted';
      return { name: b.name, type: b.type, state, ...(edge ? { target: session.refOf(edge.to) } : {}), targetState };
    };
    const isPlain = (b: SeenBinding): boolean => PLAIN_TYPES.has(b.type) || !!declared?.bindings.some((d) => d.name === b.name);
    const others = new Map<string, number>();
    for (const b of got.bindings) if (!isPlain(b)) others.set(b.type, (others.get(b.type) ?? 0) + 1);
    const missing = (declared?.bindings ?? []).filter((d) => !got.bindings.some((b) => b.name === d.name))
      .map((d) => ({ name: d.name, type: d.type, state: got.unreadable ? 'unknown' : 'absent', targetState: d.target ? 'unknown' : 'none' }));
    const bindings = [...got.bindings.filter(isPlain).map(view), ...missing].sort((a, b) => ((a['name'] as string) < (b['name'] as string) ? -1 : 1));
    const live = bindings.filter((b) => b['state'] !== 'matched' && b['state'] !== 'unknown').map((b) => ({ code: `binding-${b['state'] as string}`, binding: b['name'] as string }));
    const crossing = bindings.filter((b) => b['targetState'] === 'not-assigned').map((b) => ({ code: 'binds-outside-scope', binding: b['name'] as string }));
    const cronState = got.crons === null ? 'unknown' : !declared ? 'undeclared' : same(got.crons, declared.crons) ? 'matched' : 'drifted';
    return {
      data: {
        resource: session.present(graph.nodes.get(s.key)!, session.relations(graph)) as unknown as Json, crons: got.crons?.slice(0, 20) ?? [], cronState, bindings: bindings.slice(0, 200) as Json[],
        others: [...others].sort().map(([type, count]) => ({ type, count })), findings: [...(declared ? configFindings(declared, pages) : []), ...live, ...crossing].slice(0, 100) as unknown as Json[],
      },
      observedAt: times(got.coverage), warnings: [...codes(got.coverage, ...got.also), ...(got.unreadable ? ['binding-not-readable'] : []), ...(bindings.length > 200 ? ['truncated'] : [])],
    };
  }

  async function release(s: Subject & { key: string }): Promise<Answer> {
    const { environment } = s.scope;
    const projects = s.scope.resources.filter((r) => r.kind === 'pages-project');
    const front = projects.length === 1 ? projects[0] : projects.find((r) => pages !== null && linkOf(r) === pages.project);
    const deployments = await readDeployments(s);
    const builds = await readBuilds(s);
    const seen: Coverage[] = [deployments.coverage, builds.coverage];
    if (failureOf(deployments.coverage) === null) session.learn(s.scope, [deployments.observation]);
    let service: Parameters<typeof pairRelease>[0]['service'] = 'unknown';
    let frontend: Parameters<typeof pairRelease>[0]['frontend'] = null;
    let shown: string | null = null;
    if (front && environment !== 'development') {
      const f: Subject = { ...s, on: front };
      const project = await readPagesProject(f, environment);
      const list = await readPagesDeployments(f, environment);
      seen.push(project.coverage, list.coverage);
      if (project.found) {
        const { services, live } = project.found;
        const wanted = pages && linkOf(front) === pages.project ? pages.services.map((x) => x.binding) : [...services.keys()];
        const targets = wanted.map((b) => services.get(b));
        service = !targets.length || targets.includes(undefined) ? 'absent' : targets.every((t) => t === s.on.providerId) ? 'this-worker' : 'other-worker';
        if (live?.deployed) {
          frontend = { id: live.id, commit: live.commit ?? null, newer: list.items.some((d) => d.deployed && live.createdAt !== undefined && d.createdAt !== undefined && d.createdAt > live.createdAt) };
          shown = session.refOf(refOf(f, 'pages-deployment', live.id));
        }
      }
    }
    const result = pairRelease({
      frontend, service, versions: deployments.active?.versions ?? null, evidence: evidence(),
      // An empty history can also mean that builds run somewhere else.
      builtCommits: builds.coverage.state === 'complete' && builds.items.length ? new Set(builds.items.flatMap((b) => (b.succeeded && b.commit !== undefined ? [b.commit] : []))) : null,
    });
    return {
      data: {
        state: result.state, reasons: [...result.reasons, ...(frontend === null && environment === 'preview' ? ['preview-has-no-single-frontend'] : [])].slice(0, 20),
        ...(shown === null ? {} : { frontend: shown }), ...(result.frontendCommit === null ? {} : { frontendCommit: result.frontendCommit }),
        pairs: result.pairs.map((p) => ({ version: session.refOf(refOf(s, 'worker-version', p.versionId)), percentage: p.percentage, state: p.state, reason: p.reason, ...(p.commit === null ? {} : { commit: p.commit }) })),
      },
      observedAt: times(...seen), warnings: codes(...seen).filter((c) => !EXPECTED.has(c.toUpperCase().replaceAll('-', '_'))),
    };
  }

  const inspect: Handler = async (call, scope, read) => {
    const view = call.spec.variant;
    const s = subject(scope, read, call.input.target, view === 'pages' ? 'pages-project' : 'worker');
    const page = (load: () => Promise<Listed>): Promise<Answer> => session.page(call, scope, load);
    switch (view) {
      case 'settings': return settings(s);
      case 'release': return release(s);
      case 'versions': return page(async () => list(s, [{ kind: 'worker-version', ...await readVersions(s) }]));
      case 'deployments': return page(async () => {
        const got = await readDeployments(s);
        const active = (c: Child): string => (got.active === null ? 'unknown' : c.id === got.active.id ? 'yes' : 'no');
        return list(s, [{ kind: 'worker-deployment', ...got }], (c) => ({
          active: active(c), traffic: got.items.find((d) => d.id === c.id)!.versions.map((v) => ({ version: session.refOf(refOf(s, 'worker-version', v.id)), percentage: v.percentage })),
        }));
      });
      case 'builds': return page(async () => {
        const got = await readBuilds(s);
        return list(s, [{ kind: 'worker-build', ...got }], undefined, got.coverage.state === 'complete' && !got.items.length ? ['no-build-history'] : []);
      });
      case 'routes': return page(async () => {
        const parts = await readRoutes(s);
        const zoneOf = new Map<Child, string>(parts.flatMap((p) => p.items.map((r) => [r, r.zone] as const)));
        const zones = new Map([...session.graph(scope).nodes.values()].filter((n) => n.kind === 'zone').map((n) => [n.alias, session.refOf(n.key)]));
        return list(s, parts, (c) => ({ zoneRef: zones.get(zoneOf.get(c)!)! }));
      });
      case 'pages': return page(async () => list(s, [{ kind: 'pages-deployment', ...await readPagesDeployments(s, scope.environment) }]));
      case 'sourceDigest': {
        const { found, coverage } = await readSource(s);
        if (!found) return { data: {}, observedAt: [], warnings: codes(coverage), failure: failureOf(coverage) ?? { status: 'failed', code: 'PROVIDER' } };
        const known = artifacts(s.on.alias);
        const match = known.find((a) => a.digest === found.digest);
        return { data: { ...found, comparison: match ? 'match' : known.length ? 'differs' : 'no-reference', ...(match ? { commit: match.commit } : {}) } as unknown as JsonObject, observedAt: times(coverage), warnings: codes(coverage) };
      }
      default: throw unavailable();
    }
  };
  return { call: (tool, input) => session.call(tool, input, { 'worker.inspect': inspect }) };
}
