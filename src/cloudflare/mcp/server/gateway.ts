/**
 * One tool call, from arguments to receipt:
 * session, budget, registered and offered, closed input, a fresh decision for
 * this target, a stored audit record, then the broker, then cleaning and
 * checking what came back. Any step can stop the call and none can be skipped.
 */
import { isoTime, type Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isDenseArray, isPlainObject, validate, type Schema } from '../../../core/json-schema.ts';
import { hasEffect, NO_REQUEST, UUID, type AuditPort, type BrokerPort, type BrokerReply, type Decision, type DecisionRecord, type EffectPort, type Envelope, type ErrorCode, type Operation, type PolicyPort, type Result, type SessionPort, type Status, type ToolError, type TrustedSession } from './contract.ts';
import { CursorStore, type CursorScope } from './cursors.ts';
import type { Registry } from './registry.ts';
import { cleanValue, looksSecret } from './text.ts';

export interface Limits {
  readonly outstanding: number;
  readonly calls: number;
  readonly windowMs: number;
  readonly deadlineMs: number;
  readonly inputBytes: number;
  readonly outputBytes: number;
}
export const LIMITS: Limits = { outstanding: 8, calls: 120, windowMs: 60_000, deadlineMs: 10_000, inputBytes: 16_384, outputBytes: 65_536 };

export interface GatewayDeps {
  readonly registry: Registry;
  readonly session: SessionPort;
  readonly policy: PolicyPort;
  readonly broker: BrokerPort;
  readonly audit: AuditPort;
  readonly clock: Clock;
  /** Random, unguessable handles: `cur_…`. Injected so that tests can repeat. */
  readonly newId: (kind: string) => string;
  readonly effects?: EffectPort;
  readonly limits?: Partial<Limits>;
}
/** `listed` is false for a name that is unknown or not offered. Both look the same to the caller. */
export interface CallOutcome { readonly listed: boolean; readonly result: Result }

const UNRECORDED = 'aud_unrecorded0000';
const REMEMBERED_REQUESTS = 4_096;
const NEVER = new AbortController().signal;
const bytes = (v: unknown): number => Buffer.byteLength(canonicalJson(v));

class Stopped extends Error { readonly why: 'timeout' | 'cancelled'; constructor(why: 'timeout' | 'cancelled') { super(why); this.why = why; } }

/** Names the fields at fault, using only names the schema itself declares. */
function faults(schema: Schema, input: unknown): string[] {
  const known = new Set<string>();
  const names = (s: unknown): void => {
    if (isDenseArray(s)) s.forEach(names);
    else if (isPlainObject(s)) for (const [k, v] of Object.entries(s)) { if (k === 'properties' && isPlainObject(v)) Object.keys(v).forEach((n) => known.add(n)); names(v); }
  };
  names(schema);
  const out = validate(schema, input).errors.map((e) => {
    const missing = e.keyword === 'required' ? `/${/"([^"]+)"$/.exec(e.message)?.[1] ?? ''}` : '';
    const path = `${e.path}${missing}`.split('/').slice(1).map((p) => (known.has(p) || /^\d{1,3}$/.test(p) ? p : 'other')).join('/');
    return `input:${e.keyword}:/${path}`.slice(0, 160);
  });
  return [...new Set(out)].slice(0, 16);
}
const strings = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === 'string') out.push(v);
  else if (isDenseArray(v)) for (const x of v) strings(x, out);
  else if (isPlainObject(v)) for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
  return out;
};

export class Gateway {
  readonly #d: GatewayDeps;
  readonly #limits: Limits;
  readonly #cursors: CursorStore;
  readonly #requests = new Map<string, string>();
  #outstanding = 0;
  #calls: number[] = [];

