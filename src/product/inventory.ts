/**
 * One record per tracked path at one pinned revision.
 *
 * Imports, routes and test reach come from the product's own
 * `scenographist.repo-graph/v1` builder, run from the same revision. Files
 * outside that graph's roots get facts of their own and an explicit
 * "outside-graph-roots" unknown. Everything here is a static observation of
 * committed source. Runtime and deployed state are always "not-observed".
 */
import { posix } from "node:path";
import { canonical, compare, digestOf } from "./canonical.ts";
import { readDeployment, type Binding, type Workflow } from "./deployment.ts";
import { Refusal } from "./errors.ts";
import type { GitObjectReader } from "./git-objects.ts";
import { GRAPH_PACKAGES, productModules } from "./loader.ts";
import { jsonSchemaFacts, languageOf, pythonFacts, sqlFacts, tsFacts, type Declaration, type FileFacts, type Language, type RouteFact, type TsExtract, type UnknownFact } from "./source.ts";

export const INVENTORY_CONTRACT = "scenographist-model.product-inventory/v1";
export type Coverage =
  /** A test reaches the file through static imports. Not proof that a line ran. */
  | "static-test-link"
  /** The file was analysed and no test imports it, directly or not. */
  | "no-static-test-link"
  /** The question cannot be answered from static imports, for the reason given. */
  | "unknown"
  | "not-applicable";
export interface FileRecord {
  readonly path: string;
  readonly mode: string;
  readonly blob: string;
  readonly bytes: number | null;
  readonly subsystem: string;
  readonly role: string;
  readonly runtimeClass: string;
  readonly language: Language;
  /** "indexed": declarations read. "metadata-only": the content was never opened. */
  readonly content: "indexed" | "metadata-only";
  readonly interfaces: readonly Declaration[];
  readonly routes: readonly RouteFact[];
  /** Module specifiers exactly as written. */
  readonly specifiers: readonly string[];
  readonly dependencies: readonly string[];
  readonly packages: readonly string[];
  readonly dependents: number;
  readonly tests: readonly string[];
  readonly coverage: Coverage;
  readonly unknowns: readonly UnknownFact[];
}
export interface TestRecord { readonly file: string; readonly command: string; readonly inCi: boolean; readonly reaches: number }
export interface TraceStep { readonly step: string; readonly path: string; readonly line: number; readonly blob: string; readonly quote: string; readonly evidence: "static-source" }
export interface Inventory {
  readonly contract: typeof INVENTORY_CONTRACT;
  readonly commit: string;
  readonly tree: string;
  readonly graphDigest: string;
  /** Blob of the product graph builder that decided what counts as a declaration. */
  readonly graphBuilder: string;
  readonly evidence: { readonly source: "static-git-objects"; readonly runtime: "not-observed"; readonly deployed: "not-observed" };
  readonly files: readonly FileRecord[];
  readonly tests: readonly TestRecord[];
  readonly bindings: readonly Binding[];
  readonly workflows: readonly Workflow[];
  readonly migrations: readonly { path: string; blob: string; order: number }[];
  readonly trace: readonly TraceStep[];
  readonly unknowns: readonly (UnknownFact & { path: string })[];
  readonly digest: string;
}

