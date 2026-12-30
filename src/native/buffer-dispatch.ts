/** Opt-in selection for an explicit group of read-only questions. The service route remains the default. */
import { Refusal } from '../core/refusal.ts';
import type { HeldCapability, Scope } from './buffer-session.ts';

export type TransferPath = 'direct' | 'held' | 'batch';
type ReusedPath = Exclude<TransferPath, 'direct'>;
export const MAX_BATCH_ITEMS = 100;
export const MAX_BATCH_BYTES = 128 * 2 ** 20;

export interface TransferEvidence {
  readonly count: number;
  readonly p95: number | null;
  readonly directP95: number | null;
  readonly pairedMedianRatio: number | null;
  readonly wrongAnswers: number;
}

export interface TransferLimits {
  readonly singleP95Ratio: number;
  readonly minExecutionSavings: number;
  readonly wrongAnswers: number;
}

export function passesTransferGate(
  evidence: TransferEvidence,
  { singleP95Ratio, minExecutionSavings, wrongAnswers }: TransferLimits,
): boolean {
  const { count, p95, directP95, pairedMedianRatio } = evidence;
  const positive = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(evidence.wrongAnswers)
    || evidence.wrongAnswers < 0 || evidence.wrongAnswers > wrongAnswers || !positive(p95) || !positive(directP95)) return false;
  return count === 1 ? p95 <= directP95 * singleP95Ratio
    : positive(pairedMedianRatio) && pairedMedianRatio <= 1 - minExecutionSavings;
}

export interface TransferObservation extends TransferEvidence {
  readonly path: ReusedPath;
  readonly medianMs: number;
  readonly directMedianMs: number;
}

/** Choose on development data; the independent replay can veto that choice. */
export function chooseMeasuredPath(
  development: readonly TransferObservation[],
  verification: readonly TransferObservation[],
  count: number,
  limits: TransferLimits,
): TransferPath {
  const best = development.filter((o) => o.count === count && (count > 1 || o.path === 'held')
    && Number.isFinite(o.medianMs) && Number.isFinite(o.directMedianMs)
    && o.medianMs > 0 && o.medianMs < o.directMedianMs
    && passesTransferGate(o, limits)).sort((a, b) => a.medianMs - b.medianMs || a.path.localeCompare(b.path))[0];
  const replay = best && verification.find((o) => o.path === best.path && o.count === count);
  return replay && passesTransferGate(replay, limits) ? replay.path : 'direct';
}

export interface ReadOnlyQuery<Q> {
  readonly scope: Scope;
  readonly epoch: number;
  readonly capability: HeldCapability;
  readonly geometrySha256: string;
  readonly geometryBytes: number;
  readonly questionBytes: number;
  readonly deadlineMs: number;
  readonly signal?: AbortSignal;
  readonly input: Q;
}
export interface DispatchOptions<Q, R> {
  readonly now: () => number;
  readonly authorize: (query: ReadOnlyQuery<Q>) => number | null;
  /** A caller's reviewed policy, scoped to this capability, input and explicit group size. */
  readonly approved?: (query: ReadOnlyQuery<Q>, count: number) => ReusedPath | undefined;
  /** The existing local execution boundary. It receives the earliest item deadline. */
  readonly execute: (path: TransferPath, queries: readonly ReadOnlyQuery<Q>[], deadlineMs: number) => Promise<readonly R[]>;
}

export interface ReviewedTransfer {
  readonly workload: string;
  readonly size: number;
  readonly capability: HeldCapability;
  readonly count: number;
  readonly path: ReusedPath;
}

/** Use exact classes supplied by the existing caller after it has checked the geometry and question kind. */
export function measuredApproval<Q>(
  reviewed: readonly ReviewedTransfer[],
  classify: (query: ReadOnlyQuery<Q>) => Pick<ReviewedTransfer, 'workload' | 'size'> | undefined,
): NonNullable<DispatchOptions<Q, unknown>['approved']> {
  const key = (workload: string, size: number, capability: HeldCapability, count: number) => JSON.stringify([workload, size, capability, count]);
  const paths = new Map(reviewed.map((r) => [key(r.workload, r.size, r.capability, r.count), r.path]));
  return (query, count) => {
    const kind = classify(query);
    return kind ? paths.get(key(kind.workload, kind.size, query.capability, count)) : undefined;
  };
}

