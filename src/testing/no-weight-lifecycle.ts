// The whole life of a first run, with a real confined process and no model:
// refuse, start, answer, cancel, take back, and check that nothing is left.
import { Refusal } from '../core/refusal.ts';
import { systemClock } from '../core/clock.ts';
import { sha256 } from '../core/digest.ts';
import { linux } from '../runtime/supervisor/platform.ts';
import { Supervisor } from '../runtime/supervisor/process.ts';
import { whenWriting, workerRig, type WorkerRig, type WorkerRigOptions } from './native-worker.ts';

export interface Step { readonly step: string; readonly expected: string; readonly got: string; readonly ok: boolean }
export interface Lifecycle { readonly evidence: 'synthetic'; readonly steps: readonly Step[]; readonly passed: boolean; readonly receipts: Supervisor['receipts'] }

const code = (p: Promise<unknown>): Promise<string> => p.then(() => 'OK', (e: unknown) => { if (e instanceof Refusal) return e.code; throw e; });
const text = { kind: 'text' } as const;

export async function rehearseLifecycle(): Promise<Lifecycle> {
  const supervisor = new Supervisor({ clock: systemClock }), steps: Step[] = [];
  const note = (step: string, expected: string, got: string): void => { steps.push({ step, expected, got, ok: got === expected }); };
  const rig = (name: string, o: WorkerRigOptions = {}): WorkerRig => workerRig({ name: `first-run-${name}`, supervisor, ...o });
  const ask = async (r: WorkerRig, signal?: AbortSignal): Promise<string> => { const a = await r.gateway.generate({ prompt: 'a synthetic question', output: text, ...(signal ? { signal } : {}) }); return a.ok ? 'OK' : a.code; };
  const gone = (r: WorkerRig): string => { const pid = r.backend.process?.pid; return r.backend.process?.state === 'stopped' && (pid === null || pid === undefined || process.platform !== 'linux' || linux.usage(pid) === null) ? 'nothing left' : 'something is left'; };

  const unapproved = rig('unapproved');
  unapproved.authority.withdraw(unapproved.grant);
  note('a start without approval is refused', 'ADMISSION_UNAPPROVED', await code(unapproved.gateway.load()));
  const other = rig('other', { launch: { env: { ANOTHER: 'start' } }, grant: { runtime: { ...unapproved.grant.runtime, launchDigest: sha256('the approved start') } } });
  const refusedOther = await code(other.gateway.load());
  note('another start than the approved one is refused', 'ARTIFACT_REFUSED', refusedOther);

  const run = rig('run', { grant: { budgets: { ...unapproved.grant.budgets, requests: 2 } } });
  note('the approved one is confined, proven and started', 'OK', await code(run.gateway.load()));
  note('the first question is answered', 'OK', await ask(run));
  note('the last question of the budget is answered', 'OK', await ask(run));
  note('one question too many is refused', 'BUDGET_EXHAUSTED', await code(ask(run)));
  await run.gateway.unload();
  note('the process and its files are gone', 'nothing left', gone(run));

  const cancelled = rig('cancel', { mode: 'stall' }), stop = new AbortController();
  await code(cancelled.gateway.load());
  whenWriting(cancelled, () => stop.abort());
  note('an answer can be cancelled', 'CANCELLED', await ask(cancelled, stop.signal));
  whenWriting(cancelled, () => cancelled.authority.stop(true));
  note('the kill switch ends an answer that is being written', 'NOT_AUTHORIZED', await ask(cancelled));
  note('after that nothing runs', 'nothing left', gone(cancelled));

  const after = supervisor.receipts.filter((r) => r.event === 'started').length;
  note('no other runtime was started', '2', String(after));
  return { evidence: 'synthetic', steps, passed: steps.every((s) => s.ok), receipts: supervisor.receipts };
}
