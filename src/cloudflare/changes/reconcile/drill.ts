/**
 * A practice run for operators, offline and with invented names:
 *
 *   node bin/run.mjs src/cloudflare/changes/reconcile/drill.ts
 *
 * A change loses its answer, somebody else changes the same target, and a person
 * has to settle it. It prints what the operator would see at each step.
 */
import { pathToFileURL } from 'node:url';
import { sha256 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type AuditedPolicyOptions, QUIET_MS } from '../../identity/audit/index.ts';
import { SyntheticAudit } from '../../identity/audit/synthetic.ts';
import { OBSERVE_MS } from '../../identity/policy/index.ts';
import { TrustStore } from '../../identity/profile/index.ts';
import { syntheticKey } from '../../identity/profile/synthetic.ts';
import { ReconciliationDesk } from './desk.ts';

/** From then on a look can show that a change did not happen. */
export const LATE_MS = QUIET_MS + OBSERVE_MS;
/** What a host gives its `AuditedPolicy`, here with an invented operator key of a person and one of a machine. */
export const auditOf = (a: Pick<SyntheticAudit, 'p' | 'ledger'>): AuditedPolicyOptions => ({
  engine: a.p.engine, ledger: a.ledger, authority: a.p.t.authority, clock: a.p.t.clock, plan: (_s, ref) => a.p.plans.get(ref) ?? null,
  operators: new TrustStore([{ keyId: 'operator-key', role: 'operator', issuer: 'person:owner', publicKey: syntheticKey('audit operator').publicKey }, { keyId: 'machine-key', role: 'operator', issuer: 'alpha-automation', publicKey: syntheticKey('audit machine').publicKey }]),
});

export async function drill(say: (step: string, shown: unknown) => void): Promise<void> {
  const deskOf = (a: SyntheticAudit): ReconciliationDesk => new ReconciliationDesk({ audit: auditOf(a) });
  const refused = async (work: Promise<unknown>): Promise<string> => { try { await work; return 'accepted'; } catch (e) { if (e instanceof Refusal) return e.code; throw e; } };
  const a = await SyntheticAudit.open(), w = a.write('api');
  const lost = await a.audited.run(w.s, w.action, async () => { a.p.state.set('api', sha256('a change by somebody else')); throw new Error('timeout'); });
  const id = lost.auditId!;
  say('A change was sent and no answer came. Its result', { status: lost.status, code: lost.code, auditId: id });

  const next = a.write('www');
  say('Another change is asked for meanwhile. It is refused, also for another target', (await next.run()).code);

  // The process ends here. Everything below comes from the journal.
  const b = await SyntheticAudit.open({ after: a }), desk = deskOf(b);
  say('After a restart the board shows the open case', desk.board().cases[0]);

  const early = desk.board().cases[0]!.lastLook!.evidenceRef;
  say('A person says too early that it did not happen', await refused(desk.resolve(b.resolution(id, { outcome: 'not-applied', evidenceRef: early }))));
  b.p.t.clock.advance(LATE_MS);
  say('A person names evidence that nobody recorded', await refused(desk.resolve(b.resolution(id, { outcome: 'not-applied' }))));

  const seen = await desk.look(b.p.session(), id);
  if (!('lastLook' in seen)) throw new Error('the look settled a case that needs a person');
  say('After 15 and a half minutes the operator looks once more', { seen: seen.lastLook!.seen, evidenceRef: seen.lastLook!.evidenceRef, next: seen.next, outcomes: seen.outcomes });
  say('A machine key signs the same statement', await refused(desk.resolve(b.resolution(id, { outcome: 'not-applied', evidenceRef: seen.lastLook!.evidenceRef }, 'machine'))));

  const receipt = await desk.resolve(b.resolution(id, { outcome: 'not-applied', evidenceRef: seen.lastLook!.evidenceRef }));
  say('A person signs it and names that look. The receipt', receipt);
  b.p.t.observeAll();
  say('Changes are possible again, with a new plan and a new approval', (await b.write('www').run()).status);
  say('How often the lost change was sent', b.ledger.records.filter((r) => r.auditId === id && r.event === 'started').length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let n = 0;
  await drill((step, shown) => { console.log(`${++n}. ${step}:\n${JSON.stringify(shown, null, 2)}\n`); });
}
