// The ledger of one project in one environment. Every change is one appended
// line, and nothing counts before its line is durable. When a line cannot be
// written, the ledger stops, and with it everything that needs it.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { costMicroUsd, overBudget, type Reservation, type ReservationStore } from '../policy/index.ts';
import { deepFreeze } from '../profile/index.ts';
import { firstLink, JOURNAL_SCHEMA, type JournalHeader, type JournalStore } from './journal.ts';
import { allowlisted, type AuditDecision, type AuditEvent, type AuditRecord, type Facts, knownReason, LEDGER_REASONS, type LedgerReason, type Outcome, RECORD_JSON_SCHEMA, RECORD_SCHEMA, recordDigest } from './record.ts';

export type EntryStatus = 'decided' | 'reserved' | 'started' | 'succeeded' | 'failed' | 'unknown' | 'reconciled';
/** What the ledger knows about one operation. */
export interface Entry {
  readonly auditId: string;
  readonly status: EntryStatus;
  readonly key: string | null;
  readonly outcome: Outcome | null;
  readonly facts: Facts;
  /** Who asked for it. `facts` names whoever wrote the latest record. */
  readonly subject: string;
  readonly decision: AuditDecision | null;
  readonly predecessor: string | null;
  readonly retryCount: number;
  readonly startedAt: string | null;
  /** Of the latest record that says how it stands. A readback that settles nothing changes nothing here. */
  readonly reason: string | null;
  /** The provider took the write, and only the change has not been seen yet. Then no answer was lost. */
  readonly answered: boolean;
  /** When its answer was known to be lost. Null as long as it is not. */
  readonly unknownAt: string | null;
  /** Digest of the record that says so. */
  readonly unknownDigest: string | null;
  readonly resultDigest: string | null;
}

export interface LedgerOptions {
  readonly store: JournalStore;
  readonly project: string;
  readonly environment: string;
  readonly clock: Clock;
  /** Milliseconds from some fixed point that only go forward, for the waiting times. A clock can be set, so the default is `performance.now` and not `clock`. Tests give a fake one. */
  readonly elapsed?: () => number;
  /** 32 fresh hex digits on each call. */
  readonly ids: () => string;
  /** More fixed words that a record may give as its reason. Those in `answered` say that the provider did take the write. */
  readonly codes?: { readonly known: ReadonlySet<string>; readonly answered: ReadonlySet<string> };
  /** A record known from elsewhere, such as the head at the last export. Without one, a cut-off end cannot be seen. */
  readonly expect?: { readonly seq: number; readonly digest: string };
}

export interface DecisionInput {
  readonly decision: AuditDecision;
  readonly reason?: string | null;
  readonly predecessor?: string | null;
  readonly facts: { readonly [K in keyof Facts]?: unknown };
}
export interface Completion { readonly status: 'succeeded' | 'failed' | 'unknown'; readonly reason?: string | null; readonly resultDigest?: unknown; readonly providerRequestId?: unknown }

interface Draft {
  readonly auditId: string;
  readonly event: AuditEvent;
  readonly predecessor: string | null;
  readonly key: string | null;
  readonly decision: AuditDecision | null;
  readonly reason: string | null;
  readonly outcome: Outcome | null;
  readonly facts: Facts;
  readonly retryCount: number;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly redacted: number;
}

/** Which event may follow which status. Null is an operation the ledger has not seen. */
const NEXT: Readonly<Record<EntryStatus | 'new', readonly AuditEvent[]>> = {
  new: ['decided', 'reserved', 'recovered'],
  decided: ['succeeded', 'failed'],
  // Only a started write can have reached the provider.
  reserved: ['started', 'failed'],
  started: ['succeeded', 'failed', 'unknown'],
  unknown: ['readback', 'reconciled'],
  succeeded: [], failed: [], reconciled: [],
};
/**
 * A write without an answer may still land this long after the answer was lost, whatever a readback or a person
 * says meanwhile: the same state can come from somebody else. A late write would undo a newer one.
 */
export const QUIET_MS = 15 * 60_000;
export const MIN_RETENTION_MS = 30 * 86_400_000;

