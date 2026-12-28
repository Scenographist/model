/**
 * Whole documents on the append-only store of #84, for one project in one environment.
 * Each line holds one version of one document and names the line before it by digest.
 * After a failed write nothing is read or saved until the journal was opened again,
 * because nobody knows whether the line is there.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { firstLink, JOURNAL_SCHEMA, type JournalHeader, type JournalStore, MIN_RETENTION_MS } from '../../identity/audit/index.ts';

export interface DocumentsOptions { readonly store: JournalStore; readonly project: string; readonly environment: string; /** A head known from elsewhere. Without one, a cut-off end cannot be seen. */ readonly expect?: { readonly seq: number; readonly digest: string } }
/** `heldBy` is the document that keeps everything after it. */
export interface RetiredDocuments { readonly dropped: number; readonly heldBy: string | null }
/** What the owner of the documents knows about them. */
export interface DocumentRules<C extends { readonly kind: string }> {
  /** Names the journal in a refusal, such as `releases`. */
  readonly name: string;
  /** Why this cannot come next, or null. The same rules hold when it is written and when it is read back. `thinned`: older documents may have been dropped after this line was written. */
  problem(change: C, thinned: boolean): string | null;
  /** Takes it in, and gives the ref of its document. */
  apply(change: C): string;
  /** What has to be known about everything that was ever dropped, as small as it can be. It goes into the line that says so. */
  carry?(dropped: ReadonlySet<string>): unknown;
  /** Takes that in again. False when it has another form. */
  carried?(value: unknown): boolean;
}
type Line = { readonly text: string; readonly ref: string | null };
const RETIRED = 'retired';
const frontOf = ({ start, retired }: JournalHeader): string => digestJson({ start, retired });

