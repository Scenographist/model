import assert from 'node:assert/strict';
import { checkResult, compileCatalog, loadFragments, resolveCall } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import type { Applied } from '../../../../src/cloudflare/changes/planner/index.ts';
import { look, openCase, releasePromote, workerRollback, type OpenInput, type RecoveryCase, type Scope } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { commitOf, type Build, type RecoveryWorld, TARGETS } from '../../../../src/cloudflare/changes/recovery/testing.ts';

export const MINUTE = 60_000;
const catalog = compileCatalog(await loadFragments(), { ungated: true });
export type Outcome = Awaited<ReturnType<typeof releasePromote>>;

/** Calls the tool that the plan belongs to, and checks request and result against the catalogue. */
export async function call(w: RecoveryWorld, input: Record<string, unknown>, tool: 'release.promote' | 'worker.rollback'): Promise<Outcome> {
  const resolved = resolveCall(catalog, tool, input);
  const result = await (tool === 'release.promote' ? releasePromote : workerRollback)(input, w.ctx);
  checkResult(resolved, result as never);
  return result as Awaited<ReturnType<typeof releasePromote>> & { data?: Applied };
}
/** Plans the next step, lets a person approve it, and runs it. */
export async function run(w: RecoveryWorld, c: RecoveryCase): Promise<Outcome> {
  const a = await w.approved(c);
  return call(w, w.input(c, a), a.plan.operation?.id.startsWith('worker.') ? 'worker.rollback' : 'release.promote');
}
export const again = async (w: RecoveryWorld, c: RecoveryCase, minutes = 0): Promise<RecoveryCase> => { w.clock.advance(minutes * MINUTE); return look(c.ref, w.ctx); };
/** Proves that what serves now is healthy, and gives its handle. */
export async function baseline(w: RecoveryWorld): Promise<string> {
  const c = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
  const done = await again(w, c, 6);
  assert.equal(done.status, 'verified', done.code);
  return done.receipt?.knownGood.ref ?? '';
}
export const promote = (w: RecoveryWorld, n: number, knownGoodRef: string, web = n): Promise<RecoveryCase> => openCase({ purpose: 'promote', workerTarget: TARGETS.worker, candidate: { api: commitOf(n), web: commitOf(web) }, knownGoodRef }, w.ctx);
export const rollback = (w: RecoveryWorld, knownGoodRef: string, scope: Scope = 'paired', incident: OpenInput['incident'] = w.incident()): Promise<RecoveryCase> =>
  openCase({ purpose: 'rollback', workerTarget: TARGETS.worker, knownGoodRef, scope, ...(incident ? { incident } : {}) }, w.ctx);
/** Takes a release out completely: both stages of the Worker, then the frontend by hand. */
export async function release(w: RecoveryWorld, b: Build, knownGoodRef: string): Promise<RecoveryCase> {
  const { pkg } = w.upload(b);
  let c = await promote(w, b.n, knownGoodRef);
  assert.equal(c.status, 'open', c.code);
  for (let i = 0; i < 2; i++) { const r = await run(w, c); assert.equal(r.status, 'pending', JSON.stringify(r)); c = await again(w, c, 6); assert.equal(c.passed, i + 1, c.code); }
  w.deploySite(pkg);
  c = await again(w, c);
  c = await again(w, c, 6);
  assert.equal(c.status, 'verified', c.code);
  return c;
}
export const codes = (c: RecoveryCase): string[] => c.packet.findings.map((f) => f.code);
export const percentages = (w: RecoveryWorld): number[] => w.lab.traffic.map((t) => t.percentage);