/** What the ledger does by itself. */
export const HOUSEKEEPING = { actor: 'broker:ledger', policyRevision: 'none' } as const;
const startDigest = ({ start, retired }: JournalHeader): string => digestJson({ start, retired });
const refuse = (code: LedgerReason): Refusal => new Refusal(code, LEDGER_REASONS[code]);
const open = (e: Entry): boolean => e.status === 'reserved' || e.status === 'started' || e.status === 'unknown';
/** It certainly changed nothing. */
export const undone = (e: Entry): boolean => e.status === 'failed' || (e.status === 'reconciled' && e.outcome === 'not-applied');

export const operationKey = (p: { readonly project: string; readonly environment: string; readonly actor: string; readonly operation: string; readonly idempotency: string }): string => digestJson({ project: p.project, environment: p.environment, actor: p.actor, operation: p.operation, idempotency: p.idempotency });
/** What the request asks for, without anything that a new session or plan would change. */
export const writeDigest = (p: { readonly operation: string; readonly target: { readonly kind: string; readonly alias: string }; readonly beforeDigest: string; readonly afterDigest: string }): string =>
  digestJson({ operation: p.operation, kind: p.target.kind, alias: p.target.alias, before: p.beforeDigest, after: p.afterDigest });

export class Ledger implements ReservationStore {
  readonly #o: LedgerOptions;
  readonly #elapsed: () => number;
  readonly #entries = new Map<string, Entry>();
  /** The latest operation for each key. */
  readonly #keys = new Map<string, string>();
  /** Digests of the nonces and plans that were reserved, as far back as the records go. What is older has expired. */
  readonly #used = new Set<string>();
  readonly #approvals = new Map<string, string>();
  readonly #plans = new Map<string, string>();
  readonly #open = new Set<string>();
  /** When each lost answer was lost, in the time of `elapsed`. */
  readonly #lost = new Map<string, number>();
  #records: AuditRecord[] = [];
  /** Of the latest record. No later one gets an earlier time. */
  #latest = Number.NEGATIVE_INFINITY;
  #header: JournalHeader;
  #halted = false;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(options: LedgerOptions, header: JournalHeader) { this.#o = options; this.#elapsed = options.elapsed ?? (() => performance.now()); this.#header = header; }