  constructor(deps: GatewayDeps) {
    this.#d = deps;
    this.#limits = { ...LIMITS, ...deps.limits };
    this.#cursors = new CursorStore(deps.clock, deps.newId);
  }
  get registry(): Registry { return this.#d.registry; }
  /** Provider calls not yet settled, including those whose caller has stopped waiting. */
  get outstanding(): number { return this.#outstanding; }
  onChange(fn: () => void): () => void { return this.#d.policy.onChange?.(fn) ?? (() => {}); }

  #session(): TrustedSession | null {
    try { const s = this.#d.session.current(); return s && s.expiresAt > this.#d.clock.now() ? s : null; } catch { return null; }
  }
  #offers(s: TrustedSession, op: Operation): boolean { try { return this.#d.policy.offers(s, op) === true; } catch { return false; } }

  /** What may be named to this session now. It grants nothing: every call is decided again. */
  discover(): readonly Operation[] {
    const s = this.#session();
    return s ? this.#d.registry.ops.filter((op) => this.#offers(s, op)) : [];
  }

  async invoke(name: string, args: unknown, signal: AbortSignal = NEVER): Promise<CallOutcome> {
    const { clock, registry, policy, audit } = this.#d, started = clock.now();
    const input = isPlainObject(args) ? args : {};
    const requestId = typeof input['requestId'] === 'string' && new RegExp(UUID).test(input['requestId']) ? input['requestId'] : NO_REQUEST;
    const s = this.#session(), op = registry.get(name), listed = !!s && !!op && this.#offers(s, op);
    let inputDigest: string, tooBig = false;
    try { inputDigest = digestJson(args ?? null); tooBig = bytes(args ?? null) > this.#limits.inputBytes; } catch { inputDigest = digestJson('unreadable'); tooBig = true; }
    let epoch = 'none';
    try { if (s) epoch = policy.epoch(s); } catch { epoch = 'unknown'; }

    const record = (effect: Decision['effect'], reason: string): DecisionRecord => ({
      requestId, actor: s?.actor ?? 'none', tenant: s?.tenant ?? 'none', project: s?.project ?? 'none', environment: s?.environment ?? 'none',
      operation: op?.name ?? 'unregistered', targetDigest: typeof input['target'] === 'string' ? digestJson(input['target']) : null, inputDigest, policyEpoch: epoch, effect, reason, at: isoTime(clock),
    });
    const make = (status: Status, auditId: string, o: { error?: ToolError; warnings?: string[]; reply?: BrokerReply } = {}): Result => ({
      v: 1, requestId, status, ...(o.reply?.data !== undefined ? { data: o.reply.data } : {}),
      evidenceRefs: o.reply?.evidenceRefs ?? [], observedAt: o.reply?.observedAt ?? isoTime(clock), ...(o.reply?.next !== undefined ? { next: o.reply.next } : {}),
      warnings: [...new Set([...(o.reply?.warnings ?? []), ...(o.warnings ?? [])])].slice(0, 32), auditId, ...(o.error ? { error: o.error } : {}),
    });
    const unavailable = (warning: string, auditId = UNRECORDED): Result => make('unavailable', auditId, { error: { code: 'UNAVAILABLE', retryable: true }, warnings: [warning] });
    const err = (code: ErrorCode, retryable = false, retryAfterMs?: number): ToolError => ({ code, retryable, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
    /** Stores a decision. null means it could not be stored, so nothing may follow it. */
    const store = async (effect: Decision['effect'], reason: string): Promise<string | null> => {
      try { return await audit.decide(record(effect, reason)); } catch { return null; }
    };
    const stop = async (reason: string, status: Status, error: ToolError, warnings: string[] = [], effect: Decision['effect'] = 'deny'): Promise<CallOutcome> => {
      const id = await store(effect, reason);
      return { listed, result: id === null ? unavailable('audit-unavailable') : make(status, id, { error, warnings }) };
    };

    if (!s) return stop('no-session', 'denied', err('DENIED'));
    // The budget comes first, so that probing for names costs as much as calling.
    this.#calls = this.#calls.filter((t) => t > started - this.#limits.windowMs);
    if (this.#calls.length >= this.#limits.calls) return stop('rate', 'failed', err('THROTTLED', true, this.#calls[0]! + this.#limits.windowMs - started));
    this.#calls.push(started);
    if (!op || !listed) return stop('not-offered', 'denied', err('DENIED'));

    if (tooBig) return stop('input-size', 'failed', err('INVALID'), ['input:size']);
    if (strings(args).some(looksSecret)) return stop('input-secret', 'failed', err('INVALID'), ['input:credential-refused']);
    const wrong = faults(op.input, args);
    if (wrong.length) return stop('input-schema', 'failed', err('INVALID'), wrong);
    const w = input['window'];
    if (isPlainObject(w)) {
      const from = Date.parse(String(w['from'])), to = Date.parse(String(w['to']));
      if (!(from < to) || to - from > 86_400_000) return stop('input-window', 'failed', err('INVALID'), ['input:window:/window']);
    }
    const subject = digestJson([s.id, s.tenant, s.project, s.environment, s.actor]);
    const key = `${subject}:${requestId}`, seen = this.#requests.get(key), same = digestJson([op.name, args]);
    if (seen !== undefined && seen !== same) return stop('request-id-reused', 'failed', err('INVALID'), ['input:request-id-reused']);
    this.#requests.delete(key); this.#requests.set(key, same);
    if (this.#requests.size > REMEMBERED_REQUESTS) this.#requests.delete(this.#requests.keys().next().value!);
    if (this.#outstanding >= this.#limits.outstanding) return stop('outstanding', 'failed', err('THROTTLED', true, 1_000));

    const ctl = new AbortController(), effect = hasEffect(op.risk);
    let halt!: (e: Stopped) => void;
    const halted = new Promise<never>((_, reject) => { halt = reject; });
    halted.catch(() => {});
    const cancelled = (): void => { halt(new Stopped('cancelled')); ctl.abort(); };
    if (signal.aborted) cancelled(); else signal.addEventListener('abort', cancelled, { once: true });
    const untime = clock.after(typeof input['deadlineMs'] === 'number' ? input['deadlineMs'] : this.#limits.deadlineMs, () => { halt(new Stopped('timeout')); ctl.abort(); });
    try {
      let decision: Decision;
      try { decision = await Promise.race([Promise.resolve(policy.authorize(s, op, String(input['target']))), halted]); } catch (e) {
        if (e instanceof Stopped) return await stop(e.why, 'failed', err('TIMEOUT', true), [e.why]);
        return await stop('policy-error', 'unavailable', err('UNAVAILABLE', true), ['policy-unavailable']);
      }
      // `allow` is compared exactly: a missing or misspelt decision is a refusal.
      if (decision?.effect !== 'allow') {
        const approval = decision?.effect === 'needs-approval';
        return await stop(typeof decision?.reason === 'string' ? decision.reason : 'policy', 'denied', err('DENIED'), approval ? ['approval-required'] : [], approval ? 'needs-approval' : 'deny');
      }
      const { requestId: _r, v: _v, deadlineMs: _d, cursor, limit: _l, ...rest } = input;
      const scope: CursorScope = { subject, epoch, query: digestJson([op.name, rest]) };
      let position: string | null = null;
      if (typeof cursor === 'string' && (position = this.#cursors.redeem(scope, cursor)) === null) return await stop('cursor', 'failed', err('STALE'), ['cursor-expired']);

      const auditId = await store('allow', decision.reason);
      if (auditId === null) return { listed, result: unavailable('audit-unavailable') };
      const finish = async (r: Result, redactions = 0): Promise<CallOutcome> => {
        try {
          await audit.finish(auditId, { status: r.status, code: r.error?.code ?? null, resultDigest: digestJson(r), durationMs: clock.now() - started, redactions });
          return { listed, result: r };
        } catch {
          // The call may have happened. Without a receipt its result is withheld.
          return { listed, result: effect ? make('unknown', auditId, { error: err('UNKNOWN'), warnings: ['audit-incomplete'] }) : unavailable('audit-incomplete', auditId) };
        }
      };
      /** Access can end while a decision or a provider call is under way. */
      const lost = (): boolean => {
        const now = this.#session();
        try { return !now || now.id !== s.id || policy.epoch(now) !== epoch || !this.#offers(now, op); } catch { return true; }
      };
      if (lost()) return await finish(make('denied', auditId, { error: err('DENIED'), warnings: ['access-changed'] }));
      if (effect && !this.#d.effects) return await finish(make('unavailable', auditId, { error: err('UNAVAILABLE'), warnings: ['effects-disabled'] }));

      const envelope: Envelope = { operation: op.name, input: structuredClone(position === null ? input : { ...input, cursor: position }), auditId, policyEpoch: epoch };
      let reply: BrokerReply;
      try {
        if (ctl.signal.aborted) return await finish(make('failed', auditId, { error: err('TIMEOUT', true), warnings: ['not-sent'] }));
        this.#outstanding++;
        const sent = (async () => (effect ? this.#d.effects!.submit(op, envelope, s) : this.#d.broker.call(envelope, s, ctl.signal)))();
        // Counted until it settles, so that a hung provider cannot pile up calls.
        const settled = (): void => { this.#outstanding--; };
        sent.then(settled, settled);
        reply = await Promise.race([sent, halted]);
      } catch (e) {
        // After a possible write nobody knows the outcome, so a retry is not offered.
        if (effect) return await finish(make('unknown', auditId, { error: err('UNKNOWN'), warnings: [e instanceof Stopped ? e.why : 'provider-error'] }));
        return await finish(e instanceof Stopped ? make('failed', auditId, { error: err('TIMEOUT', true), warnings: [e.why] }) : make('failed', auditId, { error: err('PROVIDER', true), warnings: ['provider-error'] }));
      }
      if (lost()) return await finish(effect ? make('unknown', auditId, { error: err('UNKNOWN'), warnings: ['access-changed'] }) : make('denied', auditId, { error: err('DENIED'), warnings: ['access-changed'] }));
      const { result, redactions } = this.#project(op, reply, scope, (st, o) => make(st, auditId, o), effect);
      return await finish(result, redactions);
    } finally {
      untime();
      signal.removeEventListener('abort', cancelled);
    }
  }

  /** Cleans and checks a reply. Whatever does not fit the reviewed schema is dropped whole, never passed on in part. */
  #project(op: Operation, reply: BrokerReply, scope: CursorScope, make: (s: Status, o: { error?: ToolError; warnings?: string[]; reply?: BrokerReply }) => Result, effect: boolean): { result: Result; redactions: number } {
    const refuse = (warning: string): { result: Result; redactions: number } => ({ result: make(effect ? 'unknown' : 'failed', { error: { code: effect ? 'UNKNOWN' : 'PROVIDER', retryable: false }, warnings: [warning] }), redactions: 0 });
    try {
      if (!isPlainObject(reply) || (reply.status as Status) === 'denied') return refuse('provider-shape');
      if (bytes(reply) > this.#limits.outputBytes) return refuse('output-size');
      const { next, ...rest } = reply;
      if (next !== undefined && (typeof next !== 'string' || !next || next.length > 2_048)) return refuse('provider-shape');
      const { value, redactions } = cleanValue(rest), clean = value as BrokerReply;
      const good = clean.status === 'ok' || clean.status === 'partial' || clean.status === 'pending';
      if (good ? clean.data === undefined : clean.error === undefined) return refuse('provider-shape');
      const error = clean.error && (effect ? { ...clean.error, retryable: false } : clean.error);
      const result = make(clean.status, { reply: { ...clean, ...(next === undefined ? {} : { next: 'cur_000000000000' }) }, ...(error ? { error } : {}), warnings: redactions ? ['redacted'] : [] });
      // The extra keys of a reply are lost in `make`; reject them instead of hiding them.
      if (Object.keys(reply).some((k) => !['status', 'data', 'evidenceRefs', 'observedAt', 'next', 'warnings', 'error'].includes(k))) return refuse('provider-shape');
      if (!validate(this.#d.registry.output(op), result).valid) return refuse('output-schema');
      // Issued only for a result that is really returned.
      return { result: next === undefined ? result : { ...result, next: this.#cursors.issue(scope, next) }, redactions };
    } catch { return refuse('provider-shape'); }
  }
}
