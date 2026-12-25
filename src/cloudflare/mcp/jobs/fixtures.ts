/** An invented ledger and provider for jobs, written without reading #84 or #74. */
import { ManualClock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { inputSchema, JOB, outputSchema, REF, type Action, type BrokerPort, type Envelope, type Operation, type Result, type TrustedSession } from '../server/contract.ts';
import { FixtureAudit, FixtureBroker, FixturePolicy, FIXTURE_OPERATIONS, FixtureSession, PROFILES, refOf, TARGETS } from '../server/fixtures.ts';
import { Gateway } from '../server/gateway.ts';
import { compileRegistry } from '../server/registry.ts';
import type { EffectAdapter, JobLimits, JobRecord, LedgerPort, OpenRecord, Reserved, SendContext, TargetPort } from './contract.ts';
import { JobManager } from './manager.ts';

/** `job.cancel` is at least a development change here; the manager asks again with the risk of the job itself. */
export const JOB_OPERATIONS: readonly Operation[] = [
  { name: 'job.get', discriminator: null, variants: [{ name: 'default', description: 'Show the state of a job that this agent started.', risk: 'R', windowHours: null, deadlineMs: 10_000, input: inputSchema({ properties: { jobRef: REF } }), output: outputSchema(JOB) }] },
  { name: 'job.cancel', discriminator: null, variants: [{ name: 'default', description: 'Stop a job that was not sent yet. It never undoes a change that was already sent.', risk: 'D', windowHours: null, deadlineMs: 10_000, input: inputSchema({ properties: { jobRef: REF } }), output: outputSchema(JOB) }] },
];

/** Survives a restart of the manager, as a real one would. */
export class FixtureLedger implements LedgerPort {
  readonly rows = new Map<string, { record: JobRecord; started: string | null; state: string; reason: string }>();
  fail: 'reserve' | 'start' | 'settle' | null = null;
  /** Runs inside a call, to test what happens during a wait. */
  during: ((step: string) => void | Promise<void>) | null = null;
  async #step(name: 'reserve' | 'start' | 'settle'): Promise<void> { await this.during?.(name); if (this.fail === name) throw new Error('disk full'); }
  async reserve(record: JobRecord): Promise<Reserved> {
    const rows = [...this.rows.values()], { project, environment, planRef } = record;
    const held = rows.find((r) => r.record.key === record.key) ?? rows.find((r) => planRef !== null && r.record.planRef === planRef && r.record.project === project && r.record.environment === environment && r.state !== 'cancelled-before-send');
    if (held) return { isNew: false, key: held.record.key, jobRef: held.record.jobRef, inputDigest: held.record.action.inputDigest };
    this.rows.set(record.jobRef, { record, started: null, state: 'open', reason: '' });
    try { await this.#step('reserve'); } catch (e) { this.rows.delete(record.jobRef); throw e; }
    return { isNew: true };
  }
  async start(jobRef: string, auditId: string): Promise<void> {
    await this.#step('start');
    const r = this.rows.get(jobRef);
    if (!r || r.started || r.state !== 'open') throw new Error('not startable');
    r.started = auditId;
  }
  async settle(jobRef: string, state: string, reason: string): Promise<string> {
    await this.#step('settle');
    const r = this.rows.get(jobRef), receipt = `ref_${digestJson(['receipt', jobRef, state]).slice(0, 32)}`;
    if (r?.state === state) return receipt;
    if (!r || !(r.state === 'open' || r.state === 'unknown')) throw new Error('not open');
    if (state !== 'cancelled-before-send' && !r.started) throw new Error('not started');
    r.state = state; r.reason = reason;
    return receipt;
  }
  open(): OpenRecord[] { return [...this.rows.values()].filter((r) => r.state === 'open' || r.state === 'unknown').map((r) => ({ ...r.record, dispatchAuditId: r.started })); }
}

/** `lost` applies the change and drops the answer. `never` drops the request itself. */
export type SendScript = 'accepted' | 'rejected' | 'not-sent' | 'lost' | 'never' | 'hang';
export class FixtureProvider implements EffectAdapter {
  readonly sends: { envelope: Envelope; context: SendContext }[] = [];
  readonly effects: string[] = [];
  readonly lookups: OpenRecord[] = [];
  reads = 0;
  script: SendScript = 'accepted';
  /** Reads that still show the old state after a change. */
  lag = 0;
  during: (() => void) | null = null;
  readFault: 'throw' | 'hang' | null = null;
  /** The ledger can prove that nothing happened. */
  proof = false;
  started: (r: JobRecord) => string | null = () => null;
  async send(envelope: Envelope, context: SendContext): Promise<'accepted' | 'rejected' | 'not-sent'> {
    this.sends.push({ envelope, context });
    this.during?.();
    if (this.script === 'rejected' || this.script === 'not-sent') return this.script;
    if (this.script === 'accepted' || this.script === 'lost') this.effects.push(context.jobRef);
    if (this.script === 'accepted') return 'accepted';
    if (this.script === 'hang') return new Promise(() => {});
    throw new Error('connection reset');
  }
  async readback(r: OpenRecord): Promise<'applied' | 'absent' | 'never' | 'unclear'> {
    this.reads++; this.lookups.push(r);
    if (this.readFault === 'throw') throw new Error('no answer');
    if (this.readFault === 'hang') return new Promise(() => {});
    return this.effects.includes(r.jobRef) && this.reads > this.lag ? 'applied' : this.proof ? 'never' : 'absent';
  }
}

export interface JobWorld { clock: ManualClock; policy: FixturePolicy; audit: FixtureAudit; ledger: FixtureLedger; provider: FixtureProvider; live: Set<TrustedSession>; session: TrustedSession; manager: JobManager; restart(): JobManager; toggle(n: number, target?: string): { envelope: Envelope; action: Action; auditId: string } }
export const jobSession = (name: 'fixture-stage' | 'fixture-gallery', clock: ManualClock): TrustedSession => new FixtureSession(PROFILES[name]!, clock).value!;
export const requestId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function jobWorld(limits: Partial<JobLimits> = {}, ledger = new FixtureLedger(), targets?: TargetPort): JobWorld {
  const clock = new ManualClock(), policy = new FixturePolicy([...PROFILES['fixture-stage']!.offered, 'preview.toggle', 'job.get', 'job.cancel']), audit = new FixtureAudit(), provider = new FixtureProvider(), session = jobSession('fixture-stage', clock);
  const live = new Set([session]);
  let ids = 0;
  const make = (): JobManager => new JobManager({ clock, policy, audit, ledger, adapter: provider, limits, ...(targets ? { targets } : {}), holds: (s) => live.has(s as TrustedSession) && (s as TrustedSession).expiresAt > clock.now(), newId: () => digestJson(['job', ids++]).slice(0, 32) });
  const world: JobWorld = {
    clock, policy, audit, ledger, provider, live, session, manager: make(),
    restart() { world.manager.close(); return (world.manager = make()); },
    toggle(n, target = TARGETS.stageApi) {
      const input = { v: 1, requestId: requestId(n), target, planRef: refOf(`plan ${n}`) }, inputDigest = digestJson(input);
      return { envelope: { tool: 'preview.toggle', input }, action: { tool: 'preview.toggle', variant: 'default', risk: 'D', target, refs: [input.planRef], inputDigest }, auditId: `ref_${digestJson(['submit', n]).slice(0, 32)}` };
    },
  };
  return world;
}

/** `job.get` goes to the manager, everything else to the broker. */
export const jobBroker = (manager: () => JobManager, rest: BrokerPort): BrokerPort => ({
  call: (e, s, signal): Promise<Result> => (e.tool === 'job.get' ? manager().get(String(e.input['jobRef']), String(e.input['target']), s, String(e.input['requestId']), `ref_${digestJson(['job.get', e.input['requestId']]).slice(0, 32)}`) : rest.call(e, s, signal)),
});
/** The server of #94 with jobs connected. */
export function jobGateway(w: JobWorld, session: () => TrustedSession | null = () => w.session): { gateway: Gateway; broker: FixtureBroker } {
  const broker = new FixtureBroker();
  let ids = 0;
  const gateway = new Gateway({ registry: compileRegistry([...FIXTURE_OPERATIONS, ...JOB_OPERATIONS]), session: { current: () => { const s = session(); return s && w.live.has(s) ? s : null; } }, policy: w.policy, broker: jobBroker(() => w.manager, broker), audit: w.audit, clock: w.clock, effects: { submit: (...a) => w.manager.submit(...a) }, newId: () => digestJson(['cursor', ids++]).slice(0, 32) });
  return { gateway, broker };
}
