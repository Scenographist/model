/**
 * The queue on disk. #84 knows a write from the moment its approval is used.
 * Before that there is only the job, and this keeps it. It uses the append-only
 * store of #84, in a file of its own. Each line names the one before it by digest.
 */
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, type JsonObject, type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { firstLink, JOURNAL_SCHEMA, type JournalStore } from '../../identity/audit/index.ts';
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
  object({ ...link, event: { const: 'started' }, jobRef: REF, dispatchAuditId: REF }),
  object({ ...link, event: { const: 'settled' }, jobRef: REF, state: oneOf(...ENDS), reason: CODE }),
] };
type End = (typeof ENDS)[number];
type Change = { readonly event: 'queued'; readonly record: JobRecord } | { readonly event: 'started'; readonly jobRef: string; readonly dispatchAuditId: string } | { readonly event: 'settled'; readonly jobRef: string; readonly state: End; readonly reason: string };
interface Row { readonly record: JobRecord; started: string | null; state: End | 'open'; receipt: string | null }
const damaged = (): Refusal => new Refusal('JOURNAL_DAMAGED', 'the journal of the jobs does not verify'), stopped = (): Refusal => new Refusal('JOURNAL_UNAVAILABLE', 'the journal of the jobs cannot be written');

export class JobJournal implements LedgerPort {
  readonly #store: JournalStore;
  readonly #rows = new Map<string, Row>();
  readonly #keys = new Map<string, Row>();
  /** The job that holds each plan. One that sent nothing gives it back. */
  readonly #plans = new Map<string, Row>();
  #seq = 0;
  #last: string;
  #halted = false;
  #queue: Promise<unknown> = Promise.resolve();
  private constructor(store: JournalStore, first: string) { this.#store = store; this.#last = first; }

  /** Reads and verifies everything. A journal of another project is refused. */
  static async open({ store, project, environment, expect }: { readonly store: JournalStore; readonly project: string; readonly environment: string; /** A head known from elsewhere, as in #84. */ readonly expect?: { readonly seq: number; readonly digest: string } }): Promise<JobJournal> {
    const first = firstLink(project, environment), found = await store.load();
    if (!found) await store.create({ schema: JOURNAL_SCHEMA, project, environment, start: { seq: 0, previous: first }, retired: 0 });
    else if (found.header.project !== project || found.header.environment !== environment) throw new Refusal('JOURNAL_FOREIGN', 'the journal belongs to another project or environment');
    else if (found.header.start.seq !== 0 || found.header.start.previous !== first || found.header.retired !== 0) throw damaged();
    const journal = new JobJournal(store, first);
    let seen = !expect || (expect.seq === -1 && expect.digest === first);
    for (const text of found?.lines ?? []) {
      let line: unknown;
      try { line = JSON.parse(text); } catch { throw damaged(); }
      if (!validate(LINE, line).valid || canonicalJson(line) !== text) throw damaged();
      const { digest, ...body } = line as JsonObject & { digest: string }, change = body as unknown as Change & { seq: number; previous: string };
      if (digestJson(body) !== digest || change.seq !== journal.#seq || change.previous !== journal.#last || !journal.#possible(change)) throw damaged();
      if (change.event === 'queued' && (change.record.project !== project || change.record.environment !== environment)) throw damaged();
      journal.#apply(change, digest);
      if (expect?.seq === change.seq && expect.digest === digest) seen = true;
    }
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
  async start(jobRef: string, dispatchAuditId: string): Promise<void> { await this.#one(() => this.#append({ event: 'started', jobRef, dispatchAuditId })); }
  /** The receipt is the line itself. The same end twice is one line. */
  settle(jobRef: string, state: End, reason: string): Promise<string> {
    return this.#one(async () => {
      const r = this.#rows.get(jobRef);
      if (r?.state === state && r.receipt) return r.receipt;
      return `ref_${await this.#append({ event: 'settled', jobRef, state, reason })}`;
    });
  }
  /** The last line. Keep it elsewhere: with it, a cut or older journal can be noticed. */
  get head(): { readonly seq: number; readonly digest: string } { return { seq: this.#seq - 1, digest: this.#last }; }
  open(): OpenRecord[] { return [...this.#rows.values()].filter((r) => r.state === 'open' || r.state === 'unknown').map((r) => ({ ...r.record, dispatchAuditId: r.started })); }

  #holder(planRef: string | null): Row | undefined { return planRef === null ? undefined : this.#plans.get(planRef); }
  #possible(c: Change): boolean {
    if (c.event === 'queued') return !this.#rows.has(c.record.jobRef) && !this.#keys.has(c.record.key) && !this.#holder(c.record.planRef);
    const r = this.#rows.get(c.jobRef);
    if (c.event === 'started') return r?.state === 'open' && r.started === null;
    // Only a job that was started can have an outcome.
    return r !== undefined && (r.state === 'open' || r.state === 'unknown') && (c.state === 'cancelled-before-send' ? r.state === 'open' : r.started !== null);
  }
  #apply(c: Change, digest: string): void {
    if (c.event === 'queued') {
      const row: Row = { record: c.record, started: null, state: 'open', receipt: null };
      this.#rows.set(c.record.jobRef, row); this.#keys.set(c.record.key, row);
      if (c.record.planRef !== null) this.#plans.set(c.record.planRef, row);
    } else {
      const row = this.#rows.get(c.jobRef)!;
      if (c.event === 'started') row.started = c.dispatchAuditId; else { row.state = c.state; row.receipt = `ref_${digest}`; }
      if (row.state === 'cancelled-before-send' && row.record.planRef !== null) this.#plans.delete(row.record.planRef);
    }
    this.#seq++; this.#last = digest;
  }
  async #append(change: Change): Promise<string> {
    if (this.#halted) throw stopped();
    if (!this.#possible(change)) throw new Refusal('ILLEGAL_TRANSITION', 'the job is not in a state that allows this');
    const body = structuredClone({ seq: this.#seq, previous: this.#last, ...change }), digest = digestJson(body), line = { ...body, digest };
    if (!validate(LINE, line).valid) throw new Refusal('INVALID', 'the record of the job does not have the closed form');
    // The line may be there after a failure, so nothing more is written until the journal was read again.
    try { await this.#store.append(canonicalJson(line), body.previous); } catch { this.#halted = true; throw stopped(); }
    this.#apply(body as unknown as Change, digest);
    return digest;
  }
  #one<T>(work: () => Promise<T>): Promise<T> { const next = this.#queue.then(work); this.#queue = next.catch(() => {}); return next; }
}
