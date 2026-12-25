/**
 * One tool call, from arguments to receipt:
 * session, budget, registered and offered, closed input, a fresh decision for
 * this target, a stored audit record, then the broker, then cleaning and
 * checking what came back. Any step can stop the call and none can be skipped.
 */
import { isoTime, type Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isDenseArray, isPlainObject, validate, type Schema } from '../../../core/json-schema.ts';
import { CURSOR, hasEffect, MAX_WARNINGS, NO_REQUEST, REF, REQUEST_ID, STATUS_OF, type Action, type AuditPort, type BrokerPort, type BudgetPort, type Decision, type DecisionRecord, type EffectPort, type Envelope, type ErrorCode, type PolicyPort, type Result, type SessionPort, type TrustedSession, type Variant } from './contract.ts';
import { CursorStore, type CursorScope } from './cursors.ts';
import { narrow, type Registry, type Tool } from './registry.ts';
import { cleanValue, looksSecret } from './text.ts';
import { within } from './within.ts';

export interface Limits {
  readonly outstanding: number;
  readonly calls: number;
  readonly windowMs: number;
  readonly inputBytes: number;
  readonly outputBytes: number;
}
export const LIMITS: Limits = { outstanding: 8, calls: 120, windowMs: 60_000, inputBytes: 16_384, outputBytes: 65_536 };

export interface GatewayDeps {
  readonly registry: Registry;
  readonly session: SessionPort;
  readonly policy: PolicyPort;
  readonly broker: BrokerPort;
  readonly audit: AuditPort;
  readonly clock: Clock;
  /** 32 or more fresh characters. Injected so that tests can repeat. */
  readonly newId: () => string;
  readonly effects?: EffectPort;
  /** Shared by all connections of a project. `limits` counts only this one. */
  readonly budget?: BudgetPort;
  readonly limits?: Partial<Limits>;
}
/** `listed` is false for a name that is unknown or not offered. Both look the same to the caller. */
export interface CallOutcome { readonly listed: boolean; readonly result: Result }

/** The reference in a result whose decision could not be stored. */
export const UNRECORDED = 'ref_audit-not-recorded';
const REMEMBERED_REQUESTS = 4_096;
/** For each write to the audit port. A call may take this much longer than its deadline, twice at most. */
const AUDIT_MS = 5_000;
const NEVER = new AbortController().signal;
const bytes = (v: unknown): number => Buffer.byteLength(canonicalJson(v));

class Stopped extends Error { readonly why: 'timeout' | 'cancelled'; constructor(why: 'timeout' | 'cancelled') { super(why); this.why = why; } }

const RULES: Readonly<Record<string, string>> = { required: 'missing', additionalProperties: 'undeclared', type: 'type', const: 'value', enum: 'value', pattern: 'format', oneOf: 'value', anyOf: 'value' };
/** Names the rule and the field, using only field names that the schema itself declares. */
function faults(schema: Schema, input: unknown): string[] {
  const known = new Set<string>();
  const names = (s: unknown): void => {
    if (isDenseArray(s)) s.forEach(names);
    else if (isPlainObject(s)) for (const [k, v] of Object.entries(s)) { if (k === 'properties' && isPlainObject(v)) Object.keys(v).forEach((n) => known.add(n)); names(v); }
  };
  names(schema);
  const out = validate(schema, input).errors.map((e) => {
    const path = e.path.split('/').slice(1);
    if (e.keyword === 'required') path.push(/"([^"]+)"$/.exec(e.message)?.[1] ?? '');
    return ['input', RULES[e.keyword] ?? 'range', ...path.filter((p) => known.has(p) || /^\d{1,3}$/.test(p))].join('-').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).slice(0, 48).replace(/-+$/, '');
  });
  return [...new Set(out)].slice(0, MAX_WARNINGS);
}
const strings = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === 'string') out.push(v);
  else if (isDenseArray(v)) for (const x of v) strings(x, out);
  else if (isPlainObject(v)) for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
  return out;
};

