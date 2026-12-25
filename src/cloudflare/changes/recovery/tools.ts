// `release.promote` and `worker.rollback`, with the request and result of the
// catalogue. A change that Cloudflare took is not yet a healthy release, so the
// answer stays `pending` until the case is verified.
import type { Job, Result } from '../../architecture/catalog/index.ts';
import { applyTool, refFor, word, type Applied } from '../planner/index.ts';
import { caseEarly, caseGuard, clear, look, type RecoveryCase, type RecoveryPorts } from './cases.ts';
import fragment from './fragment.ts';

/** Handles of the receipts that a verified case carries. */
export const receiptRefs = (c: RecoveryCase): string[] => (c.receipt
  ? [refFor('receipt', c.receipt.digest), ...[c.receipt.identity.api, c.receipt.identity.web, c.receipt.health, ...(c.receipt.rollback ? [c.receipt.rollback] : [])].map((r) => refFor(r.kind, r.digest))].filter((r, i, all) => all.indexOf(r) === i) : []);

async function run(tool: 'release.promote' | 'worker.rollback', input: unknown, ctx: RecoveryPorts): Promise<Result<Applied>> {
  const { planRef, grantRef, target, knownGoodRef } = (input ?? {}) as Record<string, unknown>;
  const attempt = (): Promise<Result<Applied>> => applyTool(tool, fragment.operations, input, ctx, (plan) => caseGuard(plan, ctx), (plan) => caseEarly(plan, String(grantRef), String(knownGoodRef), ctx));
  let result = await attempt();
  // A call that died after it reserved the service would block everything else, also a rollback.
  if (result.status === 'denied' && result.warnings.includes(word('TARGET_BUSY'))) {
    const e = await ctx.directory.find(String(target)).catch(() => null);
    const old = await ctx.ledger.get(String(result.evidenceRefs[0])).catch(() => null);
    if (e && await clear(old, e.workerTarget, ctx).catch(() => false)) result = await attempt();
  }
  if (!['ok', 'pending', 'unknown', 'failed'].includes(result.status)) return result;
  const { data: _data, error: _error, ...base } = result;
  const job = (c: RecoveryCase | null, state: Job['state']): Applied => ({ ref: c?.ref ?? String(planRef), state, retryAfterMs: 30_000 }) as unknown as Applied;
  try {
    const e = await ctx.directory.find(String(target));
    const mine = e ? await ctx.cases.byPlan(e.workerTarget, String(planRef)) : null;
    if (!mine) return result;
    const c = await look(mine.ref, ctx);
    const warnings = [...new Set([...base.warnings, word(c.code)])];
    if (c.status === 'verified' && result.status === 'ok') return { ...base, status: 'ok', warnings: c.code === 'HEALTHY' ? [] : [word(c.code)], evidenceRefs: [...base.evidenceRefs, ...receiptRefs(c)], data: result.data as Applied };
    if (c.status === 'failed' || result.status === 'failed') return { ...base, status: 'failed', warnings, error: { code: 'PROVIDER', retryable: false } };
    if (result.status === 'unknown') return { ...base, status: 'unknown', warnings, data: job(c, 'unknown'), error: { code: 'UNKNOWN', retryable: false } };
    return { ...base, status: 'pending', warnings, data: job(c, 'verifying') };
  } catch {
    // The change is done or open, and stored. Only the look afterwards failed, and its error could say anything.
    return { ...base, status: 'unknown', warnings: ['source-unavailable'], data: job(null, 'unknown'), error: { code: 'UNKNOWN', retryable: false } };
  }
}

/**
 * Sends the next approved share of traffic to the version of an open promotion.
 * Its variant `pages-rollback` brings back a frontend, because Pages is not a Worker.
 */
export const releasePromote = (input: unknown, ctx: RecoveryPorts): Promise<Result<Applied>> => run('release.promote', input, ctx);
/** Sends all traffic to the version of a verified earlier release. */
export const workerRollback = (input: unknown, ctx: RecoveryPorts): Promise<Result<Applied>> => run('worker.rollback', input, ctx);