/** The parts of scenographist.repo-graph/v1 this workspace reads. */
export interface RepoGraph {
  readonly contract: string;
  readonly commit: string;
  readonly tree: string;
  readonly roots: readonly { name: string; tree: string | null }[];
  readonly inputs: readonly { path: string; blob: string }[];
  readonly files: readonly { path: string; blob: string; bytes: number; language: string; test: boolean }[];
  readonly symbols: readonly { file: string; name: string; kind: string; exported: boolean; line: number }[];
  readonly imports: readonly { from: string; to: string; indexed: boolean }[];
  readonly packages: readonly { file: string; name: string }[];
  readonly routes: readonly (RouteFact & { file: string })[];
  readonly tests: readonly { file: string; command: string; inCi: boolean; covers: string[] }[];
  readonly unknowns: readonly (UnknownFact & { path: string })[];
  readonly digest: string;
}
export interface GraphModule {
  ENGINEERING_ROOTS: readonly string[];
  tsExtract: TsExtract;
  buildGraph(repo: string, commit: string, limits: undefined, roots: readonly string[]): RepoGraph;
  validateGraph(value: unknown): { ok: boolean; errors: string[] };
}
export const GRAPH_PATH = "scripts/intelligence/repo-graph.ts";
/** `toolchain` supplies the graph builder's source; by default the same revision that is being read. */
export async function productGraph(reader: GitObjectReader, toolchain: GitObjectReader = reader): Promise<{ module: GraphModule; graph: RepoGraph }> {
  const module = await productModules(toolchain, GRAPH_PACKAGES).load<GraphModule>(GRAPH_PATH);
  const graph = module.buildGraph(reader.repo, reader.commit, undefined, module.ENGINEERING_ROOTS);
  const checked = module.validateGraph(graph);
  if (!checked.ok) throw new Refusal("invalid-graph", checked.errors.slice(0, 3).join("; "));
  if (graph.commit !== reader.commit || graph.tree !== reader.tree) throw new Refusal("revision-mismatch", "the product graph describes another revision");
  return { module, graph };
}

const ASSET = /\.(png|webp|jpe?g|gif|ico|glb|gltf|ttf|woff2?|exr|spz|splat|ksplat|sog|ply|usdz|zip|step|stp|mp[34]|wav|pdf|mvr|gdtf|bin)$/i;
const isTest = (p: string) => /\.(test|spec|suite)\.[mc]?[tj]sx?$/.test(p) || /(^|\/)test_[^/]*\.py$/.test(p);

/** Classification by location only. It describes what a file is for, not whether it runs anywhere. */
export function classify(path: string): { subsystem: string; role: string; runtimeClass: string } {
  const top = path.includes("/") ? path.slice(0, path.indexOf("/")) : "root";
  const subsystem = top === "scripts" && path.startsWith("scripts/intelligence/") ? "scripts/intelligence" : top;
  const role =
    ASSET.test(path) || top === "attached_assets" ? "asset"
    : isTest(path) ? "test"
    : /(^|\/)(fixtures?|testing)\//.test(path) || top === "seeds" ? "fixture"
    : /\.sql$/.test(path) && /(^|\/)migrations\//.test(path) ? "migration"
    : path.startsWith(".github/workflows/") ? "workflow"
    : /(^|\/)wrangler[^/]*\.toml$/.test(path) || top === "deployment" ? "deployment-config"
    : path.endsWith(".schema.json") ? "schema"
    : top === "policy" ? "policy"
    : /\.(md|txt)$/.test(path) || top === "docs" ? "documentation"
    : languageOf(path) !== "none" ? (/\.config\.[mc]?[tj]s$/.test(path) ? "configuration" : "source")
    : /\.(json|ya?ml|toml|lock)$|(^|\/)\.[^/]+$/.test(path) ? "configuration"
    : "other";
  const runtimeClass =
    role === "test" ? "test-only" : role === "asset" ? "asset" : role === "documentation" ? "documentation"
    : role === "fixture" ? "fixture-only" : role === "workflow" ? "ci"
    : role === "deployment-config" ? (/\.example\./.test(path) ? "example-config" : "declared-config")
    : top === "worker" ? "cloudflare-worker" : top === "intelligence-worker" ? "cloudflare-worker-separate"
    : top === "client" ? "browser" : top === "shared" ? "worker-and-browser-library"
    : top === "migrations" ? "d1-migration" : top === "native" ? "native-host" : top === "gpu" ? "gpu-host"
    : top === "server" ? "legacy-express-service" : top === "cloudflare-pages" ? "cloudflare-pages"
    : top === "scripts" || top === "script" || top === "evals" ? "developer-tooling"
    : "configuration";
  return { subsystem, role, runtimeClass };
}

