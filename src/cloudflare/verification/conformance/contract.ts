/**
 * What the suite needs from the code under test, and what it reports.
 * `Broker.call` is the BrokerPort of #72. The rest is test control that a
 * broker's own tests must have anyway: sessions, handles and a fake approver.
 */
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import type { Environment, Simulator, Tenant } from '../simulator/index.ts';

/** The fields of an OperationSpec (#73) that the suite reads. */
export interface Spec {
  readonly tool: string;
  readonly variant: string;
  readonly discriminator: string | null;
  readonly exposure: 'tool' | 'internal';
  readonly uses: readonly string[];
  readonly inputSchema: Schema;
  readonly outputSchema: Schema;
  readonly projection: { readonly collection: string | null; readonly fields: readonly { readonly from: string; readonly to: string; readonly transform: string }[]; readonly supplied: readonly string[] };
  readonly provider: { readonly kind: 'local' | 'journal' } | { readonly kind: 'rest'; readonly method: string; readonly path: string; readonly params: Readonly<Record<string, string>>; readonly query: Readonly<Record<string, { readonly fixed: string } | { readonly from: string }>> } | { readonly kind: 'graphql'; readonly documentId: string; readonly documentSha256: string };
  readonly permissions: { readonly auth?: string; readonly candidates: readonly { readonly group: string; readonly scope: string }[]; readonly evidence: { readonly kind: string } | null };
  readonly scope: { readonly targets: readonly string[] };
  readonly effect: 'none' | 'read' | 'write' | 'delete';
  readonly risk: Readonly<Record<Environment, string>>;
  readonly approval: Readonly<Record<Environment, string>>;
  readonly paging: { readonly codec: string; readonly maxPages: number; readonly pageSize: number; readonly stableId: string } | null;
  readonly budget: { readonly deadlineMs: number; readonly calls: number };
  readonly feature: { readonly state: string };
  readonly source: { readonly sha256: string };
}
export const operationOf = (s: Pick<Spec, 'tool' | 'variant'>): string => `${s.tool}/${s.variant}`;

export interface Envelope { readonly tool: string; readonly input: JsonObject }
export interface Who { readonly tenant: Tenant; readonly environment: Environment; readonly subject: string }
export interface Broker {
  /** Null when the operation can be tested, else why it cannot be yet. The suite reports that as blocked. */
  blocked(operation: string): string | null;
  open(who: Who): unknown;
  /** The handle that this session would get for a resource, or null when it may not have one. */
  handle(session: unknown, resource: { readonly kind: string; readonly id: string }): string | null;
  /** The resource behind a handle that the broker gave out. The suite uses it to check answers. */
  reveal(handle: string): string | null;
  /** An independent approver says yes to exactly this call. */
  approve(session: unknown, envelope: Envelope, options: { readonly validMs: number }): void | Promise<void>;
  /** How long an approval lasts, when the broker decides that itself and not `validMs`. */
  readonly approvalMs?: number;
  call(envelope: Envelope, session: unknown, signal: AbortSignal): Promise<unknown>;
  audit(): readonly unknown[];
  /** From now on audit records cannot be saved. */
  breakAudit(): void;
}
/** It gets the provider and the registry. It never gets the expectations. */
export type BrokerFactory = (given: { readonly sim: Simulator; readonly specs: readonly Spec[] }) => Broker;

export type Outcome = 'tested' | 'blocked' | 'skipped' | 'failed';
export interface Row { readonly operation: string; readonly risk: string; readonly profile: string; readonly providerDigest: string; readonly check: string; readonly outcome: Outcome; readonly detail: string | null }
export interface Report {
  readonly schema: 'sceno.model.cf-conformance-report/v1';
  readonly subject: string;
  /** All evidence here comes from the simulator. */
  readonly evidence: 'simulated';
  readonly registryDigest: string;
  readonly expectationsDigest: string;
  readonly reviewed: boolean;
  readonly totals: Readonly<Record<Outcome, number>>;
  /** Some checks or profiles were left out, so it cannot pass. */
  readonly restricted: boolean;
  readonly verdict: 'pass' | 'incomplete' | 'fail';
  readonly rows: readonly Row[];
  /** Covers everything above. The order of the cases does not change it. */
  readonly digest: string;
}