export class DocumentJournal<C extends { readonly kind: string }> {
  readonly project: string;
  readonly environment: string;
  readonly #store: JournalStore;
  readonly #rules: DocumentRules<C>;
  #lines: Line[] = [];
  #header: JournalHeader;
  #last: string;
  #halted = false;
  #queue: Promise<unknown> = Promise.resolve();
  private constructor(store: JournalStore, header: JournalHeader, rules: DocumentRules<C>) { this.#store = store; this.#header = header; this.#rules = rules; this.project = header.project; this.environment = header.environment; this.#last = header.start.previous; }
  get #seq(): number { return this.#header.start.seq + this.#lines.length; }
  get #damaged(): Refusal { return new Refusal('JOURNAL_DAMAGED', `the journal of the ${this.#rules.name} does not verify`); }
  get #stopped(): Refusal { return new Refusal('JOURNAL_UNAVAILABLE', `the journal of the ${this.#rules.name} cannot be read or written now`); }

  /** Reads and verifies everything. The journal of another project or environment is refused. */
  static async open<C extends { readonly kind: string }>({ store, project, environment, expect }: DocumentsOptions, rules: DocumentRules<C>): Promise<DocumentJournal<C>> {
    const first = firstLink(project, environment), found = await store.load();
    const header: JournalHeader = found?.header ?? { schema: JOURNAL_SCHEMA, project, environment, start: { seq: 0, previous: first }, retired: 0 };
    if (!found) await store.create(header);
    else if (header.project !== project || header.environment !== environment) throw new Refusal('JOURNAL_FOREIGN', 'the journal belongs to another project or environment');
    const j = new DocumentJournal(store, header, rules);
    if (header.retired !== header.start.seq || (header.start.seq === 0 && header.start.previous !== first)) throw j.#damaged;
    let seen = !expect || (expect.seq === header.start.seq - 1 && expect.digest === header.start.previous), vouched: unknown = null;
    // Retiring always writes its line at the end, so every line after the last one was written with all that is here.
    const lines = found?.lines ?? [], thinnedTo = lines.findLastIndex((t) => { try { return (JSON.parse(t) as { kind?: unknown } | null)?.kind === RETIRED; } catch { return false; } });
    for (const [i, text] of lines.entries()) {
      let line: unknown;
      try { line = JSON.parse(text); } catch { throw j.#damaged; }
      if (!isPlainObject(line) || canonicalJson(line) !== text) throw j.#damaged;
      const { digest, ...body } = line, { seq, previous, ...change } = body;
      if (seq !== j.#seq || previous !== j.#last || typeof digest !== 'string' || digestJson(body) !== digest) throw j.#damaged;
      if (change['kind'] === RETIRED) { if (Object.keys(change).length !== (rules.carried ? 3 : 2) || typeof change['front'] !== 'string' || rules.carried?.(change['carry']) === false) throw j.#damaged; vouched = change['front']; j.#add(null, digest, text); } else {
        if (rules.problem(change as unknown as C, i < thinnedTo) !== null) throw j.#damaged;
        j.#add(rules.apply(change as unknown as C), digest, text);
      }
      if (expect?.seq === seq && expect?.digest === digest) seen = true;
    }
    // The front can be missing only where the journal itself has said so.
    if (header.start.seq > 0 && vouched !== frontOf(header)) throw j.#damaged;
    if (!seen) throw new Refusal('JOURNAL_TRUNCATED', `the journal of the ${rules.name} misses a line that is known from elsewhere`);
    return j;
  }

  get halted(): boolean { return this.#halted; }
  get durable(): boolean { return this.#store.durable === true; }
  /** The last line. Keep it elsewhere and pass it as `expect`. */
  get head(): { readonly seq: number; readonly digest: string } { return { seq: this.#seq - 1, digest: this.#last }; }

  /** A copy of what is there, or a refusal when nobody knows. */
  read<T>(found: T | undefined): T | null { if (this.#halted) throw this.#stopped; return found === undefined ? null : structuredClone(found); }
  /** Returns when it is stored for good. `more` is asked for this write only, and says why not, that it is there already, or null. */
  put(given: C, more: (change: C) => string | null | typeof THERE = () => null): Promise<void> {
    return this.#one(async () => {
      let c: C;
      try { c = structuredClone(given); } catch { throw new Refusal('DOCUMENT_REFUSED', 'it is not data'); }
      // Asked first: what is there already may rest on something that was dropped since.
      const own = more(c);
      if (own === THERE) return;
      const problem = this.#rules.problem(c, false) ?? own;
      if (problem !== null) throw new Refusal('DOCUMENT_REFUSED', problem);
      const { text, digest } = this.#line(c);
      try { await this.#store.append(text, this.#last); } catch { this.#halted = true; throw this.#stopped; }
      this.#add(this.#rules.apply(c), digest, text);
    });
  }
  /** Drops the oldest documents, never a part of one, and stops at the first line of one that `kept` names. `gone` hears which went. */
  retire(before: number, clock: Clock, kept: () => ReadonlySet<string>, gone: (refs: ReadonlySet<string>) => void): Promise<RetiredDocuments> {
    return this.#one(async () => {
      if (!(before <= clock.now() - MIN_RETENTION_MS)) throw new Refusal('RETENTION', `${this.#rules.name} of this age must be kept`);
      const keep = kept(), last = new Map(this.#lines.map((l, i) => [l.ref, i]));
      let cut = 0, reach = -1, heldBy: string | null = null;
      for (const [i, { ref }] of this.#lines.entries()) {
        if (ref !== null && keep.has(ref)) { heldBy = ref; break; }
        reach = Math.max(reach, ref === null ? i : last.get(ref)!);
        if (reach === i) cut = i + 1;
      }
      const dropped = new Set(this.#lines.slice(0, cut).flatMap((l) => l.ref ?? []));
      if (dropped.size === 0) return { dropped: 0, heldBy };
      const rest = this.#lines.slice(cut), { digest } = JSON.parse(this.#lines[cut - 1]!.text) as { digest: string }, { start, retired } = this.#header;
      // In the same swap, so that the header and the line that vouches for it cannot part.
      const header: JournalHeader = { ...this.#header, start: { seq: start.seq + cut, previous: digest }, retired: retired + cut }, made = this.#line({ kind: RETIRED, front: frontOf(header), ...(this.#rules.carry ? { carry: this.#rules.carry(dropped) } : {}) });
      try { await this.#store.replace(header, [...rest.map((l) => l.text), made.text], this.#last); } catch { this.#halted = true; throw this.#stopped; }
      this.#header = header; this.#lines = rest;
      gone(dropped);
      this.#add(null, made.digest, made.text);
      return { dropped: dropped.size, heldBy };
    });
  }

  #line(change: object): { readonly text: string; readonly digest: string } { const body = { seq: this.#seq, previous: this.#last, ...change }, digest = digestJson(body); return { digest, text: canonicalJson({ ...body, digest }) }; }
  #add(ref: string | null, digest: string, text: string): void { this.#lines.push({ text, ref }); this.#last = digest; }
  #one<T>(work: () => Promise<T>): Promise<T> { const next = this.#queue.then(() => { if (this.#halted) throw this.#stopped; return work(); }); this.#queue = next.catch(() => {}); return next; }
}
/** For `put`: this very document is there, so there is nothing to write. */
export const THERE = Symbol('there');