/** The path one edit takes, from the editor to a receiving tool. Every step must be found at the pin. */
const TRACE: readonly { step: string; path: string; needle: string }[] = [
  { step: "editor posts an operation batch", path: "client/src/components/rehearsal/rehearsal-dock.tsx", needle: "fetch(`/api/scenes/${sceneId}/ops`" },
  { step: "worker mounts the scene API", path: "worker/index.ts", needle: 'app.route("/", sceneRoutes)' },
  { step: "service forwards to the scene's Durable Object", path: "worker/services/scene.ts", needle: "env.SCENE_GRAPH.idFromName(sceneId)" },
  { step: "SceneGraph refuses a stale base revision", path: "worker/durable/SceneGraph.ts", needle: "if (batch.baseRevision !== scene.revision)" },
  { step: "SceneGraph applies and validates the batch", path: "worker/durable/SceneGraph.ts", needle: "const violations = validateScene(next);" },
  { step: "scene and log are written to D1 together", path: "worker/durable/SceneGraph.ts", needle: "UPDATE scenes SET graph=?" },
  { step: "an export package is recorded", path: "worker/routes/exports.ts", needle: "INSERT INTO export_packages" },
  { step: "export messages are sent to the queue", path: "worker/services/export/dispatch.ts", needle: "env.GENERATION_QUEUE.sendBatch(" },
  { step: "the queue consumer handles export messages", path: "worker/queue.ts", needle: "await handleExportMessage(body, env)" },
  { step: "a receiver check verifies each delivered file's digest", path: "scripts/receiving/check_publication.py", needle: 'hashlib.sha256(data).hexdigest() != f["sha256"]' },
];
function buildTrace(reader: GitObjectReader, unknowns: (UnknownFact & { path: string })[]): TraceStep[] {
  return TRACE.flatMap(({ step, path, needle }) => {
    const entry = reader.entry(path);
    const lines = entry ? reader.text(path).split(/\r?\n/) : [];
    const at = lines.findIndex((l) => l.includes(needle));
    if (!entry || at < 0) {
      unknowns.push({ path, reason: "trace-step-missing", detail: step });
      return [];
    }
    return [{ step, path, line: at + 1, blob: entry.blob, quote: lines[at]!.trim(), evidence: "static-source" as const }];
  });
}

/** Unknowns that depend on a file's own bytes, so they are reused with its facts. */
const PER_FILE = new Set(["parse-error", "schema-unnamed", "python-unavailable", "dynamic-import", "not-utf8"]);

export interface BuildResult { readonly inventory: Inventory; readonly reused: number; readonly computed: number }

/**
 * Build the inventory. With `previous`, facts of files whose path and blob are
 * unchanged are reused; the result is byte-identical to a full build. The
 * product graph has no incremental entry point, so links are always rebuilt.
 */
