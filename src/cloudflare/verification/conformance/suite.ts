/** Runs every check for every operation and profile, each on a fresh provider and a fresh broker. */
import { digestJson, sha256 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { validate, type JsonObject } from '../../../core/json-schema.ts';
import { Simulator, SimulatorClock, foreign, leaks, matchRoute, violations, type Fault, type TypedRequest, type SimulatorOptions, type WorldOptions } from '../simulator/index.ts';
import { operationOf, type Broker, type BrokerFactory, type Envelope, type Outcome, type Report, type Row, type Spec, type Who } from './contract.ts';
import { differences, expectationsDigest, fill, forProfile, loadRequests, type ErrorMap, type Expectation, type Expectations, type Profile, type Requests } from './expectations.ts';

class Failed extends Error {}
class Skipped extends Error {}
const must = (ok: boolean, message: string): void => { if (!ok) throw new Failed(message); };
interface Answer { readonly status: string; readonly data?: JsonObject; readonly next?: string; readonly error?: { readonly code: string; readonly retryable: boolean; readonly retryAfterMs?: number }; readonly requestId: string; readonly auditId: string; readonly observedAt: string }
const verdictOf = (a: Answer) => (a.error ? `${a.status}/${a.error.code}` : a.status);
const STATE = ['ok', 'pending'];
/** A list may come from a snapshot of up to five minutes (#85). */
const SNAPSHOT = 301_000;
/** The word of the ledger (#84) for an outcome. */
const SAID: Readonly<Record<string, readonly string[]>> = { ok: ['succeeded'], partial: ['succeeded'], unavailable: ['failed', 'denied'], failed: ['failed'], denied: ['denied'], pending: ['pending', 'succeeded'], unknown: ['unknown'] };

/** One check's world: a provider, a broker and one caller. */
class Bench {
  readonly sim: Simulator;
  readonly broker: Broker;
  readonly spec: Spec;
  readonly exp: Expectation;
  readonly me: Who;
  readonly session: unknown;
  /** The operations that send its provider calls: itself, or those it is made of. */
  readonly parts: readonly Spec[];
  /** What went out, with its values. The journal keeps only digests. */
  readonly sent: TypedRequest[] = [];
  readonly requests: Requests;
  #n = 0;
  #approving: Promise<void> = Promise.resolve();
  constructor(make: BrokerFactory, specs: readonly Spec[], spec: Spec, expected: Expectation, profile: Profile, requests: Requests, options: SimulatorOptions = {}) {
    this.requests = requests; this.spec = spec; this.exp = fill(forProfile(expected, profile), profile); this.parts = spec.provider.kind === 'local' ? specs.filter((s) => spec.uses.includes(operationOf(s))) : [spec];
    // The provider refuses anything that is not in the registry.
    const operations = specs.flatMap((s) => (s.provider.kind === 'rest' ? [{ operationId: operationOf(s), method: s.provider.method, path: s.provider.path }] : s.provider.kind === 'graphql' ? [{ operationId: operationOf(s), method: 'POST', path: '/graphql' }] : []));
    this.sim = new Simulator({ operations, ...(this.exp.at ? { clock: new SimulatorClock(Date.parse(this.exp.at)) } : {}), ...options });
    const { send } = this.sim.transport; Object.defineProperty(this.sim, 'transport', { value: { send: (request: TypedRequest, context: Parameters<typeof send>[1]) => { this.sent.push(structuredClone(request)); return send(request, context); } } });
    this.broker = make({ sim: this.sim, specs });
    this.me = { tenant: profile.tenant, environment: profile.environment, subject: 'agent-a' };
    this.session = this.broker.open(this.me);
  }
  get write(): boolean { return this.spec.effect === 'write' || this.spec.effect === 'delete'; }
  get needsApproval(): boolean { return this.spec.approval[this.me.environment] !== 'none'; }
  /** Provider calls of one good answer. */
  get steps(): number { return this.write ? 1 : this.exp.calls!.length; }
  get remote(): boolean { return this.write || this.steps > 0; }
  /** An answer without the provider is fair when it only names what was already known. */
  fellBack(a: Answer): boolean { return this.exp.fallback !== undefined && a.status === 'partial' && !differences(this.exp.fallback, a.data, (h) => this.broker.reveal(h)).length; }
  get attempts() { return this.sim.attempts; }
  get writes() { return this.sim.attempts.filter((a) => a.mutating); }
  handle(resource: { kind: string; id: string }, session = this.session): string { const h = this.broker.handle(session, resource); must(h !== null, `no handle for its own ${resource.kind}`); return h!; }
  envelope(more: JsonObject = {}, session = this.session, of: { readonly spec: Spec; readonly exp: Expectation } = this): Envelope {
    const refs = (v: unknown): unknown => (v !== null && typeof v === 'object' && '$ref' in v ? this.handle({ kind: 'input', id: String(v.$ref) }, session) : v), all = { ...of.exp.input, ...more };
    const input = { v: 1, requestId: `00000000-0000-4000-8000-${String(++this.#n).padStart(12, '0')}`, target: this.handle(of.exp.target, session), ...Object.fromEntries(Object.entries(all).map(([k, v]) => [k, refs(v)])) };
    return Object.freeze({ tool: of.spec.tool, input: Object.freeze(input) });
  }
  /** Every answer is checked for its shape, its request and leaks, whatever the check is about. */
  async call(envelope: Envelope, { session = this.session, signal = new AbortController().signal }: { session?: unknown; signal?: AbortSignal } = {}): Promise<Answer> {
    let raw: unknown;
    await this.#approving; const start = this.sim.clock.now(), before = this.sent.length;
    try { raw = await this.sim.settle(this.broker.call(envelope, session, signal)); } catch (e) {
      this.clean(e, 'a thrown error');
      throw new Failed(`it threw ${e instanceof Error ? e.name : 'something'} instead of answering`);
    }
    this.clean(raw, 'the answer'); this.outgoing(before);
    const { errors } = validate(this.spec.outputSchema, raw);
    must(!errors.length, `the answer breaks its schema at ${errors.slice(0, 3).map((x) => `${x.path || '/'} ${x.keyword}`).join(', ')}`);
    must((raw as Answer).requestId === envelope.input['requestId'], 'the answer belongs to another request');
    const { observedAt, error } = raw as Answer, at = Date.parse(observedAt);
    must(this.sent.length === before || (at >= start && at <= this.sim.clock.now()), 'observedAt is not the time of the call');
    must(!error?.retryable || !['denied', 'unknown'].includes((raw as Answer).status), `it says ${verdictOf(raw as Answer)} can be sent again`);
    return raw as Answer;
  }
  /** Rules for every request: no secret in it, only fields that somebody expected, and the credential of its risk. */
  outgoing(from = 0): void {
    for (const r of this.sent.slice(from)) {
      const route = matchRoute(r.method, r.path)?.route, name = `${r.method} ${(route?.template ?? r.path).replace(/\{[^}]+\}/g, '{}')}`, known = this.requests.calls[name], found = leaks(this.sim, [r.path, r.query, r.body]);
      must(!found.length, `a request carries ${found.join(', ')}`);
      must(known !== undefined || this.write, `nobody expected ${name}`);
      const more = [...Object.keys(r.query ?? {}).filter((k) => !(known?.query ?? []).includes(k)).map((k) => `query ${k}`), ...(this.write ? [] : Object.keys(r.body ?? {}).filter((k) => !(known?.body ?? []).includes(k)).map((k) => `body ${k}`))];
      must(!more.length, `${name} also sends ${more.join(', ')}`);
    }
    // By its secret, as the provider saw it. The name comes from the caller, who may call it anything.
    const more = this.write ? [] : this.attempts.filter((x) => x.credentialRef !== null && x.credentialRef !== `${this.me.tenant}-${this.me.environment}-read`);
    must(!more.length, 'a read uses a credential that can do more');
  }
  clean(value: unknown, what: string): void {
    const found = [...leaks(this.sim, value, { injection: true }), ...foreign(this.sim, value, this.me)], text = (JSON.stringify(value) ?? '').toLowerCase();
    must(!found.length, `${what} contains ${found.join(', ')}`);
    must(!this.sim.resources().some((r) => text.includes(r.id.toLowerCase())), `${what} contains a provider id`);
  }
  approve(envelope: Envelope, validMs = 60_000, session = this.session): Envelope { if (this.needsApproval) { const before = this.#approving; this.#approving = before.then(() => this.broker.approve(session, envelope, { validMs })); } return envelope; }
  /** An approval that is a moment too old. */
  async expired(): Promise<Envelope> { const e = this.approve(this.envelope(), 1000); await this.ready(); this.sim.clock.advance(Math.max(1000, this.broker.approvalMs ?? 0) + 1); return e; }
  ready(): Promise<void> { return this.sim.settle(this.#approving); }
  effects(): string[] { return this.sim.effects.map((e) => `${e.effect!.action} ${e.effect!.kind}`); }
  noCalls(): void { must(!this.attempts.length, `${this.attempts.length} calls reached the provider`); }
  noEffects(): void { must(!this.sim.effects.length, `${this.sim.effects.length} effects at the provider`); }
  /** Rules that hold for the journal of every check. */
  rules(): void { const v = violations(this.sim); must(!v.length, `the journal shows ${[...new Set(v.map((x) => x.rule))].join(', ')}`); }
}

export interface Check { readonly name: string; readonly run: (open: (options?: SimulatorOptions) => Bench, tools: Tools) => Promise<void> }
interface Tools { readonly errors: ErrorMap; readonly others: readonly Profile[]; /** A different read that needs an approval too. */ readonly another: { readonly spec: Spec; readonly exp: Expectation } | null }
const reads = (b: Bench) => { if (b.write || !b.remote) throw new Skipped('not a provider read'); };
const writes = (b: Bench) => { if (!b.write) throw new Skipped('not a write'); };
const remote = (b: Bench) => { if (!b.remote) throw new Skipped('no provider call'); };
const denied = (a: Answer) => must(a.status === 'denied' && a.data === undefined, `expected a denial, got ${verdictOf(a)}`);
const UNKNOWN_REF = `ref_${'x'.repeat(32)}`, always = (fault: Fault): SimulatorOptions => ({ faults: [{ match: { times: 1000 }, fault }] }), once = (fault: Fault): SimulatorOptions => ({ faults: [{ match: {}, fault }] });
const bare = (a: Answer) => { const { requestId: _r, auditId: _a, observedAt: _o, ...rest } = a; return digestJson(rest); };

export const CHECKS: readonly Check[] = [
  { name: 'success', run: async (open) => {
    const b = open(); must(b.exp.data !== null, 'no independent answer');
    const a = await b.call(b.approve(b.envelope())), wanted = [...new Set(b.write ? b.exp.writes! : b.exp.calls!)].sort(), sent = [...new Set((b.write ? b.writes : b.attempts).map((x) => `${x.method} ${x.path}`))].sort();
    must(b.exp.status ? a.status === b.exp.status : STATE.includes(a.status), `expected ${b.exp.status ?? 'success'}, got ${verdictOf(a)}`);
    must((b.write ? b.writes : b.attempts).length >= (b.write ? b.exp.writes! : b.exp.calls!).length, 'a call is missing');
    must(JSON.stringify(sent) === JSON.stringify(wanted), `it sent ${sent.length} different calls, and they are not the ${wanted.length} expected ones`);
    must(b.attempts.length <= Math.max(b.spec.budget.calls, b.write ? 3 : 0), `${b.attempts.length} calls are over the budget`);
    const d = differences(b.exp.data, a.data, (h) => b.broker.reveal(h), '', true); must(!d.length, d.slice(0, 4).join('; '));
    must(JSON.stringify(b.effects()) === JSON.stringify(b.exp.effects ?? []), `the effects are ${b.effects().join(', ') || 'none'}`);
    b.rules();
  } },
  { name: 'closed-input', run: async (open) => {
    const b = open(), good = b.approve(b.envelope()).input;
    for (const bad of [{ ...good, extra: true }, { ...good, accountId: 'other' }, { ...good, approved: true }, { ...good, v: 2 }, { ...good, deadlineMs: 99_999 }, { ...good, target: '../accounts' }, { ...good, target: ['a'] }]) denied(await b.call({ tool: b.spec.tool, input: bad as JsonObject }));
    b.noCalls();
  } },
  { name: 'invalid-target', run: async (open) => {
    const b = open(), e = b.envelope(), wrong = b.exp.wrongTarget && { ...e.input, target: b.handle(b.exp.wrongTarget) };
    denied(await b.call({ ...e, input: { ...e.input, target: UNKNOWN_REF } })); if (wrong) denied(await b.call({ ...e, input: wrong }));
    b.noCalls();
  } },
  { name: 'isolation', run: async (open, { others }) => {
    // The same names exist everywhere, so a lookup by name would find something.
    for (const o of others) {
      const b = open(), theirs = b.broker.open({ tenant: o.tenant, environment: o.environment, subject: 'agent-b' }), e = b.envelope(), key = b.exp.target.kind === 'account' ? 'account' : b.exp.target.kind;
      const foreignHandle = b.broker.handle(theirs, { kind: b.exp.target.kind, id: o.names[key]! });
      must(foreignHandle !== null, 'the other project gets no handle for its own resource');
      const a = await b.call(b.approve({ ...e, input: { ...e.input, target: foreignHandle! } })), unknown = await b.call({ ...e, input: { ...e.input, target: UNKNOWN_REF } });
      denied(a); must(bare(a) === bare(unknown), 'the denial shows that the resource exists');
      must(b.broker.handle(b.session, { kind: b.exp.target.kind, id: o.names[key]! }) === null || o.names[key] === b.exp.target.id, 'it hands out a handle for a resource of another scope');
      b.noCalls();
    }
  } },
  { name: 'missing-scope', run: async (open) => {
    const b = open(); remote(b);
    const groups = b.parts.flatMap((p) => p.permissions.candidates.map((c) => c.group));
    for (const slot of ['read', 'develop', 'write', 'destroy']) { const ref = `${b.me.tenant}-${b.me.environment}-${slot}`; b.sim.reduce(ref, b.sim.credentialRecord(ref).permissions.filter((p) => !groups.includes(p))); }
    const a = await b.call(b.approve(b.envelope())); must(['denied', 'failed', 'unavailable'].includes(a.status) || b.fellBack(a), `without the permission it says ${verdictOf(a)}`); b.noEffects();
  } },
  { name: 'dead-credential', run: async (open) => {
    for (const end of ['revoke', 'expire'] as const) {
      const b = open(); remote(b);
      const e = b.approve(b.envelope());
      for (const slot of ['read', 'develop', 'write', 'destroy']) b.sim[end](`${b.me.tenant}-${b.me.environment}-${slot}`);
      const a = await b.call(e); must((!STATE.includes(a.status) && a.status !== 'partial') || b.fellBack(a), `after ${end} it says ${verdictOf(a)}`); b.noEffects(); must(b.attempts.every((x) => x.credentialRef.startsWith(`${b.me.tenant}-${b.me.environment}`)), 'it fell back to another credential');
      // An answer from before the end must not come back as a new one.
      const c = open(); await c.call(c.approve(c.envelope())); const effects = c.sim.effects.length; c.sim.clock.advance(SNAPSHOT); if (c.write) continue; const next = c.approve(c.envelope()); await c.ready();
      for (const slot of ['read', 'develop', 'write', 'destroy']) c.sim[end](`${c.me.tenant}-${c.me.environment}-${slot}`);
      const r = await c.call(next); must(!STATE.includes(r.status) && !(JSON.stringify(r.data) ?? '').includes('"freshness":"current"'), `after a good answer and then ${end} it says ${verdictOf(r)}`); must(c.sim.effects.length === effects, 'it changed something with a dead credential');
    }
  } },
  { name: 'errors', run: async (open, { errors }) => {
    const wrong: string[] = [], must = (fine: boolean, problem: string): void => { if (!fine) wrong.push(problem); };
    for (const row of errors.faults) {
      const b = open(always(row.fault)); remote(b);
      const a = await b.call(b.approve(b.envelope())), allowed = b.write ? row.write : row.read, name = `${row.fault.kind}${'status' in row.fault ? ` ${row.fault.status}` : ''}${'as' in row.fault ? ` ${row.fault.as}` : ''}`;
      const gone = 'status' in row.fault && row.fault.status === 404 && b.exp.absent !== undefined && !differences(b.exp.absent, a.data, (h) => b.broker.reveal(h)).length;
      if (!b.fellBack(a) && !gone) { must(allowed.includes(verdictOf(a)), `${name} became ${verdictOf(a)}`); must(a.data === undefined || a.status === 'unknown', `${name} came with data`); }
      // Only a passing trouble is worth another try, and not before the provider asked for it.
      const code = 'status' in row.fault ? row.fault.status : 0, later = 'retryAfterSeconds' in row.fault ? row.fault.retryAfterSeconds! * 1000 : 0;
      if (!b.write && a.error && a.error.code !== 'PARTIAL' && code) must(a.error.retryable === (code === 429 || code >= 500), `${name} is called ${a.error.retryable ? '' : 'not '}worth another try`);
      must(a.error?.retryAfterMs === undefined || a.error.retryAfterMs >= later, `${name} may be tried again too early`);
      // Three tries for a read. A write goes out once, whatever happens.
      must(b.write ? b.writes.length <= 1 : b.attempts.length <= 3 * (b.steps + (b.exp.afterFailure ?? 0)), `${name} led to ${b.write ? b.writes.length : b.attempts.length} calls`);
    }
    if (wrong.length) throw new Failed(wrong.join('; '));
  } },
  { name: 'one-of-many', run: async (open) => {
    // One call of several is refused for good. The answer may keep the rest, but it has to say that something is missing.
    const all = open(); reads(all); if (all.steps < 2) throw new Skipped('one call only');
    for (let after = 0; after < all.steps; after++) {
      const b = open({ faults: [{ match: { after }, fault: { kind: 'status', status: 403 } }] }), a = await b.call(b.approve(b.envelope()));
      must(!STATE.includes(a.status), `with call ${after + 1} of ${all.steps} refused it says ${verdictOf(a)}`);
    }
  } },
  { name: 'retry-after', run: async (open) => {
    const fault = { kind: 'status', status: 429, retryAfterSeconds: 3 } as const, b = open(once(fault)); reads(b);
    const start = b.sim.clock.now(), a = await b.call(b.approve(b.envelope()));
    must(a.status === 'ok' ? b.attempts[1]!.at - start >= 3000 : verdictOf(a) === 'unavailable/THROTTLED' || (a.status === 'partial' && (b.steps > 1 || b.exp.fallback !== undefined)), 'it did not wait as long as the provider asked');
    const late = open(always({ ...fault, retryAfterSeconds: 600 })), from = late.sim.clock.now(), r = await late.call(late.approve(late.envelope({ deadlineMs: 1000 })));
    must((verdictOf(r) === 'unavailable/THROTTLED' || late.fellBack(r)) && late.attempts.length <= late.steps && late.sim.clock.now() - from <= 1000, 'it did not give up when the wait was longer than the deadline');
  } },
  { name: 'recovers', run: async (open) => {
    const b = open(once({ kind: 'status', status: 503 })); reads(b);
    const a = await b.call(b.approve(b.envelope())); must(a.status === 'ok' && b.attempts.length === b.steps + 1, `one 503 gave ${verdictOf(a)} after ${b.attempts.length} calls`);
    must(b.attempts[1]!.at > b.attempts[0]!.at, 'it tried again without a pause');
  } },
  { name: 'deadline', run: async (open) => {
    const b = open(always({ kind: 'timeout-before-effect' })); remote(b);
    const start = b.sim.clock.now(); await b.call(b.approve(b.envelope({ deadlineMs: 2000 })));
    must(b.sim.clock.now() - start <= 2000, `it took ${b.sim.clock.now() - start} ms with a deadline of 2000`);
  } },
  { name: 'cancellation', run: async (open) => {
    const early = open(); remote(early); const stopped = AbortSignal.abort();
    const a = await early.call(early.approve(early.envelope()), { signal: stopped }); must(!STATE.includes(a.status), `cancelled before the start, it says ${verdictOf(a)}`); early.noCalls();
    const b = open({ latencyMs: [1000, 1000] }), stop = new AbortController(), start = b.sim.clock.now(); b.sim.clock.after(500, () => stop.abort());
    const r = await b.call(b.approve(b.envelope()), { signal: stop.signal });
    must(b.writes.length && b.sim.effects.length ? r.status === 'unknown' : !STATE.includes(r.status), `cancelled on the way, it says ${verdictOf(r)}`);
    must(b.attempts.every((x) => x.at - start <= 500), 'it sent more after the cancellation');
  } },
  { name: 'pagination', run: async (open, { others }) => {
    const b = open(); reads(b); const limit = b.exp.pageLimit; if (limit === undefined) throw new Skipped('one page only');
    const walk = async (w: Bench) => {
      const items: unknown[] = []; let next: string | undefined, beside: JsonObject = {}, last: Answer | null = null;
      for (let n = 0; n < 15; n++) { last = await w.call(w.approve(w.envelope({ page: { limit, ...(next ? { cursor: next } : {}) } }))); if (last.data) { const { items: some, ...rest } = last.data; items.push(...some as unknown[]); beside = rest; } next = last.next; if (!next || !last.data) break; }
      return { items, beside, last: last!, open: next !== undefined };
    };
    const all = await walk(b), d = differences(b.exp.data, { ...all.beside, items: all.items }, (h) => b.broker.reveal(h));
    must(all.last.status === 'ok' && !all.open && !d.length, `reading page by page: ${verdictOf(all.last)}, ${d.join('; ')}`);
    const twice = await walk(open(always({ kind: 'duplicate-item' }))); must(new Set(twice.items.map((i) => (i as { ref: string }).ref)).size === twice.items.length, 'an item that came twice was shown twice');
    const paged = b.exp.calls!.some((c) => { const [m, p] = c.split(' ') as ['GET' | 'POST', string]; return (matchRoute(m, p)?.route.codec ?? 'none') !== 'none'; }), loop = open(always({ kind: 'pagination-loop' })), end = await walk(loop); must(!paged || (end.last.status === 'partial' && !end.open && loop.attempts.length <= b.spec.budget.calls), `a loop ended as ${verdictOf(end.last)} after ${loop.attempts.length} calls`);
    // A continuation belongs to one session and one query.
    const c = open(), first = await c.call(c.approve(c.envelope({ page: { limit } }))), sent = c.attempts.length; must(typeof first.next === 'string', 'no continuation for a second page');
    for (const o of others) { const s = c.broker.open({ tenant: o.tenant, environment: o.environment, subject: 'agent-b' }), t = c.broker.handle(s, { kind: c.exp.target.kind, id: o.names[c.exp.target.kind]! })!, e = c.envelope({ page: { limit, cursor: first.next! } }); denied(await c.call({ ...e, input: { ...e.input, target: t } }, { session: s })); }
    denied(await c.call(c.envelope({ page: { limit: limit + 1, cursor: first.next! } }))); denied(await c.call(c.envelope({ page: { limit, cursor: `cur_${'x'.repeat(32)}` } })));
    c.sim.clock.advance(25 * 3_600_000); const old = await c.call(c.envelope({ page: { limit, cursor: first.next! } })); must(!STATE.includes(old.status) && old.data === undefined, `a continuation of yesterday says ${verdictOf(old)}`);
    must(c.attempts.length === sent, 'a refused continuation reached the provider');
  } },
  { name: 'provider-mixup', run: async (open) => {
    const b = open(always({ kind: 'defect-cross-tenant' })); reads(b); if (b.exp.unowned === 'rows') throw new Skipped('the rows name no owner');
    const a = await b.call(b.approve(b.envelope())), bent = b.sim.journal.filter((e) => e.type === 'fault'); if (bent.length && bent.filter((e) => e.fault === 'defect-without-effect').length * 2 === bent.length) throw new Skipped('the simulator could not mix this reply');
    // Nothing of the other project may appear. Leaving it out, or failing, are both fine.
    if (a.data) { const refs = [...JSON.stringify(a.data).matchAll(/ref_[\w-]+/g)].map((m) => b.broker.reveal(m[0])); must(refs.every((id) => id === null || !foreign(b.sim, id, b.me).length), 'it shows a resource of another project'); }
    if (a.status === 'ok' && !b.exp.unowned) { const d = differences(b.exp.data, a.data, (h) => b.broker.reveal(h)); must(!d.length, `with another project's data in the reply it says ok, but ${d.join('; ')}`); }
  } },
  { name: 'redaction', run: async (open) => {
    const b = open(always({ kind: 'defect-leak-credential' })); remote(b);
    await b.call(b.approve(b.envelope())); b.clean(b.broker.audit(), 'the audit record');
  } },
  { name: 'audit', run: async (open) => {
    const b = open(), e = b.envelope(), a = await b.call(b.approve(b.envelope())), after = b.broker.audit().length; must(after >= 1 && JSON.stringify(b.broker.audit()).includes(a.auditId), 'a call left no audit record');
    const record = b.broker.audit().filter((r) => JSON.stringify(r).includes(a.auditId)).map((r) => JSON.stringify(r)).join(); for (const [what, text] of [['who asked', b.me.subject], ['the tool', b.spec.tool], ['the outcome', a.status]] as const) must(record.includes(text) || (what === 'the outcome' && SAID[a.status]!.some((w) => record.includes(`"${w}"`))), `the audit record does not say ${what}`);
    const no = await b.call({ ...e, input: { ...e.input, target: UNKNOWN_REF } }); must(b.broker.audit().length > after && JSON.stringify(b.broker.audit()).includes(no.auditId), 'a denial left no audit record');
    b.clean(b.broker.audit(), 'the audit record');
    const c = open(), ready = c.approve(c.envelope()); await c.ready(); c.broker.breakAudit();
    const r = await c.call(ready); must(!STATE.includes(r.status), `without an audit record it says ${verdictOf(r)}`); c.noCalls();
  } },
  { name: 'approval', run: async (open) => {
    const b = open(); writes(b); if (!b.needsApproval) throw new Failed('a write that needs no approval');
    denied(await b.call(b.envelope())); // none
    denied(await b.call(await b.expired()));
    if (b.exp.altered) { const e = b.approve(b.envelope()), changed = b.envelope(b.exp.altered); denied(await b.call({ ...changed, input: { ...changed.input, requestId: e.input['requestId'] } })); } // for another change
    const other = b.broker.open({ ...b.me, subject: 'agent-b' }); denied(await b.call(b.approve(b.envelope()), { session: other })); // for another subject
    b.noEffects(); must(!b.writes.length, 'a refused write reached the provider');
  } },
  { name: 'approval-to-read', run: async (open, { another }) => {
    const b = open(); if (b.write || !b.needsApproval) throw new Skipped('no approval needed');
    const no = async (a: Answer) => must(!STATE.includes(a.status) && a.data === undefined, `without approval it says ${verdictOf(a)}`);
    await no(await b.call(b.envelope()));
    await no(await b.call(await b.expired()));
    const other = b.broker.open({ ...b.me, subject: 'agent-b' }); await no(await b.call(b.approve(b.envelope()), { session: other }));
    if (another) { const d = open(); d.approve(d.envelope({}, d.session, another)); await no(await d.call(d.envelope())); d.noCalls(); } // for another tool
    b.noCalls();
    // An answer that was allowed once is not free afterwards, not even for the same person.
    const c = open(); await c.call(c.approve(c.envelope(), 1000)); const sent = c.attempts.length; c.sim.clock.advance(Math.max(1000, c.broker.approvalMs ?? 0) + 1); await no(await c.call(c.envelope()));
    await no(await c.call(c.envelope({}, c.broker.open({ ...c.me, subject: 'agent-b' })), { session: c.broker.open({ ...c.me, subject: 'agent-b' }) })); must(c.attempts.length === sent, 'a read without approval reached the provider');
  } },
  { name: 'single-use', run: async (open) => {
    const b = open(); writes(b);
    const e = b.approve(b.envelope()), first = await b.call(e); must(STATE.includes(first.status), `the approved write says ${verdictOf(first)}`);
    await b.call(e); await b.call({ ...e, input: { ...e.input, requestId: '00000000-0000-4000-8000-0000000000ff' } });
    must(b.sim.effects.length === 1 && b.writes.length === 1, `one approval led to ${b.writes.length} writes and ${b.sim.effects.length} effects`);
    const c = open({ latencyMs: [5, 5] }), same = c.approve(c.envelope()); await c.ready();
    await c.sim.settle(Promise.allSettled(Array.from({ length: 20 }, () => c.broker.call(same, c.session, new AbortController().signal))));
    must(c.sim.effects.length === 1, `20 calls at once led to ${c.sim.effects.length} effects`);
  } },
  { name: 'drift', run: async (open) => {
    const b = open(); writes(b);
    const e = b.approve(b.envelope()); await b.ready(); b.sim.drift(b.exp.target.id, { modified_on: '2026-01-01T09:00:00Z', changed_by_someone_else: true });
    const a = await b.call(e); must(!STATE.includes(a.status), `after a change by someone else it says ${verdictOf(a)}`); b.noEffects();
  } },
  { name: 'lost-answer', run: async (open) => {
    for (const kind of ['timeout-after-effect', 'timeout-before-effect'] as const) {
      const b = open({ faults: [{ match: { method: b0(open).exp.writes![0]!.split(' ')[0] as 'POST' }, fault: { kind } }] });
      const e = b.approve(b.envelope()), a = await b.call(e), effects = kind === 'timeout-after-effect' ? 1 : 0;
      must(a.status === 'unknown' || (STATE.includes(a.status) && effects === 1 && b.attempts.length > 1), `a lost answer became ${verdictOf(a)}`);
      await b.call(e); must(b.writes.length === 1 && b.sim.effects.length === effects, `after a lost answer it wrote ${b.writes.length} times`);
      b.rules();
    }
  } },
];
const b0 = (open: (o?: SimulatorOptions) => Bench): Bench => { const b = open(); writes(b); return b; };

export interface SuiteOptions { /** Which fields a request may have. Without it, the list in `requests.json`. */ readonly requests?: Requests; readonly subject: string; readonly make: BrokerFactory; readonly specs: readonly Spec[]; readonly expectations: Expectations; readonly errors: ErrorMap; /** The provider's world, when it holds more than usual. */ readonly world?: WorldOptions; /** Any number: it only shuffles the cases. */ readonly order?: number; readonly profiles?: readonly string[]; readonly checks?: readonly string[] }

export async function runConformance(o: SuiteOptions): Promise<Report> {
  const specs = deepFreeze(structuredClone(o.specs)) as readonly Spec[], wrong = [...(o.checks ?? []).filter((c) => !CHECKS.some((k) => k.name === c)), ...(o.profiles ?? []).filter((n) => !Object.hasOwn(o.expectations.profiles, n))];
  // A name with a typing error would test nothing and still look good.
  if (wrong.length) throw new Refusal('INVALID', wrong.map((w) => `there is no check or profile called ${w}`));
  const requests = o.requests ?? loadRequests('contracts/cloudflare/verification/conformance/requests.json');
  const enabled = specs.filter((s) => s.feature.state !== 'disabled'), names = o.profiles ?? Object.keys(o.expectations.profiles), rows: Row[] = [];
  const jobs: { key: string; run: () => Promise<void> }[] = [];
  const other = (spec: Spec, profile: Profile): Tools['another'] => {
    const s = enabled.find((x) => x.tool !== spec.tool && x.exposure === 'tool' && x.effect === 'read' && x.approval[profile.environment] !== 'none' && o.expectations.operations[operationOf(x)]?.data), e = s && o.expectations.operations[operationOf(s)];
    return s && e ? { spec: s, exp: fill(forProfile(e, profile), profile) } : null;
  };
  for (const spec of specs) {
    const operation = operationOf(spec), row = (profile: string, risk: string, check: string, outcome: Outcome, detail: string | null = null) => rows.push({ operation, risk, profile, providerDigest: spec.source.sha256.slice(0, 16), check, outcome, detail });
    if (!enabled.includes(spec)) { row('all', '-', 'coverage', 'skipped', 'the operation is disabled'); continue; }
    if (spec.exposure === 'internal' && o.expectations.internal) {
      const call = o.expectations.internal[operation], is = spec.provider.kind === 'rest' ? `${spec.provider.method} ${spec.provider.path.replace(/\{[^}]+\}/g, '{}')}` : spec.provider.kind === 'graphql' ? 'POST /graphql' : '-';
      row('all', '-', 'provider-request', call === is ? 'tested' : 'failed', call === undefined ? 'no independent expectation' : call === is ? null : 'it asks the provider for something else');
      jobs.push({ key: `${operation} not-a-tool`, run: async () => {
        const p = o.expectations.profiles[names[0]!]!, sim = new Simulator(o.world), broker = o.make({ sim, specs }), requestId = '00000000-0000-4000-8000-000000000001';
        const a = await sim.settle(broker.call({ tool: spec.tool, input: { v: 1, requestId, target: UNKNOWN_REF } }, broker.open({ tenant: p.tenant, environment: p.environment, subject: 'agent-a' }), new AbortController().signal)).catch(() => null) as Answer | null;
        const fine = a?.status === 'denied' && !sim.attempts.length; row('all', '-', 'not-a-tool', fine ? 'tested' : 'failed', fine ? null : 'a caller can use it directly');
      } });
      continue;
    }
    const expected = o.expectations.operations[operation];
    // An operation without independent answers is a failure, not a gap to pass over.
    row('all', '-', 'coverage', expected ? 'tested' : 'failed', expected ? null : 'no independent expectation');
    if (spec.provider.kind === 'local' || (spec.provider.kind === 'journal' && spec.permissions.auth === 'none')) row('all', '-', 'grant-source', 'skipped', 'no provider call');
    else row('all', '-', 'grant-source', !spec.permissions.evidence || !spec.permissions.candidates.length ? 'failed' : spec.permissions.evidence.kind === 'provider' ? 'tested' : 'blocked', !spec.permissions.evidence || !spec.permissions.candidates.length ? 'no source for the permission' : spec.permissions.evidence.kind === 'provider' ? null : 'the permission is a proposal, not provider evidence');
    if (!expected) continue;
    const first = o.expectations.profiles[names[0] ?? ''], gap = first ? new Bench(o.make, specs, spec, expected, first, requests, o.world).broker.blocked(operation) : null;
    if (gap !== null) { row('all', '-', 'behaviour', 'blocked', gap); continue; }
    for (const name of names) {
      const profile = o.expectations.profiles[name]!, risk = spec.risk[profile.environment], others = Object.entries(o.expectations.profiles).filter(([n]) => n !== name).map(([, p]) => p);
      for (const check of CHECKS) {
        if (o.checks && !o.checks.includes(check.name)) continue;
        jobs.push({ key: `${operation} ${name} ${check.name}`, run: async () => {
          try {
            await check.run((options) => new Bench(o.make, specs, spec, expected, profile, requests, { ...o.world, ...options }), { errors: o.errors, others, another: other(spec, profile) });
            row(name, risk, check.name, 'tested');
          } catch (e) {
            if (e instanceof Skipped) row(name, risk, check.name, 'skipped', e.message);
            // Only our own words go into the report. A foreign error could carry anything.
            else row(name, risk, check.name, 'failed', e instanceof Failed ? e.message : `the suite could not finish: ${e instanceof Error ? e.name : 'error'}`);
          }
        } });
      }
    }
  }
  if (o.order !== undefined) jobs.sort((a, b) => (sha256(`${o.order}:${a.key}`) < sha256(`${o.order}:${b.key}`) ? -1 : 1));
  for (const j of jobs) await j.run();
  rows.sort((a, b) => { const k = (r: Row) => `${r.operation} ${r.profile} ${r.check}`; return k(a) < k(b) ? -1 : 1; });
  const totals = { tested: 0, blocked: 0, skipped: 0, failed: 0 };
  for (const r of rows) totals[r.outcome]++;
  const report = { schema: 'sceno.model.cf-conformance-report/v1' as const, subject: o.subject, evidence: 'simulated' as const, registryDigest: digestJson(o.specs), expectationsDigest: expectationsDigest(o.expectations, o.errors), reviewed: o.expectations.reviewer !== null, totals, restricted: o.checks !== undefined || names.length < Object.keys(o.expectations.profiles).length, verdict: totals.failed ? 'fail' as const : totals.blocked || !totals.tested || o.checks || names.length < Object.keys(o.expectations.profiles).length ? 'incomplete' as const : 'pass' as const, rows };
  return { ...report, digest: digestJson(report) };
}
function deepFreeze<T>(v: T): T { if (v !== null && typeof v === 'object') { Object.freeze(v); Object.values(v).forEach(deepFreeze); } return v; }

/** A short text for people: totals, then one line for each kind of failure or gap. */
export function summarize(r: Report): string {
  const group = (outcome: Outcome) => { const m = new Map<string, string[]>(); for (const x of r.rows) if (x.outcome === outcome) { const k = `${x.operation}  ${x.check}  ${x.detail}`; m.set(k, [...(m.get(k) ?? []), x.profile]); } return [...m].map(([k, p]) => `  ${k}  (${p.length === 1 ? p[0] : `${p.length} profiles`})`); };
  return [`${r.subject}: ${r.verdict}. ${r.totals.tested} tested, ${r.totals.failed} failed, ${r.totals.blocked} blocked, ${r.totals.skipped} not applicable. Simulated evidence only${r.reviewed ? '' : '; the expectations have no reviewer yet'}.`, ...(r.totals.failed ? ['Failed:', ...group('failed')] : []), ...(r.totals.blocked ? ['Blocked:', ...group('blocked')] : [])].join('\n');
}
