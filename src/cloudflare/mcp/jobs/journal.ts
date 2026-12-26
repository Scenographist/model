/**
 * The queue on disk. #84 knows a write from the moment its approval is used.
 * Before that there is only the job, and this keeps it. It uses the append-only
 * store of #84, in a file of its own. Each line names the one before it by digest.
 *
 * It is also the second witness of a send. `sending` is written after the ledger has
 * the intent and before the provider is asked. A change that neither journal knows
 * was therefore never sent, also when one of the two files is an older copy.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, type JsonObject, type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { firstLink, JOURNAL_SCHEMA, type JournalHeader, type JournalStore, MIN_RETENTION_MS } from '../../identity/audit/index.ts';
import { CODE, DIGEST, int, list, object, oneOf, REF, RISKS, text } from '../server/contract.ts';
import type { JobRecord, LedgerPort, OpenRecord, Reserved } from './contract.ts';

const NAME = text('^[a-z][A-Za-z0-9.-]*$', 64), TIME = int(0, 9_007_199_254_740_991), ENDS = ['done', 'failed', 'unknown', 'cancelled-before-send'] as const;
const RECORD = object({
  jobRef: REF, owner: DIGEST, project: NAME, environment: oneOf('development', 'preview', 'production'), key: DIGEST, requestDigest: DIGEST, resource: text('^[A-Za-z0-9_-]+(/[a-z0-9-]+)?$', 160), planRef: { oneOf: [REF, { type: 'null' }] }, submitAuditId: REF, createdAt: TIME,
  action: object({ tool: NAME, variant: NAME, risk: oneOf(...RISKS), target: REF, refs: list(REF, 100), inputDigest: DIGEST }),
});
const link = { seq: TIME, previous: DIGEST, digest: DIGEST };
/** No field can hold an input, a name of a person or a text of the provider. */
export const LINE: Schema = { oneOf: [
  object({ ...link, event: { const: 'queued' }, record: RECORD }),
  // `witness` says that a send of this job leaves a line of its own. Without that promise a missing line would mean nothing.
  object({ ...link, event: { const: 'started' }, jobRef: REF, dispatchAuditId: REF, witness: { const: 'sending' } }),
  object({ ...link, event: { const: 'sending' }, jobRef: REF }),
  /** Ends every older writer: a store takes a line only from one that saw the last. */
  object({ ...link, event: { const: 'opened' } }),
  /** Vouches for a front that was dropped. */
  object({ ...link, event: { const: 'retired' }, front: DIGEST }),
  // Lines from before `auditId` existed do not have it.
  object({ ...link, event: { const: 'settled' }, jobRef: REF, state: oneOf(...ENDS), reason: CODE, at: TIME, auditId: REF }, ['auditId']),
] };
type End = (typeof ENDS)[number];
type Change = { readonly event: 'queued'; readonly record: JobRecord } | { readonly event: 'started'; readonly jobRef: string; readonly dispatchAuditId: string; readonly witness: 'sending' } | { readonly event: 'sending'; readonly jobRef: string } | { readonly event: 'opened' } | { readonly event: 'retired'; readonly front: string } | { readonly event: 'settled'; readonly jobRef: string; readonly state: End; readonly reason: string; readonly at: number; readonly auditId?: string };
interface Row { readonly record: JobRecord; started: string | null; sending: boolean; state: End | 'open'; receipt: string | null; /** When it last got an end. */ endedAt: number | null }
/** What `retire` did. `heldBy` is the job that keeps everything after it: one that is not settled, or one that is too young. */
export interface Retired { readonly dropped: number; readonly heldBy: string | null }
/** One step of a job. `auditId` is its record in the ledger of #84, and `lineRef` the line here. */
export interface Step { readonly event: 'queued' | 'started' | 'sending' | 'settled'; readonly state: End | null; readonly reason: string | null; readonly auditId: string | null; readonly lineRef: string }
const frontOf = ({ start, retired }: JournalHeader): string => digestJson({ start, retired });
const damaged = (): Refusal => new Refusal('JOURNAL_DAMAGED', 'the journal of the jobs does not verify'), stopped = (): Refusal => new Refusal('JOURNAL_UNAVAILABLE', 'the journal of the jobs cannot be written');

