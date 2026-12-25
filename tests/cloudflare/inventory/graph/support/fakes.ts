// Test doubles for the prerequisites that are not published yet (#75, #82, #83,
// #84). They are not a simulator of Cloudflare: a test says what is answered.
import { ManualClock } from '../../../../../src/core/clock.ts';
import type {
  AssignedResource, AssignedScope, AuditEvent, CollectorPorts, Decision, Params, ResolvedScope, TransportResult, TrustedSession,
} from '../../../../../src/cloudflare/inventory/graph/index.ts';

/** Synthetic provider identities: recognisable, and never real. */
export const hex = (n: number, length = 32): string => n.toString(16).padStart(length, '0');
export const uuid = (n: number): string => `00000000-0000-4000-8000-${hex(n, 12)}`;

export const ACCOUNT = hex(0xa1);
export const ZONE = hex(0x21);
export const ALL_READS = ['Account Settings Read', 'Zone Read', 'Workers Scripts Read', 'Workers Metadata Read-Only'];
export const INVENTORY_OPS = ['account', 'zone', 'worker'].flatMap((k) => [`inventory.list/${k}`, `inventory.search/${k}`, `inventory.read-${k}/default`]).concat('inventory.get/default', 'inventory.zone/default');

export function scopeOf(more: Partial<AssignedScope> = {}): AssignedScope {
  return {
    project: 'stage', environment: 'preview', policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: Number.MAX_SAFE_INTEGER,
    accounts: [{ alias: 'main', accountId: ACCOUNT, grants: ALL_READS }],
    zones: [{ alias: 'site', zoneId: ZONE, account: 'main', grants: ['Zone Read'] }],
    resources: [], allowedOps: INVENTORY_OPS, ...more,
  };
}
export const worker = (name: string, more: Partial<AssignedResource> = {}): AssignedResource => ({ alias: name, kind: 'worker', account: 'main', providerId: name, ...more });

export interface Attempt { readonly operation: string; readonly scope: ResolvedScope; readonly params: Params; readonly next: string | undefined }
export type Script = (attempt: Attempt, signal: AbortSignal) => TransportResult | Promise<TransportResult>;

export const page = (result: unknown, next: string | null = null): TransportResult => ({ ok: true, result, next, requestId: 'req-1' });
export const failure = (code: Extract<TransportResult, { ok: false }>['code']): TransportResult => ({ ok: false, code, requestId: 'req-1' });

export interface World {
  readonly ports: CollectorPorts & { readonly clock: ManualClock };
  /** Every call that reached the transport, in order. */
  readonly attempts: Attempt[];
  readonly audit: AuditEvent[];
  scope: AssignedScope | null;
  decision: (operation: string, risk: string) => Decision;
  auditWorks: boolean;
  answer: Script;
}

export function world(scope: AssignedScope = scopeOf(), more: Partial<TrustedSession> = {}): World {
  const attempts: Attempt[] = [];
  const audit: AuditEvent[] = [];
  const w: World = {
    attempts, audit, scope, auditWorks: true, decision: (_o, risk) => (risk === 'R' ? 'read' : 'needsGrant'), answer: () => page([]),
    ports: {
      clock: new ManualClock(),
      session: { subject: 'agent-1', project: scope.project, environment: scope.environment, expiresAt: Number.MAX_SAFE_INTEGER, ...more },
      scopes: { current: () => w.scope },
      policy: { authorize: (_s, _r, { operationId, risk }) => w.decision(operationId, risk) },
      audit: { record: (e) => { if (!w.auditWorks) return null; audit.push(e); return `ref_audit-${String(audit.length).padStart(16, '0')}`; } },
      transport: {
        request: async (operation, target, params, signal, next) => {
          const attempt = { operation, scope: target, params, next };
          attempts.push(attempt);
          return w.answer(attempt, signal);
        },
      },
    },
  };
  return w;
}

export const REF_KEY = new Uint8Array(32).fill(7);
/** Predictable handles. Only for tests. */
export const counter = (prefix = 'c'): (() => string) => { let n = 0; return () => `${prefix}${String(++n).padStart(20, '0')}`; };
export const REQUEST_ID = '00000000-0000-4000-8000-0000000000aa';