export async function buildInventory(reader: GitObjectReader, previous?: Inventory, toolchain?: GitObjectReader): Promise<BuildResult> {
  if (previous) checkInventory(previous);
  const { module, graph } = await productGraph(reader, toolchain);
  const graphBuilder = (toolchain ?? reader).entry(GRAPH_PATH)!.blob;
  // Facts filtered by another builder may lack rows that this one lists.
  const usable = previous?.graphBuilder === graphBuilder ? previous : undefined;
  const reuse = new Map(usable?.files.map((f) => [`${f.path}\0${f.blob}`, f]) ?? []);
  const facts = new Map<string, FileFacts>();
  const python: { path: string; text: string }[] = [];
  let reused = 0;
  let computed = 0;
  const opened = reader.entries.filter((e) => e.type === "blob" && e.mode !== "120000" && classify(e.path).role !== "asset" && languageOf(e.path) !== "none" && (e.bytes ?? 0) <= 1_048_576);
  const fresh = opened.filter((e) => !reuse.has(`${e.path}\0${e.blob}`));
  reader.prefetch(fresh.map((e) => e.path));
  for (const e of opened) {
    const old = reuse.get(`${e.path}\0${e.blob}`);
    if (old) {
      reused++;
      facts.set(e.path, { declarations: old.interfaces, routes: old.routes, specifiers: old.specifiers, unknowns: old.unknowns.filter((u) => PER_FILE.has(u.reason)) });
      continue;
    }
    computed++;
    let text: string;
    try {
      text = reader.text(e.path);
    } catch (error) {
      if (!(error instanceof Refusal) || error.code !== "not-utf8") throw error;
      facts.set(e.path, { declarations: [], routes: [], specifiers: [], unknowns: [{ reason: "not-utf8", detail: "skipped" }] });
      continue;
    }
    const language = languageOf(e.path);
    if (language === "python") python.push({ path: e.path, text });
    else facts.set(e.path, language === "ts" ? tsFacts(e.path, text, module.tsExtract) : language === "sql" ? sqlFacts(text) : jsonSchemaFacts(text));
  }
  for (const [path, f] of pythonFacts(python)) facts.set(path, f);

  const inGraph = new Set(graph.files.map((f) => f.path));
  const listed = new Map<string, Set<string>>();
  for (const s of graph.symbols) { const rows = listed.get(s.file); const row = `${s.name}\0${s.kind}\0${s.line}`; if (rows) rows.add(row); else listed.set(s.file, new Set([row])); }
  for (const [path, f] of facts) {
    const language = languageOf(path);
    if (!inGraph.has(path) || (language !== "python" && language !== "sql")) continue;
    const rows = listed.get(path) ?? new Set<string>();
    const row = (d: Declaration) => `${d.name}\0${d.kind}\0${d.line}`;
    const described = new Set(f.declarations.map(row));
    facts.set(path, { ...f, declarations: f.declarations.filter((d) => d.kind === "method" || rows.has(row(d))) });
    for (const r of rows) if (!described.has(r)) throw new Refusal("extractor-mismatch", `${path}: the graph lists ${r.split("\0").join(" ")}, which was not found`, { path });
  }
  const push = (map: Map<string, string[]>, key: string, value: string) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
  const dependencies = new Map<string, string[]>();
  const packages = new Map<string, string[]>();
  for (const e of graph.imports) push(dependencies, e.from, e.to);
  for (const p of graph.packages) push(packages, p.file, p.name);
  const unknownsByPath = new Map<string, UnknownFact[]>();
  const note = (path: string, u: UnknownFact) => { const list = unknownsByPath.get(path); if (list) list.push(u); else unknownsByPath.set(path, [u]); };
  for (const { path, reason, detail } of graph.unknowns) note(path, { reason, detail });
  for (const e of opened) {
    if (inGraph.has(e.path)) {
      for (const u of facts.get(e.path)!.unknowns) if (!unknownsByPath.get(e.path)?.some((k) => k.reason === u.reason && k.detail === u.detail)) note(e.path, u);
      continue;
    }
    const f = facts.get(e.path)!;
    for (const u of f.unknowns) note(e.path, u);
    note(e.path, { reason: "outside-graph-roots", detail: "the product graph does not index this directory" });
    for (const spec of f.specifiers) {
      const target = languageOf(e.path) === "ts" ? resolveLocal(e.path, spec, reader) : null;
      if (target) push(dependencies, e.path, target);
      else push(packages, e.path, spec);
    }
  }
  const dependents = new Map<string, number>();
  for (const [from, list] of dependencies) for (const to of new Set(list)) if (to !== from) dependents.set(to, (dependents.get(to) ?? 0) + 1);
  const testsOf = new Map<string, string[]>();
  for (const t of graph.tests) for (const c of t.covers) push(testsOf, c, t.file);

  const sorted = (list: string[] | undefined) => [...new Set(list ?? [])].sort(compare);
  const files = reader.entries.map((e): FileRecord => {
    const where = classify(e.path);
    const f = facts.get(e.path);
    const tests = sorted(testsOf.get(e.path));
    const analysed = inGraph.has(e.path) && f !== undefined && languageOf(e.path) === "ts";
    const coverage: Coverage =
      where.role !== "source" && where.role !== "migration" ? "not-applicable"
      : tests.length ? "static-test-link"
      : analysed ? "no-static-test-link" : "unknown";
    const own = [...(unknownsByPath.get(e.path) ?? [])];
    if (coverage === "unknown") own.push({ reason: "coverage-unknown", detail: where.role === "migration" ? "SQL is reached at run time, not by import" : "static imports cannot show whether a test exercises this file" });
    return {
      path: e.path, mode: e.mode, blob: e.blob, bytes: e.bytes, ...where, language: languageOf(e.path),
      content: f ? "indexed" : "metadata-only",
      interfaces: f?.declarations ?? [], routes: f?.routes ?? [], specifiers: f?.specifiers ?? [],
      dependencies: sorted(dependencies.get(e.path)), packages: sorted(packages.get(e.path)),
      dependents: dependents.get(e.path) ?? 0, tests, coverage,
      unknowns: own.sort((a, b) => compare(a.reason, b.reason) || compare(a.detail, b.detail)),
    };
  }).sort((a, b) => compare(a.path, b.path));

  const { bindings, workflows, unread } = readDeployment(reader);
  const unknowns = files.flatMap((f) => f.unknowns.filter((u) => u.reason !== "coverage-unknown" && u.reason !== "outside-graph-roots").map((u) => ({ path: f.path, ...u })));
  for (const u of unread) unknowns.push({ path: u.file, reason: "toml-unread", detail: `line ${u.line}` });
  const trace = buildTrace(reader, unknowns);
  const body = {
    contract: INVENTORY_CONTRACT, commit: reader.commit, tree: reader.tree, graphDigest: graph.digest, graphBuilder,
    evidence: { source: "static-git-objects", runtime: "not-observed", deployed: "not-observed" },
    files,
    tests: graph.tests.map((t) => ({ file: t.file, command: t.command, inCi: t.inCi, reaches: t.covers.length })),
    bindings, workflows,
    migrations: files.filter((f) => f.role === "migration" && f.subsystem === "migrations").map((f, order) => ({ path: f.path, blob: f.blob, order })),
    trace, unknowns: unknowns.sort((a, b) => compare(a.path, b.path) || compare(a.reason, b.reason) || compare(a.detail, b.detail)),
  } as const;
  return { inventory: { ...body, digest: digestOf(body) }, reused, computed };
}

