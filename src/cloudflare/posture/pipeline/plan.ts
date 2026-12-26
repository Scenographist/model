// What one run asks, in order. Only reads, and only about assigned resources.
import type { Catalog, ResourceKind } from '../../architecture/catalog/index.ts';
import { SERIES } from '../../signals/analytics/operations.ts';

export type Stage = 'discovery' | 'configuration' | 'telemetry';
export interface Step { readonly stage: Stage; readonly tool: string; /** The word that picks the variant, such as a view. */ readonly by: string; readonly variant: string; /** Kind of the target. */ readonly on: ResourceKind }

const inspect = (tool: string, on: ResourceKind, ...views: string[]): Step[] => views.map((variant) => ({ stage: 'configuration', tool, by: 'view', variant, on }));
export const CONFIGURATION: readonly Step[] = Object.freeze([
  ...inspect('worker.inspect', 'worker', 'settings', 'exposure', 'routes', 'versions', 'deployments'), ...inspect('worker.inspect', 'pages-project', 'pages'),
  ...['d1', 'r2', 'kv', 'queue', 'durable-object'].flatMap((kind) => inspect('state.inspect', kind as ResourceKind, 'metadata')), ...inspect('state.inspect', 'queue', 'consumers'), ...inspect('state.inspect', 'd1', 'migrations'), ...inspect('state.inspect', 'r2', 'publicAccess'),
  ...inspect('controls.inspect', 'zone', 'dns', 'tls', 'waf', 'apiShield'), ...inspect('controls.inspect', 'account', 'access'),
]);
/** The CPU series is left out: its provider does not state the unit. */
export const TELEMETRY: readonly Step[] = Object.freeze((['requests', 'errors', 'error-rate', 'http-status', 'security-events', 'queue-backlog'] as const).map((variant) => ({ stage: 'telemetry' as const, tool: 'metrics.query', by: 'series', variant, on: SERIES[variant].target })));
/** One listing for each kind that the catalogue can list. */
export const discovery = (catalog: Catalog): readonly Step[] => catalog.operations.filter((o) => o.tool === 'inventory.list').map((o) => ({ stage: 'discovery', tool: o.tool, by: 'kind', variant: o.variant, on: 'project' }));
/** Tools that a run names but never calls. An investigation asks for these, with its own approval. */
export const NAMED_ONLY = Object.freeze(['logs.query', 'health.inspect', 'usage.inspect']);