export class JobJournal implements LedgerPort {
  readonly #store: JournalStore;
  readonly #clock: Clock;
  readonly #rows = new Map<string, Row>();
  readonly #keys = new Map<string, Row>();
  /** The job that holds each plan. One that sent nothing gives it back. */
  readonly #plans = new Map<string, Row>();
  #header: JournalHeader;
  #lines: { readonly text: string; readonly jobRef: string | null }[] = [];
  #last: string;
  /** This process has written a line, so no older one can write any more. */
  #fenced = false;
  #halted = false;
  /** The latest time in the journal. A clock that was put back must not make a job look old. */
  #latest = 0;
  #queue: Promise<unknown> = Promise.resolve();
  private constructor(store: JournalStore, clock: Clock, header: JournalHeader) { this.#store = store; this.#clock = clock; this.#header = header; this.#last = header.start.previous; }
  get #seq(): number { return this.#header.start.seq + this.#lines.length; }

  /** Reads and verifies everything. A journal of another project is refused. */
  static async open({ store, clock, project, environment, expect }: { readonly store: JournalStore; readonly clock: Clock; readonly project: string; readonly environment: string; /** A head known from elsewhere, as in #84. */ readonly expect?: { readonly seq: number; readonly digest: string } }): Promise<JobJournal> {
    const first = firstLink(project, environment), found = await store.load();
    const header: JournalHeader = found?.header ?? { schema: JOURNAL_SCHEMA, project, environment, start: { seq: 0, previous: first }, retired: 0 };
    if (!found) await store.create(header);
    else if (found.header.project !== project || found.header.environment !== environment) throw new Refusal('JOURNAL_FOREIGN', 'the journal belongs to another project or environment');
    else if (header.retired !== header.start.seq || (header.start.seq === 0 && header.start.previous !== first)) throw damaged();
    const journal = new JobJournal(store, clock, header);
    let seen = !expect || (expect.seq === header.start.seq - 1 && expect.digest === header.start.previous), vouched: string | null = null;
    for (const text of found?.lines ?? []) {
      let line: unknown;
      try { line = JSON.parse(text); } catch { throw damaged(); }
      if (!validate(LINE, line).valid || canonicalJson(line) !== text) throw damaged();
      const { digest, ...body } = line as JsonObject & { digest: string }, change = body as unknown as Change & { seq: number; previous: string };
      if (digestJson(body) !== digest || change.seq !== journal.#seq || change.previous !== journal.#last || !journal.#possible(change)) throw damaged();
      if (change.event === 'queued' && (change.record.project !== project || change.record.environment !== environment)) throw damaged();
      if (change.event === 'retired') vouched = change.front;
      journal.#apply(change, digest, text);
      if (expect?.seq === change.seq && expect.digest === digest) seen = true;
    }
    // The front can be missing only where the journal itself has said so.
    if (header.start.seq > 0 && vouched !== frontOf(header)) throw damaged();
    if (!seen) throw new Refusal('JOURNAL_TRUNCATED', 'the journal of the jobs misses a line that is known from elsewhere');
    return journal;
  }

  reserve(record: JobRecord): Promise<Reserved> {
    return this.#one(async () => {
      const held = this.#keys.get(record.key) ?? this.#holder(record.planRef);
      if (held) return { isNew: false, key: held.record.key, jobRef: held.record.jobRef, inputDigest: held.record.action.inputDigest };
      await this.#append({ event: 'queued', record });
      return { isNew: true };
    });
  }
  async start(jobRef: string, dispatchAuditId: string): Promise<void> { await this.#one(() => this.#append({ event: 'started', jobRef, dispatchAuditId, witness: 'sending' })); }
  /** The last line before the provider is asked. Nothing may be sent unless this has returned. */
  async sending(jobRef: string): Promise<void> { await this.#one(() => this.#append({ event: 'sending', jobRef })); }
  /** Whether a send of this job may have begun, as far as this journal knows. */
  sent(jobRef: string): boolean { const r = this.#rows.get(jobRef); return r === undefined || r.sending; }
  /** After this no other process can write here, so what is not here now was not done by one. */
  async fence(): Promise<void> { await this.#one(async () => { if (!this.#fenced) await this.#append({ event: 'opened' }); }); }
  /** The receipt is the line itself. The same end twice is one line. */
  settle(jobRef: string, state: End, reason: string, auditId: string): Promise<string> {
    return this.#one(async () => {
      const r = this.#rows.get(jobRef);
      if (r?.state === state && r.receipt) return r.receipt;
      return `ref_${await this.#append({ event: 'settled', jobRef, state, reason, at: Math.max(this.#clock.now(), this.#latest), auditId })}`;
    });
  }
  /**
   * Drops the oldest jobs that were made and have ended before `before`. It stops at the first one that has
   * not, or whose outcome is unknown, and never drops a part of a job. Nothing younger than 30 days goes.
   * `held` can name more that has to stay.
   */
  retire(before: number, now: number, held: (record: JobRecord) => boolean = () => false): Promise<Retired> {
    return this.#one(async () => {
      if (this.#halted) throw stopped();
      if (!(before <= now - MIN_RETENTION_MS)) throw new Refusal('RETENTION', 'jobs of this age must be kept');
      const last = new Map(this.#lines.map((l, i) => [l.jobRef, i]));
      let cut = 0, reach = -1, heldBy: string | null = null;
      for (const [i, { jobRef }] of this.#lines.entries()) {
        const row = jobRef === null ? null : this.#rows.get(jobRef)!;
        if (row && (row.state === 'open' || row.state === 'unknown' || !(row.record.createdAt < before) || !((row.endedAt ?? before) < before) || held(row.record))) { heldBy = jobRef; break; }
        reach = Math.max(reach, jobRef === null ? i : last.get(jobRef)!);
        if (reach === i) cut = i + 1;
      }
      // A line about the journal alone is not worth a new file.
      const dropped = new Set(this.#lines.slice(0, cut).flatMap((l) => (l.jobRef === null ? [] : [l.jobRef]))), { start, retired } = this.#header;
      if (dropped.size === 0) return { dropped: 0, heldBy };
      const kept = this.#lines.slice(cut), digest = (JSON.parse(this.#lines[cut - 1]!.text) as { digest: string }).digest;
      const header: JournalHeader = { ...this.#header, start: { seq: start.seq + cut, previous: digest }, retired: retired + cut };
      // In the same swap, so that the header and the line that vouches for it cannot part.
      const made = this.#line({ event: 'retired', front: frontOf(header) });
      try { await this.#store.replace(header, [...kept.map((l) => l.text), made.text], this.#last); } catch { this.#halted = true; throw stopped(); }
      this.#header = header; this.#lines = kept; this.#fenced = true;
      for (const jobRef of dropped) { const r = this.#rows.get(jobRef)!; this.#rows.delete(jobRef); if (this.#keys.get(r.record.key) === r) this.#keys.delete(r.record.key); if (r.record.planRef !== null && this.#plans.get(r.record.planRef) === r) this.#plans.delete(r.record.planRef); }
      this.#apply({ event: 'retired', front: frontOf(header) }, made.digest, made.text);
      return { dropped: dropped.size, heldBy };
    });
  }
  /** The last line. Keep it elsewhere: with it, a cut or older journal can be noticed. */
  get head(): { readonly seq: number; readonly digest: string } { return { seq: this.#seq - 1, digest: this.#last }; }
  open(): OpenRecord[] { return [...this.#rows.values()].filter((r) => r.state === 'open' || r.state === 'unknown').map((r) => ({ ...r.record, dispatchAuditId: r.started })); }

  /** Every step of a job, in order, as far as the journal goes back. The same before and after a restart. */
  trail(jobRef: string): readonly Step[] {
    let started: string | null = null;
    return this.#lines.filter((l) => l.jobRef === jobRef).map(({ text }) => {
      const line = JSON.parse(text) as Change & { digest: string }, step = { state: null, reason: null, lineRef: `ref_${line.digest}` };
      if (line.event === 'queued') return { ...step, event: line.event, auditId: line.record.submitAuditId };
      if (line.event === 'settled') return { ...step, event: line.event, state: line.state, reason: line.reason, auditId: line.auditId ?? null };
      if (line.event === 'started') started = line.dispatchAuditId;
      // `sending` rests on the decision that was stored with the start.
      return { ...step, event: line.event as 'started' | 'sending', auditId: started };
    });
  }
  /** Every record of the audit ledger that a job here names. */
  auditRefs(): ReadonlySet<string> { return new Set([...this.#rows.keys()].flatMap((ref) => this.trail(ref).flatMap((s) => s.auditId ?? []))); }

  #holder(planRef: string | null): Row | undefined { return planRef === null ? undefined : this.#plans.get(planRef); }
  #possible(c: Change): boolean {
    if (c.event === 'queued') return !this.#rows.has(c.record.jobRef) && !this.#keys.has(c.record.key) && !this.#holder(c.record.planRef);
    if (c.event === 'opened' || c.event === 'retired') return true;
    const r = this.#rows.get(c.jobRef);
    if (c.event === 'started') return r?.state === 'open' && r.started === null;
    if (c.event === 'sending') return r?.state === 'open' && r.started !== null && !r.sending;
    // Only a job that was started can have an outcome.
    return r !== undefined && (r.state === 'open' || r.state === 'unknown') && (c.state === 'cancelled-before-send' ? r.state === 'open' : r.started !== null);
  }
  #apply(c: Change, digest: string, text: string): void {
    if (c.event === 'queued') this.#latest = Math.max(this.#latest, c.record.createdAt); else if (c.event === 'settled') this.#latest = Math.max(this.#latest, c.at);
    if (c.event === 'queued') {
      const row: Row = { record: c.record, started: null, sending: false, state: 'open', receipt: null, endedAt: null };
      this.#rows.set(c.record.jobRef, row); this.#keys.set(c.record.key, row);
      if (c.record.planRef !== null) this.#plans.set(c.record.planRef, row);
    } else if (c.event !== 'opened' && c.event !== 'retired') {
      const row = this.#rows.get(c.jobRef)!;
      if (c.event === 'started') row.started = c.dispatchAuditId; else if (c.event === 'sending') row.sending = true; else { row.state = c.state; row.receipt = `ref_${digest}`; row.endedAt = c.at; }
      if (row.state === 'cancelled-before-send' && row.record.planRef !== null) this.#plans.delete(row.record.planRef);
    }
    this.#lines.push({ text, jobRef: c.event === 'queued' ? c.record.jobRef : c.event === 'opened' || c.event === 'retired' ? null : c.jobRef }); this.#last = digest;
  }
  async #append(change: Change): Promise<string> {
    if (this.#halted) throw stopped();
    if (!this.#possible(change)) throw new Refusal('ILLEGAL_TRANSITION', 'the job is not in a state that allows this');
    const { body, digest, text } = this.#line(change);
    // The line may be there after a failure, so nothing more is written until the journal was read again.
    try { await this.#store.append(text, body.previous); } catch { this.#halted = true; throw stopped(); }
    this.#apply(body as unknown as Change, digest, text);
    this.#fenced = true;
    return digest;
  }
  #line(change: Change): { readonly body: { readonly previous: string }; readonly digest: string; readonly text: string } {
    const body = structuredClone({ seq: this.#seq, previous: this.#last, ...change }), digest = digestJson(body), line = { ...body, digest };
    if (!validate(LINE, line).valid) throw new Refusal('INVALID', 'the record of the job does not have the closed form');
    return { body, digest, text: canonicalJson(line) };
  }
  #one<T>(work: () => Promise<T>): Promise<T> { const next = this.#queue.then(work); this.#queue = next.catch(() => {}); return next; }
}