type Extra = { warnings?: readonly string[]; retryable?: boolean; retryAfterMs?: number };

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
    this.#cursors = new CursorStore(deps.clock, () => `cur_${deps.newId()}`);
  }
  /** Provider calls not yet settled, including those whose caller has stopped waiting. */
  get outstanding(): number { return this.#outstanding; }
  onChange(fn: () => void): () => void { const a = this.#d.policy.onChange?.(fn), b = this.#d.session.onChange?.(fn); return () => { a?.(); b?.(); }; }

  #session(): TrustedSession | null {
    try { const s = this.#d.session.current(); return s && s.expiresAt > this.#d.clock.now() ? s : null; } catch { return null; }
  }
  #offers(s: TrustedSession, tool: string, variant?: string): boolean { try { return this.#d.policy.offers(s, tool, variant) === true; } catch { return false; } }

  /** What may be named to this session now. It grants nothing: every call is decided again. */
  discover(): readonly Tool[] {
    const s = this.#session();
    return s ? this.#d.registry.tools.flatMap((t) => (this.#offers(s, t.op.name) ? narrow(t, (v) => this.#offers(s, t.op.name, v)) ?? [] : [])) : [];
  }

  async invoke(name: string, args: unknown, signal: AbortSignal = NEVER): Promise<CallOutcome> {
    const { clock, registry, policy, audit } = this.#d, started = clock.now();
    const input = isPlainObject(args) ? args : {};
    const requestId = validate(REQUEST_ID, input['requestId'] ?? null).valid ? String(input['requestId']) : NO_REQUEST;
    const s = this.#session(), tool = registry.get(name), listed = !!s && !!tool && this.#offers(s, tool.op.name);
    let inputDigest: string, tooBig = false;
    try { inputDigest = digestJson(args ?? null); tooBig = bytes(args ?? null) > this.#limits.inputBytes; } catch { inputDigest = digestJson('unreadable'); tooBig = true; }
    let epoch = 'none', variant: Variant | undefined;
    try { if (s) epoch = policy.epoch(s); } catch { epoch = 'unknown'; }

    const record = (effect: Decision['effect'], reason: string): DecisionRecord => ({
      requestId, subject: s?.subject ?? 'none', project: s?.project ?? 'none', environment: s?.environment ?? 'none',
      tool: tool?.op.name ?? 'unregistered', variant: variant?.name ?? 'none', risk: variant?.risk ?? null,
      targetDigest: typeof input['target'] === 'string' && !tooBig ? digestJson(input['target']) : null, inputDigest, policyEpoch: epoch, effect, reason, at: isoTime(clock),
    });
    const fail = (code: ErrorCode, auditId: string, o: Extra = {}): Result => ({
      v: 1, requestId, status: STATUS_OF[code], evidenceRefs: [], observedAt: isoTime(clock), warnings: o.warnings ?? [], auditId,
      error: { code, retryable: o.retryable ?? false, ...(o.retryAfterMs === undefined ? {} : { retryAfterMs: o.retryAfterMs }) },
    });
    const unrecorded = (): CallOutcome => ({ listed, result: fail('UNAVAILABLE', UNRECORDED, { warnings: ['audit-unavailable'], retryable: true }) });
    /** Stores a decision. null means it could not be stored, so nothing may follow it. */
    const store = async (effect: Decision['effect'], reason: string): Promise<string | null> => {
      try { const id = await within(clock, AUDIT_MS, () => audit.decide(record(effect, reason))); return validate(REF, id).valid ? id : null; } catch { return null; }
    };
    const stop = async (reason: string, code: ErrorCode, o: Extra = {}, effect: Decision['effect'] = 'deny'): Promise<CallOutcome> => {
      const id = await store(effect, reason);
      return id === null ? unrecorded() : { listed, result: fail(code, id, o) };
    };

    if (!s) return stop('no-session', 'DENIED');
    // The budget comes first, so that probing for names costs as much as calling.
    this.#calls = this.#calls.filter((t) => t > started - this.#limits.windowMs);
    if (this.#calls.length >= this.#limits.calls) return stop('rate', 'THROTTLED', { retryable: true, retryAfterMs: this.#calls[0]! + this.#limits.windowMs - started });
    this.#calls.push(started);
    let wait: number | null;
    try { wait = this.#d.budget?.take(s) ?? null; } catch { return stop('budget-error', 'UNAVAILABLE', { warnings: ['budget-unavailable'], retryable: true }); }
    if (wait !== null) return stop('rate', 'THROTTLED', { warnings: ['project-budget'], retryable: true, retryAfterMs: wait });
    if (!tool || !listed) return stop('not-offered', 'DENIED');

    if (tooBig) return stop('input-size', 'INVALID', { warnings: ['input-size'] });
    if (strings(args).some(looksSecret)) return stop('input-secret', 'INVALID', { warnings: ['input-credential-refused'] });
    const { op } = tool, chosen = op.discriminator === null ? op.variants[0] : op.variants.find((v) => v.name === input[op.discriminator!]);
    if (!chosen) return stop('input-variant', 'INVALID', { warnings: faults(tool.wire.inputSchema, args) });
    variant = chosen;
    if (!this.#offers(s, op.name, chosen.name)) return stop('not-offered', 'DENIED');
    const wrong = faults(chosen.input, args);
    if (wrong.length) return stop('input-schema', 'INVALID', { warnings: wrong });
    if (chosen.windowHours !== null) {
      const w = input['window'] as { from: string; to: string }, real = (t: string): number => { const ms = Date.parse(t); return Number.isFinite(ms) && new Date(ms).toISOString() === t ? ms : NaN; }, from = real(w.from), to = real(w.to);
      if (!(from < to && to - from <= chosen.windowHours * 3_600_000)) return stop('input-window', 'INVALID', { warnings: ['input-range-window'] });
    }
    const subject = digestJson([s.subject, s.project, s.environment, s.policyRevision, s.credentialGeneration, s.expiresAt]);
    const key = `${subject}:${requestId}`, seen = this.#requests.get(key), same = digestJson([op.name, args]);
    if (seen !== undefined && seen !== same) return stop('request-id-reused', 'INVALID', { warnings: ['input-request-id-reused'] });
    this.#requests.delete(key); this.#requests.set(key, same);
    if (this.#requests.size > REMEMBERED_REQUESTS) this.#requests.delete(this.#requests.keys().next().value!);
    if (this.#outstanding >= this.#limits.outstanding) return stop('outstanding', 'THROTTLED', { retryable: true, retryAfterMs: 1_000 });

    // Taken before the first wait, so that calls that come together cannot pass the limit together.
    let place: (() => void) | null;
    try { place = this.#d.budget ? this.#d.budget.hold(s) : () => {}; } catch { place = null; }
    if (!place) return stop('outstanding', 'THROTTLED', { warnings: ['project-budget'], retryable: true, retryAfterMs: 1_000 });
    this.#outstanding++;
    const leave = (): void => { this.#outstanding--; place(); };
    let sending = false;
    const ctl = new AbortController(), effect = hasEffect(chosen.risk);
    const action: Action = { tool: op.name, variant: chosen.name, risk: chosen.risk, target: String(input['target']), refs: [...new Set(strings(input).filter((x) => validate(REF, x).valid && x !== input['target']))].sort(), inputDigest };
    let halt!: (e: Stopped) => void;
    const halted = new Promise<never>((_, reject) => { halt = reject; });
    halted.catch(() => {});
    const cancelled = (): void => { halt(new Stopped('cancelled')); ctl.abort(); };
    if (signal.aborted) cancelled(); else signal.addEventListener('abort', cancelled, { once: true });
    const asked = typeof input['deadlineMs'] === 'number' ? input['deadlineMs'] : chosen.deadlineMs;
    const untime = clock.after(Math.min(asked, chosen.deadlineMs), () => { halt(new Stopped('timeout')); ctl.abort(); });
    try {
      let decision: Decision;
      try { decision = await Promise.race([Promise.resolve(policy.authorize(s, action)), halted]); } catch (e) {
        if (e instanceof Stopped) return await stop(e.why, 'TIMEOUT', { warnings: [e.why], retryable: true });
        return await stop('policy-error', 'UNAVAILABLE', { warnings: ['policy-unavailable'], retryable: true });
      }
      // `allow` is compared exactly: a missing or misspelt decision is a refusal.
      if (decision?.effect !== 'allow') {
        const approval = decision?.effect === 'needs-approval';
        return await stop(typeof decision?.reason === 'string' ? decision.reason : 'policy', 'DENIED', { warnings: approval ? ['approval-required'] : [] }, approval ? 'needs-approval' : 'deny');
      }
      const { requestId: _r, v: _v, deadlineMs: _d, page, ...rest } = input, asPage = isPlainObject(page) ? page : {}, { cursor, ...filter } = asPage;
      const scope: CursorScope = { subject, epoch, query: digestJson([op.name, rest, filter]) };
      let position: string | null = null;
      if (typeof cursor === 'string' && (position = this.#cursors.redeem(scope, cursor)) === null) return await stop('cursor', 'STALE', { warnings: ['cursor-expired'] });

      const auditId = await store('allow', decision.reason);
      if (auditId === null) return unrecorded();
      const finish = async (r: Result, brokerAuditId: string | null = null, redactions = 0): Promise<CallOutcome> => {
        try {
          await within(clock, AUDIT_MS, () => audit.finish(auditId, { status: r.status, code: r.error?.code ?? null, resultDigest: digestJson(r), brokerAuditId, durationMs: clock.now() - started, redactions }));
          return { listed, result: r };
        } catch {
          // The call may have happened. Without a receipt its result is withheld.
          return { listed, result: fail(effect ? 'UNKNOWN' : 'UNAVAILABLE', auditId, { warnings: ['audit-incomplete'], retryable: !effect }) };
        }
      };
      /** Access can end while a decision or a provider call is under way. */
      const lost = (): boolean => {
        const now = this.#session();
        try { return now !== s || policy.epoch(now) !== epoch || !this.#offers(now, op.name, chosen.name); } catch { return true; }
      };
      if (lost()) return await finish(fail('DENIED', auditId, { warnings: ['access-changed'] }));
      if (effect && !this.#d.effects) return await finish(fail('UNAVAILABLE', auditId, { warnings: ['effects-disabled'] }));

      const envelope: Envelope = { tool: op.name, input: structuredClone(position === null ? input : { ...input, page: { ...asPage, cursor: position } }) };
      let reply: Result;
      try {
        if (ctl.signal.aborted) return await finish(fail('TIMEOUT', auditId, { warnings: ['not-sent'], retryable: true }));
        sending = true;
        const sent = (async () => (effect ? this.#d.effects!.submit(envelope, action, s, auditId) : this.#d.broker.call(envelope, s, ctl.signal)))();
        // Counted until it settles, so that a hung provider cannot pile up calls.
        sent.then(leave, leave);
        reply = await Promise.race([sent, halted]);
      } catch (e) {
        // After a possible write nobody knows the outcome, so a retry is not offered.
        const why = e instanceof Stopped ? e.why : 'provider-error';
        return await finish(effect ? fail('UNKNOWN', auditId, { warnings: [why] }) : fail(e instanceof Stopped ? 'TIMEOUT' : 'PROVIDER', auditId, { warnings: [why], retryable: true }));
      }
      if (lost()) return await finish(fail(effect ? 'UNKNOWN' : 'DENIED', auditId, { warnings: ['access-changed'] }));

      /** Cleans and checks a reply. Whatever does not fit the reviewed schema is dropped whole, never passed on in part. */
      const refuse = (warning: string): Promise<CallOutcome> => finish(fail(effect ? 'UNKNOWN' : 'PROVIDER', auditId, { warnings: [warning] }));
      let result: Result, redactions: number, brokerAuditId: string;
      try {
        // An answer to another request is a mix-up, whatever it holds.
        if (!isPlainObject(reply) || reply['requestId'] !== requestId || !validate(REF, reply['auditId'] ?? null).valid) return await refuse('provider-shape');
        if (bytes(reply) > this.#limits.outputBytes) return await refuse('output-size');
        const clean = cleanValue(reply), r = clean.value as Result, next = reply.next;
        redactions = clean.redactions; brokerAuditId = reply.auditId;
        const warnings = [...new Set([...(redactions ? ['redacted'] : []), ...r.warnings])].slice(0, MAX_WARNINGS);
        // The broker's own record is evidence. The audit id is always the one of this decision.
        const evidenceRefs = [...new Set([reply.auditId, ...r.evidenceRefs])].slice(0, 50);
        result = { ...r, warnings, evidenceRefs, auditId, ...(next === undefined ? {} : { next: 'cur_0000000000000000' }), ...(r.error && effect && r.error.code !== 'THROTTLED' ? { error: { ...r.error, retryable: false } } : {}) };
        if (!validate(chosen.output, result).valid || (next !== undefined && !validate(CURSOR, next).valid)) return await refuse('output-schema');
        // Issued only for a result that is really returned.
        if (next !== undefined) result = { ...result, next: this.#cursors.issue(scope, next) };
      } catch { return await refuse('provider-shape'); }
      const done = await finish(result, brokerAuditId, redactions);
      // Access can also end while the receipt is stored.
      return lost() ? { listed, result: fail(effect ? 'UNKNOWN' : 'DENIED', auditId, { warnings: ['access-changed'] }) } : done;
    } finally {
      if (!sending) leave();
      untime();
      signal.removeEventListener('abort', cancelled);
    }
  }
}