const id = <Q>({ scope, epoch, capability, geometrySha256, geometryBytes }: ReadOnlyQuery<Q>): string =>
  JSON.stringify([scope.accountId, scope.projectId, scope.scene.sceneId, scope.scene.baseRevision,
    scope.scene.snapshotSha256, scope.purpose, epoch, capability, geometrySha256, geometryBytes]);

/** Returns one result per input. Revoked or cancelled items have no published value. */
export async function dispatchReadOnly<Q, R>(
  incoming: readonly ReadOnlyQuery<Q>[],
  options: DispatchOptions<Q, R>,
): Promise<PromiseSettledResult<R>[]> {
  if (incoming.length > MAX_BATCH_ITEMS) throw new Refusal('LIMIT_EXCEEDED', 'too many questions in one group');
  // Keep the submitted binding while the operation awaits. The caller owns immutable query payloads.
  const queries = incoming.map((q) => Object.freeze({
    ...q, scope: Object.freeze({ ...q.scope, scene: Object.freeze({ ...q.scope.scene }) }),
  }));
  const results: PromiseSettledResult<R>[] = new Array(queries.length);
  const ready: number[] = [];
  const allowed = (q: ReadOnlyQuery<Q>): void => {
    q.signal?.throwIfAborted();
    if (!Number.isFinite(q.deadlineMs) || q.deadlineMs <= options.now()) throw new Refusal('DEADLINE_EXCEEDED', 'the question has expired');
    if (!Number.isSafeInteger(q.epoch) || q.epoch < 0 || options.authorize(q) !== q.epoch) {
      throw new Refusal('NOT_AUTHORIZED', 'the current rights do not permit this answer');
    }
    const size = [q.geometryBytes, q.questionBytes];
    if (!/^[a-f0-9]{64}$/.test(q.geometrySha256) || size.some((n) => !Number.isSafeInteger(n) || n < 0)) {
      throw new Refusal('MALFORMED_INPUT', 'the question has no bounded geometry identity');
    }
  };
  for (const [i, q] of queries.entries()) {
    try { allowed(q); ready.push(i); }
    catch (reason) { results[i] = { status: 'rejected', reason }; }
  }
  if (!ready.length) return results;

  const first = queries[ready[0]!]!;
  const same = ready.length === queries.length && ready.every((i) => id(queries[i]!) === id(first));
  const size = ready.reduce((sum, i) => sum + queries[i]!.questionBytes, first.geometryBytes);
  const approved = same && size <= MAX_BATCH_BYTES ? options.approved?.(first, ready.length) : undefined;
  const canBatch = ready.length > 1 && !first.capability.startsWith('mesh.');
  const path = approved && (approved !== 'batch' || canBatch)
    && ready.slice(1).every((i) => options.approved?.(queries[i]!, ready.length) === approved) ? approved : 'direct';
  const execute = async (how: TransferPath, indices: readonly number[]) => {
    const live: number[] = [];
    for (const i of indices) {
      try { allowed(queries[i]!); live.push(i); }
      catch (reason) { results[i] = { status: 'rejected', reason }; }
    }
    if (!live.length) return;
    const batch = live.map((i) => queries[i]!);
    try {
      const mode = live.length === indices.length ? how : 'direct';
      if (mode === 'direct' && batch.length > 1) {
        for (const i of live) await execute('direct', [i]);
        return;
      }
      const values = await options.execute(mode, batch, Math.min(...batch.map((q) => q.deadlineMs)));
      if (values.length !== batch.length) throw new Refusal('WORKER_PROTOCOL', 'the answer count differs from the question count');
      for (const [offset, i] of live.entries()) {
        try {
          allowed(queries[i]!);
          results[i] = { status: 'fulfilled', value: values[offset]! };
        } catch (reason) {
          results[i] = { status: 'rejected', reason };
        }
      }
    } catch (reason) {
      for (const i of live) results[i] = { status: 'rejected', reason };
    }
  };
  if (path === 'direct') for (const i of ready) await execute('direct', [i]);
  else await execute(path, ready);
  return results;
}
