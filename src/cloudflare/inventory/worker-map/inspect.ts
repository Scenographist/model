// worker.inspect for one trusted session.
import type { Json, JsonObject } from '../../../core/json-schema.ts';
import type { ResourceKind, Result } from '../../architecture/catalog/index.ts';
import {
  type Answer, type Child, childKeyOf, type Children, codesOf, type Coverage, failureOf, type GraphSession, type Handler, linkOf, listChildren, type Listed, ownerOf, type Subject, subjectOf, timesOf, unavailable,
} from '../graph/index.ts';
import { configFindings, type DeclaredBinding, type PagesConfig, type WorkerConfig } from './config.ts';
import { PLAIN_TYPES, readBuilds, readDeployments, readExposure, readPagesDeployments, readPagesProject, readRoutes, readSettings, readSource, readVersionBuild, readVersions, type SeenBinding } from './readers.ts';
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
export interface WorkerMap { call(tool: string, input: unknown, signal?: AbortSignal): Promise<Result> }

/** Kinds that the provider and the configuration call by the same name. The others have an id, and a link must be stated. */
const BY_NAME: ReadonlySet<ResourceKind> = new Set<ResourceKind>(['worker', 'vectorize', 'workflow', 'r2', 'queue']);
/** Whether a binding points where the configuration says. Unknown when nothing links the two names. */
function pointsAsDeclared({ scope, on }: Subject, want: DeclaredBinding, target: { readonly kind: ResourceKind; readonly providerId: string }): boolean | null {
  if (want.target === null) return true;
  const { kind, name } = want.target;
  if (kind !== target.kind) return false;
  if (want.providerId !== null) return want.providerId === target.providerId;
  const near = scope.resources.filter((r) => r.kind === kind && r.account === on.account);
  const linked = near.find((r) => linkOf(r) === name);
  if (linked) return linked.providerId === target.providerId;
  const actual = near.find((r) => r.providerId === target.providerId);
  if (actual?.declaredAs !== undefined) return false;
  // A bucket in another jurisdiction has more than a name, and an assigned queue is known by its id.
  if (!BY_NAME.has(kind) || target.providerId.includes('/') || (actual && kind === 'queue')) return null;
  return target.providerId === (kind === 'queue' ? `not-assigned ${name}` : name);
}
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export function createWorkerMap({ session, worker, pages, evidence = () => [], artifacts = () => [] }: WorkerMapOptions): WorkerMap {
  const list = (s: Subject, parts: readonly Children<Child>[], more?: (c: Child) => JsonObject, note?: readonly string[]): Listed => listChildren(session, s, parts, more, note);

  async function settings(s: Subject): Promise<Answer> {
    const got = await readSettings(s);
    if (!('observation' in got)) {
      if (got.gone) session.learn(s.scope, [got.gone]);
      return { data: {}, observedAt: [], warnings: codesOf(got.coverage), failure: failureOf(got.coverage) ?? { status: 'failed', code: 'PROVIDER' } };
    }
    session.learn(s.scope, [got.observation]);
    const graph = session.graph(s.scope);
    const declared = worker !== null && linkOf(s.on) === worker.name ? worker : null;
    const edges = new Map(graph.edges.filter((e) => e.from === s.key && e.label !== null && e.source !== 'declared').map((e) => [e.label, e]));
    const view = (b: SeenBinding): JsonObject => {
      const want = declared?.bindings.find((d) => d.name === b.name);
      const edge = edges.get(b.name);
      const targetState = b.target === null ? 'none' : b.target === 'unknown' ? 'unknown' : edge ? 'assigned' : 'not-assigned';
      const agrees = want && b.target !== null && b.target !== 'unknown' ? pointsAsDeclared(s, want, b.target) : null;
      const state = !want ? 'undeclared' : want.type !== b.type ? 'drifted' : b.target === null ? 'matched' : agrees === null ? 'unknown' : agrees ? 'matched' : 'drifted';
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
      observedAt: timesOf(got.coverage), warnings: [...codesOf(got.coverage, ...got.also), ...(got.unreadable ? ['binding-not-readable'] : []), ...(bindings.length > 200 || (got.crons?.length ?? 0) > 20 ? ['truncated'] : [])],
    };
  }

  async function exposure(s: Subject): Promise<Answer> {
    const { found, coverage } = await readExposure(s);
    if (!found) return { data: {}, observedAt: [], warnings: codesOf(coverage), failure: failureOf(coverage) ?? { status: 'failed', code: 'PROVIDER' } };
    const declared = worker !== null && linkOf(s.on) === worker.name ? worker : null;
    const compare = (live: boolean | null, want: boolean | null): JsonObject => ({
      live: live === null ? 'unknown' : live ? 'on' : 'off', declared: want === null ? 'not-stated' : want ? 'on' : 'off', state: live === null ? 'unknown' : want === null ? 'undeclared' : live === want ? 'matched' : 'drifted',
    });
    return {
      data: { target: session.refOf(s.key), workersDev: compare(found.workersDev, declared?.workersDev ?? null), previewUrls: compare(found.previewUrls, declared?.previewUrls ?? null) },
      observedAt: timesOf(coverage), warnings: [...codesOf(coverage), ...(found.workersDev === null || found.previewUrls === null ? ['setting-not-readable'] : [])],
    };
  }

  async function release(s: Subject): Promise<Answer> {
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
        // Only the bindings that are meant for this Worker count. A frontend may have others.
        const wanted = services && pages && linkOf(front) === pages.project ? pages.services.filter((x) => x.service === linkOf(s.on)).map((x) => services.get(x.binding)) : [];
        const seenHere = [...services?.values() ?? []];
        service = !services ? 'unknown' : wanted.length
          ? wanted.includes(undefined) ? 'absent' : wanted.every((t) => t === s.on.providerId) ? 'this-worker' : 'other-worker'
          : !seenHere.length ? 'absent' : seenHere.includes(s.on.providerId) ? 'this-worker' : 'other-worker';
        if (live?.deployed) {
          frontend = { id: live.id, commit: live.commit ?? null, newer: list.items.some((d) => d.deployed && live.createdAt !== undefined && d.createdAt !== undefined && d.createdAt > live.createdAt) };
          shown = session.refOf(childKeyOf(f, 'pages-deployment', live.id));
        }
      }
    }
    // Which build made a version. It shows where the version comes from, and not that the pair fits.
    const madeBy = new Map<string, { readonly id: string; readonly commit: string | undefined }>();
    for (const { id, percentage } of deployments.active?.versions ?? []) {
      if (percentage === 0) continue;
      const { found, coverage } = await readVersionBuild(s, id);
      seen.push(coverage);
      if (found) madeBy.set(id, found);
    }
    const buildOf = (id: string): JsonObject => {
      const b = madeBy.get(id);
      return b ? { build: session.refOf(childKeyOf(s, 'worker-build', b.id)), ...(b.commit === undefined ? {} : { buildCommit: b.commit }) } : {};
    };
    const result = pairRelease({
      frontend, service, versions: deployments.active?.versions.map((v) => ({ ...v, builtFrom: madeBy.get(v.id)?.commit ?? null })) ?? null, evidence: evidence(),
      // An empty history can also mean that builds run somewhere else.
      builtCommits: builds.coverage.state === 'complete' && builds.items.length ? new Set(builds.items.flatMap((b) => (b.succeeded && b.commit !== undefined ? [b.commit] : []))) : null,
    });
    return {
      data: {
        state: result.state, reasons: [...result.reasons, ...(frontend === null && environment === 'preview' ? ['preview-has-no-single-frontend'] : [])].slice(0, 20),
        ...(shown === null ? {} : { frontend: shown }), ...(result.frontendCommit === null ? {} : { frontendCommit: result.frontendCommit }),
        pairs: result.pairs.map((p) => ({ version: session.refOf(childKeyOf(s, 'worker-version', p.versionId)), percentage: p.percentage, state: p.state, reason: p.reason, ...(p.commit === null ? {} : { commit: p.commit }), ...buildOf(p.versionId) })),
      },
      observedAt: timesOf(...seen), // Builds may run elsewhere, so a missing history is no fault. A missing Worker is.
      warnings: [...codesOf(deployments.coverage), ...codesOf(...seen.slice(1)).filter((c) => c !== 'not-found')],
    };
  }

  const inspect: Handler = async (call, scope, read) => {
    const view = call.spec.variant;
    const s = subjectOf(session, scope, read, call.input.target, [view === 'pages' ? 'pages-project' : 'worker']);
    const page = (load: () => Promise<Listed>): Promise<Answer> => session.page(call, scope, load);
    switch (view) {
      case 'settings': return settings(s);
      case 'exposure': return exposure(s);
      case 'release': return release(s);
      case 'versions': return page(async () => list(s, [await readVersions(s)]));
      case 'deployments': return page(async () => {
        const got = await readDeployments(s);
        const active = (c: Child): string => (got.active === null ? 'unknown' : c.id === got.active.id ? 'yes' : 'no');
        return list(s, [got], (c) => ({
          active: active(c), traffic: got.items.find((d) => d.id === c.id)!.versions.map((v) => ({ version: session.refOf(childKeyOf(s, 'worker-version', v.id)), percentage: v.percentage })),
        }));
      });
      case 'builds': return page(async () => {
        const got = await readBuilds(s);
        return list(s, [got], undefined, got.coverage.state === 'complete' && !got.items.length ? ['no-build-history'] : []);
      });
      case 'routes': return page(async () => {
        const owners = new Map([...session.graph(scope).nodes.values()].filter((n) => n.kind === 'zone').map((n) => [n.alias, ownerOf(n)]));
        const parts = await readRoutes(s, (address) => session.refOf(JSON.stringify(['address', scope.project, scope.environment, address])), (zone) => owners.get(zone) === 'assigned');
        const zoneOf = new Map<Child, string>(parts.flatMap((p) => p.items.map((r) => [r, r.zone] as const)));
        const zones = new Map([...session.graph(scope).nodes.values()].filter((n) => n.kind === 'zone').map((n) => [n.alias, session.refOf(n.key)]));
        return list(s, parts, (c) => ({ zoneRef: zones.get(zoneOf.get(c)!)! }), [...(parts.some((p) => p.items.some((r) => r.hidden)) ? ['path-not-shown'] : []), ...(scope.zones.some((z) => z.account === s.on.account && owners.get(z.alias) !== 'assigned') ? ['zone-not-confirmed'] : [])]);
      });
      case 'pages': return page(async () => list(s, [await readPagesDeployments(s, scope.environment)]));
      case 'sourceDigest': {
        const { found, coverage } = await readSource(s);
        if (!found) return { data: {}, observedAt: [], warnings: codesOf(coverage), failure: failureOf(coverage) ?? { status: 'failed', code: 'PROVIDER' } };
        const known = artifacts(s.on.alias);
        const match = known.find((a) => a.digest === found.digest);
        return { data: { ...found, comparison: match ? 'match' : known.length ? 'differs' : 'no-reference', ...(match ? { commit: match.commit } : {}) } as unknown as JsonObject, observedAt: timesOf(coverage), warnings: codesOf(coverage) };
      }
      default: throw unavailable();
    }
  };
  return { call: (tool, input, signal) => session.call(tool, input, { 'worker.inspect': inspect }, signal) };
}
