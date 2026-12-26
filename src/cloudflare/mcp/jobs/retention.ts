/**
 * Lets old records go from the queue of #100 and the ledger of #84 together. Each keeps
 * what is open in itself. But an open job also needs its decisions in the ledger: without
 * them nobody can prove later that it was never sent. And a change that is still unknown
 * in the ledger needs its job, whatever the queue says about it.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { Ledger } from '../../identity/audit/index.ts';
import type { JobJournal, Retired } from './journal.ts';

export interface RetiredBoth { readonly jobs: Retired; /** Records that left the ledger. */ readonly records: number; /** The first record that stays only because a job in the queue names it, or null. */ readonly heldRecord: string | null }

/** Both refuse a time in the last 30 days. Export the ledger first: what goes is gone. */
export async function retireBoth({ queue, ledger, clock }: { readonly queue: JobJournal; readonly ledger: Ledger; readonly clock: Clock }, before: number): Promise<RetiredBoth> {
  const unknown = new Set(ledger.unresolved().map((e) => e.facts.planRefDigest));
  const jobs = await queue.retire(before, clock.now(), (r) => r.planRef !== null && unknown.has(digestJson(r.planRef)));
  // The ledger drops from the oldest on, so it has to stop at the first record that a job still names.
  const named = queue.auditRefs(), first = ledger.records.find((r) => named.has(r.auditId)), at = first ? Date.parse(first.timestamps.recordedAt) : Infinity;
  return { jobs, records: await ledger.retire(Math.min(before, at)), heldRecord: at < before ? first!.auditId : null };
}
