// Lets the ledger of #84 keep the audit trail of a deployment. Only the part
// that is used is named here, so this file needs nothing from that issue.
import { Refusal } from '../../../core/refusal.ts';
import { type Catalog, operationId } from '../catalog/runtime.ts';
import type { DeploymentPorts } from './compose.ts';

export interface LedgerPort {
  readonly project: string;
  readonly environment: string;
  recordDecision(input: { readonly decision: 'read' | 'deny'; readonly reason?: string | null; readonly facts: { readonly actor: string; readonly operation: string; readonly policyRevision: string; readonly inputDigest: string; readonly receiptRef: string } }): Promise<string>;
  finalize(auditId: string, completion: { readonly status: 'succeeded' | 'failed'; readonly reason?: string | null; readonly resultDigest?: string | null; readonly providerRequestId?: string | null }): Promise<void>;
}

/**
 * The ledger makes its own ids. The one that the caller sees is the `receiptRef`.
 * It takes reads and refusals. A write has to be reserved in the ledger by the
 * policy engine (#83), so one that comes this way stops here, before it is sent.
 */
export function ledgerAudit(ledger: LedgerPort, catalog: Catalog): DeploymentPorts['audit'] {
  const reads = new Set(catalog.operations.filter((o) => o.effect === 'read').map(operationId)), entries = new Map<string, string | null>();
  return {
    async begin(i) {
      if (i.tenant !== ledger.project || i.environment !== ledger.environment) throw new Refusal('WRONG_LEDGER', 'the ledger belongs to another project or environment');
      if (i.refused === undefined && !reads.has(i.operation)) throw new Refusal('NOT_RESERVED', 'a write needs a reservation in the ledger');
      const id = await ledger.recordDecision({
        decision: i.refused === undefined ? 'read' : 'deny', ...(i.refused === undefined ? {} : { reason: 'OTHER' }),
        facts: { actor: i.subject === 'unknown' ? 'broker:unknown-caller' : i.subject, operation: i.operation === 'unknown' ? 'unregistered' : i.operation, policyRevision: i.policyRevision, inputDigest: i.inputDigest, receiptRef: i.auditId },
      });
      entries.set(i.auditId, i.refused === undefined ? id : null);
    },
    async end(auditId, o) {
      const id = entries.get(auditId);
      if (id === undefined) throw new Refusal('NOT_RESERVED', 'nothing began under this id');
      entries.delete(auditId);
      if (id === null) return;
      // The ledger has no word for a part of an answer. A reason next to `succeeded` stands for it.
      const good = o.status === 'ok' || o.status === 'partial';
      await ledger.finalize(id, { status: good ? 'succeeded' : 'failed', ...(o.status === 'ok' ? {} : { reason: good ? 'OTHER' : 'READ_FAILED' }), resultDigest: o.resultDigest, providerRequestId: o.attempts.at(-1)?.providerRequestId ?? null });
    },
  };
}