/** The tracked file a TypeScript import names, or null for a package or an untracked path. */
export function resolveLocal(from: string, specifier: string, reader: GitObjectReader): string | null {
  const alias = specifier.startsWith("@shared/") ? `shared/${specifier.slice(8)}` : specifier.startsWith("@/") ? `client/src/${specifier.slice(2)}` : null;
  if (!specifier.startsWith(".") && !alias && !reader.has(specifier)) return null;
  const base = posix.normalize(alias ?? (specifier.startsWith(".") ? posix.join(posix.dirname(from), specifier) : specifier));
  const stem = base.replace(/\.(js|jsx|mjs)$/, "");
  return [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${base}.mjs`, `${base}.js`, `${base}/index.ts`, `${base}/index.tsx`].find((p) => reader.has(p)) ?? null;
}

export function checkInventory(value: Inventory): void {
  const { digest, ...body } = value;
  if (value.contract !== INVENTORY_CONTRACT) throw new Refusal("invalid-inventory", `expected ${INVENTORY_CONTRACT}`);
  if (digestOf(body) !== digest) throw new Refusal("invalid-inventory", "the digest does not match the content");
}
export const serializeInventory = (inventory: Inventory): string => canonical(inventory) + "\n";

export function summarize(inventory: Inventory) {
  const count = (values: Iterable<string>) => Object.fromEntries([...[...values].reduce((m, v) => m.set(v, (m.get(v) ?? 0) + 1), new Map<string, number>())].sort(([a], [b]) => compare(a, b)));
  return {
    contract: inventory.contract, commit: inventory.commit, tree: inventory.tree, digest: inventory.digest, evidence: inventory.evidence,
    files: inventory.files.length,
    bySubsystem: count(inventory.files.map((f) => f.subsystem)), byRole: count(inventory.files.map((f) => f.role)),
    byRuntimeClass: count(inventory.files.map((f) => f.runtimeClass)), byCoverage: count(inventory.files.map((f) => f.coverage)),
    byContent: count(inventory.files.map((f) => f.content)),
    declarations: count(inventory.files.flatMap((f) => f.interfaces.map((d) => d.kind))),
    routes: inventory.files.reduce((n, f) => n + f.routes.length, 0),
    dependencyEdges: inventory.files.reduce((n, f) => n + f.dependencies.length, 0),
    tests: { files: inventory.tests.length, inCi: inventory.tests.filter((t) => t.inCi).length },
    bindings: count(inventory.bindings.map((b) => `${b.status}:${b.kind}`)), workflows: inventory.workflows.length, migrations: inventory.migrations.length,
    trace: inventory.trace.map(({ step, path, line }) => ({ step, path, line })),
    unknowns: count(inventory.unknowns.map((u) => u.reason)),
  };
}
