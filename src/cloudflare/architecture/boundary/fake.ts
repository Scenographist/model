// A broker with no provider behind it. It answers from a table, keeps a trace,
// and refuses everything else. For tests and for work on adapters.
import { type Clock, isoTime } from '../../../core/clock.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { type BrokerPort, type BrokerResult, type Envelope, readEnvelope, type TrustedSession } from './port.ts';

export interface FakeOperation {
  readonly effect: 'read' | 'write';
  /** Which targets each project may read, with what they answer. Unused for a write. */
  readonly answers?: Readonly<Record<string, Readonly<Record<string, JsonObject>>>>;
}
export interface TraceEntry {
  readonly auditId: string;
  readonly at: string;
  readonly subject: string | null;
  readonly project: string | null;
  readonly operation: string;
  readonly decision: 'allowed' | 'denied';
  readonly reason: string;
}

export class FakeBroker implements BrokerPort {
  readonly #clock: Clock;
  readonly #holds: (s: unknown) => s is TrustedSession;
  readonly #operations: ReadonlyMap<string, FakeOperation>;
  readonly #write: (e: TraceEntry) => void;
  #calls = 0;
  /** What was sent out. It stays empty: there is nothing here that could send. */
  readonly outbound: readonly never[] = Object.freeze([]);

  constructor(options: { clock: Clock; holds: (s: unknown) => s is TrustedSession; operations: Readonly<Record<string, FakeOperation>>; audit: (e: TraceEntry) => void }) {
    this.#clock = options.clock;
    this.#holds = options.holds;
    this.#operations = new Map(Object.entries(structuredClone(options.operations)));
    this.#write = options.audit;
  }

  async call(envelope: Envelope, session: TrustedSession, signal: AbortSignal): Promise<BrokerResult> {
    const { tool, input, requestId } = readEnvelope(envelope);
    const auditId = `ref_fake-audit-${String(++this.#calls).padStart(8, '0')}`;
    const base = { v: 1 as const, requestId, evidenceRefs: [], observedAt: isoTime(this.#clock), warnings: [], auditId };
    const known = this.#operations.get(tool);
    const trusted = this.#holds(session);
    const target = input['target'];
    const own = trusted ? known?.answers?.[session.project] : undefined;
    const data = own && typeof target === 'string' && Object.hasOwn(own, target) ? own[target] : undefined;
    const reason = !trusted ? 'no-session' : !known ? 'unknown-operation' : known.effect === 'write' ? 'write-without-provider' : data === undefined ? 'target-not-granted' : 'granted';
    const decision = reason === 'granted' ? 'allowed' : 'denied';
    try {
      this.#write(Object.freeze({ auditId, at: base.observedAt, subject: trusted ? session.subject : null, project: trusted ? session.project : null, operation: known ? tool : 'unknown', decision, reason }));
    } catch {
      return { ...base, status: 'unavailable', warnings: ['audit-unavailable'], error: { code: 'UNAVAILABLE', retryable: false } };
    }
    // The reason is in the trace only: the caller learns that it was denied, not what exists.
    if (decision === 'denied') return { ...base, status: 'denied', error: { code: 'DENIED', retryable: false } };
    if (signal.aborted) return { ...base, status: 'unavailable', warnings: ['cancelled'], error: { code: 'UNAVAILABLE', retryable: false } };
    return { ...base, status: 'ok', data: structuredClone(data), warnings: ['simulated'] };
  }
}
