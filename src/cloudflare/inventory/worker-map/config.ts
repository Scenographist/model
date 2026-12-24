// What the product's Wrangler files declare for one environment.
//
// A named environment does not inherit bindings. A binding that only the root
// section has is therefore missing in preview and production, and this says so
// instead of filling it in. The rules follow Wrangler's own validation, in
// packages/workers-utils/src/config/validation.ts of cloudflare/workers-sdk:
// compatibility_date, triggers and assets are inheritable; ai, unsafe,
// version_metadata, vars, services and every storage binding are not.
import { Refusal } from '../../../core/refusal.ts';
import type { Environment, ResourceKind } from '../../architecture/catalog/index.ts';
import type { DeclaredEdge, DeclaredNode, Declaration } from '../graph/index.ts';
import { parseToml, type Toml, type TomlTable } from './toml.ts';

/** Binding types as the provider's settings name them. */
export type BindingType =
  | 'ai' | 'assets' | 'd1' | 'durable_object_namespace' | 'kv_namespace' | 'queue' | 'r2_bucket' | 'ratelimit' | 'service' | 'vectorize' | 'version_metadata' | 'workflow';
export interface DeclaredTarget { readonly kind: ResourceKind; readonly name: string }
export interface DeclaredBinding { readonly name: string; readonly type: BindingType; readonly target: DeclaredTarget | null }
export interface DeclaredConsumer { readonly queue: string; readonly deadLetter: string | null; readonly maxRetries: number | null }

export interface WorkerConfig {
  readonly environment: Environment;
  /** The section it was read from. Development is the root section. */
  readonly section: string;
  readonly name: string;
  readonly compatibilityDate: string | null;
  readonly crons: readonly string[];
  readonly bindings: readonly DeclaredBinding[];
  readonly consumers: readonly DeclaredConsumer[];
  /** Bindings of the root section that this environment does not have. */
  readonly notInherited: readonly DeclaredBinding[];
  /** Bindings whose resource id is still a placeholder, so nothing was provisioned from this file. */
  readonly placeholders: readonly string[];
}

export interface PagesConfig {
  readonly environment: 'preview' | 'production';
  readonly project: string;
  readonly compatibilityDate: string | null;
  readonly services: readonly { readonly binding: string; readonly service: string }[];
}

const bad = (what: string): never => { throw new Refusal('INVALID_CONFIG', what); };
const isTable = (v: Toml | undefined): v is TomlTable => typeof v === 'object' && !Array.isArray(v);
const sub = (t: TomlTable, key: string): TomlTable => {
  const v = Object.hasOwn(t, key) ? t[key] : undefined;
  return v === undefined ? {} : isTable(v) ? v : bad(`${key} must be a table`);
};
const rows = (t: TomlTable, key: string): readonly TomlTable[] => {
  const v = Object.hasOwn(t, key) ? t[key] : undefined;
  if (v === undefined) return [];
  return Array.isArray(v) && v.every(isTable) ? (v as readonly TomlTable[]) : bad(`${key} must be a list of tables`);
};
const word = (t: TomlTable, key: string): string => {
  const v = Object.hasOwn(t, key) ? t[key] : undefined;
  return typeof v === 'string' && /^[\x21-\x7e]{1,255}$/.test(v) ? v : bad(`${key} must be a short name`);
};
const optional = (t: TomlTable, key: string): string | null => (Object.hasOwn(t, key) ? word(t, key) : null);
/** Wrangler's templates use an id of zeros until a resource exists. */
const isPlaceholder = (id: string | null): boolean => id !== null && /^[0-]+$/.test(id);

/** Every binding in one section, without looking at any other. */
function bindingsOf(section: TomlTable, inherited: TomlTable): { bindings: DeclaredBinding[]; placeholders: string[] } {
  const bindings: DeclaredBinding[] = [];
  const placeholders: string[] = [];
  const add = (name: string, type: BindingType, target: DeclaredTarget | null, id: string | null = null): void => {
    if (bindings.some((b) => b.name === name)) bad('two bindings have one name');
    bindings.push({ name, type, target });
    if (isPlaceholder(id)) placeholders.push(name);
  };
  for (const r of rows(section, 'd1_databases')) add(word(r, 'binding'), 'd1', { kind: 'd1', name: word(r, 'database_name') }, optional(r, 'database_id'));
  for (const r of rows(section, 'r2_buckets')) add(word(r, 'binding'), 'r2_bucket', { kind: 'r2', name: word(r, 'bucket_name') });
  // The file gives a namespace no name of its own, so the binding's stands for it.
  for (const r of rows(section, 'kv_namespaces')) add(word(r, 'binding'), 'kv_namespace', { kind: 'kv', name: word(r, 'binding') }, optional(r, 'id'));
  for (const r of rows(sub(section, 'queues'), 'producers')) add(word(r, 'binding'), 'queue', { kind: 'queue', name: word(r, 'queue') });
  for (const r of rows(sub(section, 'durable_objects'), 'bindings')) {
    const script = optional(r, 'script_name');
    add(word(r, 'name'), 'durable_object_namespace', { kind: 'durable-object', name: `${script === null ? '' : `${script}/`}${word(r, 'class_name')}` });
  }
  for (const r of rows(section, 'services')) add(word(r, 'binding'), 'service', { kind: 'worker', name: word(r, 'service') });
  for (const r of rows(section, 'vectorize')) add(word(r, 'binding'), 'vectorize', { kind: 'vectorize', name: word(r, 'index_name') });
  for (const r of rows(section, 'workflows')) add(word(r, 'binding'), 'workflow', { kind: 'workflow', name: word(r, 'name') });
  for (const r of rows(sub(section, 'unsafe'), 'bindings')) if (word(r, 'type') === 'ratelimit') add(word(r, 'name'), 'ratelimit', null);
  for (const r of rows(section, 'ratelimits')) add(word(r, 'name'), 'ratelimit', null);
  if (Object.hasOwn(section, 'ai')) add(word(sub(section, 'ai'), 'binding'), 'ai', null);
  if (Object.hasOwn(section, 'version_metadata')) add(word(sub(section, 'version_metadata'), 'binding'), 'version_metadata', null);
  const assets = optional(sub(inherited, 'assets'), 'binding');
  if (assets !== null) add(assets, 'assets', null);
  return { bindings, placeholders };
}