  /** Reads and verifies the journal, and settles what the last process left behind. */
  static async open(options: LedgerOptions): Promise<Ledger> {
    let content;
    try {
      content = await options.store.load();
      if (!content) {
        // An expected record means that there was a journal.
        if (options.expect) throw refuse('JOURNAL_TRUNCATED');
        const header: JournalHeader = { schema: JOURNAL_SCHEMA, project: options.project, environment: options.environment, start: { seq: 0, previous: firstLink(options.project, options.environment) }, retired: 0 };
        await options.store.create(header);
        content = { header, lines: [], tornBytes: 0 };
      }
    } catch (e) { throw e instanceof Refusal ? e : refuse('AUDIT_UNAVAILABLE'); }
    const { header, lines, tornBytes } = content;
    if (header.project !== options.project || header.environment !== options.environment) throw refuse('JOURNAL_FOREIGN');
    if (header.retired !== header.start.seq || (header.start.seq === 0 && header.start.previous !== firstLink(options.project, options.environment))) throw refuse('JOURNAL_DAMAGED');
    const ledger = new Ledger(options, header);
    for (const line of lines) ledger.#replay(line);
    // The front can be missing only where the ledger itself has said so.
    if (header.start.seq > 0 && ledger.#records.findLast((r) => r.reason === 'RETIRED')?.inputDigest !== startDigest(header)) throw refuse('JOURNAL_DAMAGED');
    // Across a restart only the clock is left. A loss in its future counts from now.
    for (const e of ledger.#entries.values()) if (e.unknownAt !== null) ledger.#lost.set(e.auditId, ledger.#elapsed() - Math.max(0, options.clock.now() - Date.parse(e.unknownAt)));
    const { expect } = options;
    if (expect) {
      const known = expect.seq === header.start.seq - 1 ? header.start.previous : ledger.#records[expect.seq - header.start.seq]?.digest;
      if (known !== expect.digest) throw refuse('JOURNAL_TRUNCATED');
    }
    await ledger.#recover(tornBytes);
    return ledger;
  }

  get head(): { readonly seq: number; readonly digest: string } { return { seq: this.#seq - 1, digest: this.#last }; }
  get halted(): boolean { return this.#halted; }
  get records(): readonly AuditRecord[] { return [...this.#records]; }
  get retired(): number { return this.#header.retired; }
  get project(): string { return this.#o.project; }
  get environment(): string { return this.#o.environment; }
  entry(auditId: string): Entry | null { return this.#entries.get(auditId) ?? null; }
  find(key: string): Entry | null { const id = this.#keys.get(key); return id === undefined ? null : this.entry(id); }
  /** The write that used up this approval. */
  byApproval(approvalRef: string): Entry | null { const id = this.#approvals.get(approvalRef); return id === undefined ? null : this.entry(id); }
  /** The write that used up this plan. */
  /** Whether an action here has used this approval up. */
  usedApproval(ref: string): boolean { return this.#used.has(digestJson(ref)); }
  /** Whether it keeps this word as a reason, and whether the word says that the provider took the write. */
  knows(code: string): boolean { return knownReason(code, this.#o.codes?.known).reason === code; }
  answers(code: string): boolean { return this.#o.codes?.answered.has(code) === true; }
  byPlan(planRefDigest: string): Entry | null { const id = this.#plans.get(planRefDigest); return id === undefined ? null : this.entry(id); }
  /** Every write to this target that is still on record, oldest first. */
  ofTarget(alias: string): readonly Entry[] { return [...this.#entries.values()].filter((e) => e.key !== null && e.facts.targetAlias === alias); }
  /** How long ago the answer of this write was lost. Zero if that is not known. */
  sinceLoss(auditId: string): number { return this.#elapsed() - (this.#lost.get(auditId) ?? this.#elapsed()); }
  /** Writes whose result is not known. While there is one, no other write may start. */
  unresolved(): readonly Entry[] { return [...this.#open].map((id) => this.#entries.get(id)!).filter((e) => e.status === 'unknown'); }

  // ---- Changes ------------------------------------------------------------

  /** Records a decision that starts no write. */
  recordDecision(input: DecisionInput): Promise<string> {
    return this.#exclusive(async () => {
      const auditId = this.#newId();
      const { facts, redacted } = this.#facts(input.facts);
      const r = this.#reason(input.reason);
      await this.#append({ auditId, event: 'decided', predecessor: input.predecessor ?? null, key: null, decision: input.decision, reason: r.reason, outcome: null, facts, retryCount: 0, startedAt: null, finishedAt: null, redacted: redacted + r.redacted });
      return auditId;
    });
  }

  /**
   * Consumes the grant and reserves the action in one line, or does neither.
   * This is the ReservationStore of #83. 'already-used' means that the grant is gone.
   */
  async consume(r: Reservation): Promise<'consumed' | 'already-used'> { return (await this.reserve(r)) === null ? 'already-used' : 'consumed'; }

  reserve(r: Reservation): Promise<string | null> {
    return this.#exclusive(async () => {
      if (r.project !== this.#o.project || r.environment !== this.#o.environment) throw refuse('JOURNAL_FOREIGN');
      const nonceDigest = digestJson(r.nonce);
      const planRefDigest = digestJson(r.planRef);
      if (this.#used.has(nonceDigest) || this.#used.has(planRefDigest)) return null;
      const key = operationKey({ ...r, actor: r.subject, idempotency: r.requestDigest ?? r.planDigest });
      const inputDigest = writeDigest(r);
      const earlier = this.find(key);
      // One that changed nothing may be planned anew, from another state, and stays with its target.
      if (earlier && (undone(earlier) ? earlier.facts.targetAlias !== r.target.alias || earlier.facts.targetKind !== r.target.kind : earlier.facts.inputDigest !== inputDigest)) throw refuse('IDEMPOTENCY_CONFLICT');
      if (this.unresolved().length > 0) throw refuse('RECONCILE_FIRST');
      if (earlier && !undone(earlier)) throw refuse('DUPLICATE_REQUEST');
      for (const id of this.#open) { const { facts } = this.#entries.get(id)!; if (facts.targetAlias === r.target.alias && facts.targetKind === r.target.kind) throw refuse('TARGET_BUSY'); }
      const lost = [...this.#entries.values()].some((e) => e.unknownAt !== null && !(e.answered && e.outcome === 'applied') && e.facts.targetAlias === r.target.alias && e.facts.targetKind === r.target.kind && !(this.sinceLoss(e.auditId) >= QUIET_MS));
      if (lost) throw refuse('TARGET_QUIET');
      const cost = costMicroUsd(r.cost);
      if (cost === null || this.#spent() + cost > BigInt(r.budgetMicroUsd)) throw overBudget();
      const auditId = this.#newId();
      const { facts, redacted } = this.#facts({
        actor: r.subject, operation: r.operation, targetAlias: r.target.alias, targetKind: r.target.kind, policyRevision: r.policyRevision, inputDigest, approvalRef: r.approvalRef, nonceDigest, planRefDigest,
        beforeDigest: r.beforeDigest, afterDigest: r.afterDigest, costBasis: { currency: r.cost.currency, amount: r.cost.amount.replace(/^0+(?=[0-9])/, '') }, rollbackRef: r.rollbackRef,
      });
      // These decide what a readback means, so a write without them is not reserved.
      if (redacted > 0) throw refuse('AUDIT_UNAVAILABLE');
      await this.#append({ auditId, event: 'reserved', predecessor: earlier?.auditId ?? null, key, decision: 'approved', reason: null, outcome: null, facts, retryCount: earlier ? earlier.retryCount + 1 : 0, startedAt: null, finishedAt: null, redacted: 0 });
      return auditId;
    });
  }

  /** The durable intent. Nothing may be sent before this has resolved. */
  start(auditId: string): Promise<void> {
    return this.#exclusive(() => {
      // The other one may have lost its answer after this one was reserved.
      if (this.#entries.get(auditId)?.status === 'reserved' && this.unresolved().length > 0) throw refuse('RECONCILE_FIRST');
      return this.#follow(auditId, 'started', {});
    });
  }

  /** Closes a reserved write that never started. A started one may have been sent, so this refuses it. */
  abandon(auditId: string, why: string): Promise<void> {
    return this.#exclusive(async () => {
      if (this.#entries.get(auditId)?.status !== 'reserved') throw refuse('ILLEGAL_TRANSITION');
      await this.#follow(auditId, 'failed', { reason: why });
    });
  }

  /** Records how something that started has ended. If that cannot be written, the result counts as unknown here and after a restart. */
  finalize(auditId: string, completion: Completion): Promise<void> {
    return this.#exclusive(async () => {
      if (this.#entries.get(auditId)?.status === 'reserved') throw refuse('ILLEGAL_TRANSITION');
      try {
        await this.#follow(auditId, completion.status, { reason: completion.reason ?? null, facts: { resultDigest: completion.resultDigest, providerRequestId: completion.providerRequestId } });
      } catch (e) {
        const entry = this.#entries.get(auditId);
        if (this.#halted && entry?.status === 'started') this.#entries.set(auditId, { ...entry, status: 'unknown' });
        throw e;
      }
    });
  }

  /** Records a readback of an unknown write. Without an outcome it stays unknown. */
  reconcile(auditId: string, seen: { readonly outcome: Outcome | null; readonly observedDigest: string | null; readonly actor: string; readonly receiptRef?: string | null; readonly reason?: string | null; readonly resultDigest?: string | null }): Promise<void> {
    return this.#exclusive(() => this.#follow(auditId, seen.outcome === null ? 'readback' : 'reconciled', { reason: seen.reason ?? null, outcome: seen.outcome, facts: { observedDigest: seen.observedDigest, actor: seen.actor, receiptRef: seen.receiptRef, resultDigest: seen.resultDigest } }));
  }

  /** Drops the oldest records that are past retention, as long as nothing kept needs them. Returns how many. */
  retire(before: number): Promise<number> {
    return this.#exclusive(async () => {
      if (!(before <= this.#o.clock.now() - MIN_RETENTION_MS)) throw refuse('RETENTION');
      const last = new Map(this.#records.map((r, i) => [r.auditId, i]));
      let cut = 0;
      for (let i = 0, reach = -1; i < this.#records.length; i++) {
        const r = this.#records[i]!;
        if (Date.parse(r.timestamps.recordedAt) >= before || open(this.#entries.get(r.auditId)!)) break;
        reach = Math.max(reach, last.get(r.auditId)!);
        // Never split the records of one operation.
        if (reach === i) cut = i + 1;
      }
      if (cut === 0) return 0;
      const kept = this.#records.slice(cut);
      const header: JournalHeader = { ...this.#header, start: { seq: this.#header.start.seq + cut, previous: this.#records[cut - 1]!.digest }, retired: this.#header.retired + cut };
      // In the same swap, so that the header and the record that vouches for it cannot part.
      const { facts, redacted } = this.#facts({ ...HOUSEKEEPING, operation: 'audit.ledger/retire', inputDigest: startDigest(header) });
      kept.push(this.#record({ auditId: this.#newId(), event: 'recovered', predecessor: null, key: null, decision: null, reason: 'RETIRED', outcome: null, facts, retryCount: 0, startedAt: null, finishedAt: null, redacted }));
      try { await this.#o.store.replace(header, kept.map((r) => canonicalJson(r)), this.#last); } catch { this.#halted = true; throw refuse('AUDIT_UNAVAILABLE'); }
      this.#header = header;
      this.#records = [];
      for (const m of [this.#entries, this.#keys, this.#used, this.#approvals, this.#plans, this.#open]) m.clear();
      for (const r of kept) this.#apply(r);
      return cut;
    });
  }

  /** Waits for writes in progress, then lets go of the store. */
  close(): Promise<void> { return (this.#queue = this.#queue.then(async () => { this.#halted = true; await this.#o.store.close(); })) as Promise<void>; }

  // ---- Inside -------------------------------------------------------------

  /** One change at a time, so that a check and the line that depends on it cannot be separated. */
  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(async () => { if (this.#halted) throw refuse('AUDIT_UNAVAILABLE'); return work(); });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Costs that were reserved in the last 30 days, without those of writes that certainly did not happen. */
  #spent(): bigint {
    const since = this.#o.clock.now() - MIN_RETENTION_MS;
    return this.#records.reduce((sum, r) => (r.event === 'reserved' && r.costBasis && Date.parse(r.timestamps.recordedAt) > since && !undone(this.#entries.get(r.auditId)!) ? sum + costMicroUsd(r.costBasis)! : sum), 0n);
  }

  get #seq(): number { return this.#header.start.seq + this.#records.length; }
  get #last(): string { return this.#records.at(-1)?.digest ?? this.#header.start.previous; }
  #newId(): string { const id = `ref_${this.#o.ids()}`; if (this.#entries.has(id)) throw new Error('audit ids must be fresh'); return id; }
  #reason(code: string | null | undefined): ReturnType<typeof knownReason> { return knownReason(code ?? null, this.#o.codes?.known); }
  #facts(input: DecisionInput['facts']): { readonly facts: Facts; readonly redacted: number } { return allowlisted({ ...input, project: this.#o.project, environment: this.#o.environment }); }

  async #follow(auditId: string, event: AuditEvent, change: { readonly reason?: string | null; readonly outcome?: Outcome | null; readonly facts?: DecisionInput['facts'] }): Promise<void> {
    const e = this.#entries.get(auditId);
    if (!e || !NEXT[e.status].includes(event)) throw refuse('ILLEGAL_TRANSITION');
    const now = this.#now();
    const added = Object.fromEntries(Object.entries(change.facts ?? {}).filter(([, v]) => v !== undefined));
    const { facts, redacted } = this.#facts({ ...e.facts, observedDigest: null, ...added });
    const r = this.#reason(change.reason);
    const startedAt = event === 'started' ? now : e.startedAt;
    await this.#append({
      auditId, event, predecessor: e.predecessor, key: e.key, decision: e.decision, reason: r.reason, outcome: change.outcome ?? null, facts, retryCount: e.retryCount, startedAt,
      finishedAt: event === 'succeeded' || event === 'failed' || event === 'reconciled' ? now : null, redacted: redacted + r.redacted,
    });
  }

  #now(): string { return new Date(Math.max(this.#latest, this.#o.clock.now())).toISOString(); }

  #record(d: Draft): AuditRecord {
    const { facts, startedAt, finishedAt, ...rest } = d;
    const recordedAt = this.#now();
    const body: Omit<AuditRecord, 'digest'> = {
      schema: RECORD_SCHEMA, seq: this.#seq, previous: this.#last, ...rest, ...facts, timestamps: { recordedAt, startedAt, finishedAt },
      durationMs: startedAt !== null && finishedAt !== null ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) : null,
    };
    const record: AuditRecord = { ...body, digest: recordDigest(body) };
    if (!validate(RECORD_JSON_SCHEMA, record).valid) throw new TypeError('the ledger made a record that breaks its own schema');
    return record;
  }

  async #append(d: Draft): Promise<void> {
    // Taken before the write, which can last.
    const at = this.#elapsed();
    const record = this.#record(d);
    try { await this.#o.store.append(canonicalJson(record), this.#last); } catch { this.#halted = true; throw refuse('AUDIT_UNAVAILABLE'); }
    if (d.event === 'unknown') this.#lost.set(d.auditId, at);
    this.#apply(record);
  }

  #replay(line: string): void {
    let r: AuditRecord;
    try { r = JSON.parse(line) as AuditRecord; } catch { throw refuse('JOURNAL_DAMAGED'); }
    if (!validate(RECORD_JSON_SCHEMA, r).valid || canonicalJson(r) !== line) throw refuse('JOURNAL_DAMAGED');
    const { digest, ...body } = r;
    if (r.seq !== this.#seq || r.previous !== this.#last || digest !== recordDigest(body)) throw refuse('JOURNAL_DAMAGED');
    if (r.project !== this.#o.project || r.environment !== this.#o.environment) throw refuse('JOURNAL_FOREIGN');
    if (!NEXT[this.#entries.get(r.auditId)?.status ?? 'new'].includes(r.event)) throw refuse('JOURNAL_DAMAGED');
    this.#apply(r);
  }

  #apply(r: AuditRecord): void {
    this.#records.push(deepFreeze(r));
    this.#latest = Math.max(this.#latest, Date.parse(r.timestamps.recordedAt));
    const before = this.#entries.get(r.auditId);
    const facts = Object.fromEntries(Object.keys(allowlisted(r).facts).map((k) => [k, Reflect.get(r, k)])) as unknown as Facts;
    const status: EntryStatus = r.event === 'readback' ? 'unknown' : r.event === 'recovered' ? 'decided' : r.event;
    const entry: Entry = deepFreeze({ auditId: r.auditId, status, key: r.key, outcome: r.outcome, facts, subject: before?.subject ?? r.actor, decision: r.decision, predecessor: r.predecessor, retryCount: r.retryCount, startedAt: r.timestamps.startedAt, reason: r.event === 'readback' ? before?.reason ?? null : r.reason, answered: r.event === 'unknown' ? r.reason !== null && this.#o.codes?.answered.has(r.reason) === true : before?.answered ?? false, unknownAt: r.event === 'unknown' ? r.timestamps.recordedAt : before?.unknownAt ?? null, unknownDigest: r.event === 'unknown' ? r.digest : before?.unknownDigest ?? null, resultDigest: r.resultDigest });
    this.#entries.set(r.auditId, entry);
    if (r.key !== null) this.#keys.set(r.key, r.auditId);
    for (const used of [r.nonceDigest, r.planRefDigest]) if (used !== null) this.#used.add(used);
    if (r.event === 'reserved' && r.approvalRef !== null) this.#approvals.set(r.approvalRef, r.auditId);
    if (r.event === 'reserved' && r.planRefDigest !== null) this.#plans.set(r.planRefDigest, r.auditId);
    if (open(entry)) this.#open.add(r.auditId); else this.#open.delete(r.auditId);
  }

  /** After a restart, a reserved write was never sent, and a started one may have been. */
  async #recover(tornBytes: number): Promise<void> {
    if (tornBytes > 0) {
      const { facts, redacted } = this.#facts({ ...HOUSEKEEPING, operation: 'audit.ledger/recover' });
      await this.#append({ auditId: this.#newId(), event: 'recovered', predecessor: null, key: null, decision: null, reason: 'TORN_TAIL', outcome: null, facts, retryCount: 0, startedAt: null, finishedAt: null, redacted });
    }
    for (const id of [...this.#open]) {
      const { status } = this.#entries.get(id)!;
      if (status === 'reserved') await this.#follow(id, 'failed', { reason: 'NOT_SENT' });
      if (status === 'started') await this.#follow(id, 'unknown', { reason: 'RESTART' });
    }
  }
}