const environments = (root: TomlTable): TomlTable => sub(root, 'env');

/** The Worker of one environment. Development is the root section, which `wrangler dev` uses. */
export function workerConfig(source: string, environment: Environment): WorkerConfig {
  const root = parseToml(source);
  const named = environment === 'development' ? null : environment;
  if (named !== null && !Object.hasOwn(environments(root), named)) throw new Refusal('UNDECLARED_ENVIRONMENT', 'the configuration has no section for this environment');
  const section = named === null ? root : sub(environments(root), named);
  const inherit = (key: string): TomlTable => (Object.hasOwn(section, key) ? section : root);
  const { bindings, placeholders } = bindingsOf(section, inherit('assets'));
  const crons = sub(inherit('triggers'), 'triggers')['crons'] ?? [];
  if (!Array.isArray(crons) || !crons.every((c) => typeof c === 'string' && /^[0-9A-Za-z*/,\- #]{1,64}$/.test(c))) bad('crons must be a list of cron expressions');
  return {
    environment, section: named === null ? 'root' : `env.${named}`,
    name: named === null || Object.hasOwn(section, 'name') ? word(section, 'name') : `${word(root, 'name')}-${named}`,
    compatibilityDate: optional(inherit('compatibility_date'), 'compatibility_date'), crons: [...(crons as readonly string[])].sort(), bindings, placeholders,
    consumers: rows(sub(section, 'queues'), 'consumers').map((r) => ({
      queue: word(r, 'queue'), deadLetter: optional(r, 'dead_letter_queue'), maxRetries: typeof r['max_retries'] === 'number' ? r['max_retries'] : null,
    })),
    notInherited: named === null ? [] : bindingsOf(root, root).bindings.filter((b) => !bindings.some((own) => own.name === b.name)),
  };
}

/**
 * The Pages project for one kind of deployment. Unlike a Worker, one file
 * without a section for an environment applies to production and to preview.
 */
export function pagesConfig(source: string, environment: 'preview' | 'production'): PagesConfig {
  const root = parseToml(source);
  const section = Object.hasOwn(environments(root), environment) ? sub(environments(root), environment) : root;
  const date = Object.hasOwn(section, 'compatibility_date') ? section : root;
  return {
    environment, project: word(root, 'name'), compatibilityDate: optional(date, 'compatibility_date'),
    services: rows(section, 'services').map((r) => ({ binding: word(r, 'binding'), service: word(r, 'service') })),
  };
}

/** The declaration that the graph compares with what was read. */
export function declarationOf(revision: string, worker: WorkerConfig, pages: PagesConfig | null): Declaration {
  const nodes = new Map<string, DeclaredNode>();
  const edges: DeclaredEdge[] = [];
  const node = (kind: ResourceKind, name: string, facts: DeclaredNode['facts'] = {}): DeclaredTarget => {
    const id = `${kind} ${name}`;
    if (!nodes.has(id)) nodes.set(id, { kind, name, facts });
    return { kind, name };
  };
  const date = (d: string | null): DeclaredNode['facts'] => (d === null ? {} : { compatibilityDate: d });
  const api = node('worker', worker.name, date(worker.compatibilityDate));
  for (const { name: label, type, target } of worker.bindings) {
    if (target) edges.push({ kind: type === 'queue' ? 'produces' : type === 'service' ? 'dependsOn' : 'binds', from: api, to: node(target.kind, target.name), label });
  }
  for (const { queue, deadLetter } of worker.consumers) {
    edges.push({ kind: 'consumes', from: api, to: node('queue', queue) });
    if (deadLetter !== null) edges.push({ kind: 'dependsOn', from: node('queue', queue), to: node('queue', deadLetter), label: 'dead-letter' });
  }
  if (pages) {
    const front = node('pages-project', pages.project, date(pages.compatibilityDate));
    for (const { binding: label, service } of pages.services) edges.push({ kind: 'dependsOn', from: front, to: node('worker', service), label });
  }
  return { revision, nodes: [...nodes.values()], edges };
}

export const CONFIG_FINDINGS = ['not-inherited', 'placeholder-id', 'other-environment'] as const;
export interface ConfigFinding { readonly code: (typeof CONFIG_FINDINGS)[number]; readonly binding: string }
/** What is wrong, or easy to misread, before anything is read from the provider. */
export function configFindings(worker: WorkerConfig, pages: PagesConfig | null): readonly ConfigFinding[] {
  return [
    ...worker.notInherited.map((b) => ({ code: 'not-inherited' as const, binding: b.name })),
    ...worker.placeholders.map((binding) => ({ code: 'placeholder-id' as const, binding })),
    // The frontend of this environment would call the Worker of another.
    ...(pages?.services ?? []).filter((s) => s.service !== worker.name).map((s) => ({ code: 'other-environment' as const, binding: s.binding })),
  ];
}
