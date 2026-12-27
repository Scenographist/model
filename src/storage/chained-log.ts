// A short list of events that must survive a crash. The lines are kept by the
// append-only store of #84. Here each line names the one before it by digest, so
// a line that was lost, changed or moved is seen when the file is read again.
import { FileJournal, firstLink, JOURNAL_SCHEMA, type JournalContent, type JournalHeader, type JournalStore } from '../cloudflare/identity/audit/journal.ts';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { digestJson } from '../core/digest.ts';
import { canonicalJson, type Schema, validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';

export { FileJournal, type JournalContent, type JournalStore };
export interface LogName { readonly project: string; readonly environment: string }
/** The last three names belong to the chain. */
export interface LogEvent { readonly event: string; readonly at: number; readonly seq?: never; readonly previous?: never; readonly digest?: never }

const DIGEST = { type: 'string', pattern: '^[0-9a-f]{64}$' }, TIME = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const NAME = { type: 'string', minLength: 1, maxLength: 64 };
const HEADER = { type: 'object', additionalProperties: false, required: ['schema', 'project', 'environment', 'start', 'retired'], properties: { schema: { const: JOURNAL_SCHEMA }, project: NAME, environment: NAME, retired: TIME, start: { type: 'object', additionalProperties: false, required: ['seq', 'previous'], properties: { seq: TIME, previous: DIGEST } } } };
/** One kind of event: a closed object. `at` and the link are added here. */
export const eventSchema = (event: string, properties: Readonly<Record<string, unknown>>): Schema => {
  const all = { seq: TIME, previous: DIGEST, digest: DIGEST, at: TIME, event: { const: event }, ...properties };
  return { type: 'object', additionalProperties: false, required: Object.keys(all), properties: all };
};

const damaged = (why: string): Refusal => new Refusal('STORE_DAMAGED', `the store does not verify: ${why}`);
const stopped = (): Refusal => new Refusal('STORE_DOWN', 'the store cannot be written');

/** Checks every line and the chain. It writes nothing, so it can also read a copy. */
export function readLog<E extends LogEvent>({ header, lines }: JournalContent, name: LogName, schemas: Readonly<Record<string, Schema>>): { readonly events: readonly E[]; readonly head: string } {
  if (header.project !== name.project || header.environment !== name.environment) throw new Refusal('STORE_FOREIGN', 'the store holds something else');
  if (header.retired !== header.start.seq || (header.start.seq === 0 && header.start.previous !== firstLink(name.project, name.environment))) throw damaged('its first line');
  let { previous } = header.start, { seq } = header.start, latest = 0;
  const events = lines.map((text) => {
    let line: unknown;
    try { line = JSON.parse(text); } catch { throw damaged(`line ${seq}`); }
    const schema = schemas[(line as { event?: string } | null)?.event ?? ''];
    if (!schema || !validate(schema, line).valid || canonicalJson(line) !== text) throw damaged(`line ${seq}`);
    const { digest, seq: n, previous: before, ...event } = line as { event: string; at: number; digest: string; seq: number; previous: string };
    if (n !== seq || before !== previous || event.at < latest || digestJson({ ...event, seq: n, previous: before }) !== digest) throw damaged(`line ${seq}`);
    previous = digest; seq++; latest = event.at;
    return event as unknown as E;
  });
  return { events, head: previous };
}

export class ChainedLog<E extends LogEvent> {
  readonly #store: JournalStore;
  readonly #name: LogName;
  #seq: number;
  #head: string;
  #lines: number;
  #waiting = 0;
  #halted = false;
  #queue: Promise<unknown> = Promise.resolve();
  private constructor(store: JournalStore, name: LogName, seq: number, head: string, lines: number) { this.#store = store; this.#name = name; this.#seq = seq; this.#head = head; this.#lines = lines; }

  /** `create` allows a store that does not exist yet. Without it a file that has gone is an error, and not an empty memory. */
  static async open<E extends LogEvent>(o: { readonly store: JournalStore; readonly name: LogName; readonly schemas: Readonly<Record<string, Schema>>; readonly create: boolean }): Promise<{ readonly log: ChainedLog<E>; readonly events: readonly E[] }> {
    let found: JournalContent | null;
    try { found = await o.store.load(); } catch (e) { throw e instanceof Refusal ? damaged('its first line') : stopped(); }
    if (!found) {
      if (!o.create) throw new Refusal('STORE_MISSING', 'the store is not there');
      found = { header: { schema: JOURNAL_SCHEMA, ...o.name, start: { seq: 0, previous: firstLink(o.name.project, o.name.environment) }, retired: 0 }, lines: [], tornBytes: 0 };
      try { await o.store.create(found.header); } catch { throw stopped(); }
    }
    const { events, head } = readLog<E>(found, o.name, o.schemas);
    return { log: new ChainedLog<E>(o.store, o.name, found.header.start.seq + events.length, head, events.length), events };
  }

  /** After one failed write nobody knows what the file holds, so nothing more is written until it has been read again. */
  get halted(): boolean { return this.#halted; }
  get lines(): number { return this.#lines; }
  /** Every event that was given to `append` is in the file. */
  get idle(): boolean { return this.#waiting === 0; }

  #next<T>(work: () => Promise<T>): Promise<T> {
    this.#waiting++;
    const done = this.#queue.then(async () => {
      if (this.#halted) throw stopped();
      try { return await work(); } catch { this.#halted = true; throw stopped(); }
    }).finally(() => { this.#waiting--; });
    this.#queue = done.catch(() => undefined);
    return done;
  }
  #line(event: E, seq: number, previous: string): { text: string; digest: string } {
    const body = { ...(event as LogEvent), seq, previous }, digest = digestJson(body);
    return { text: canonicalJson({ ...body, digest }), digest };
  }

  /** Resolves when the event is durable. */
  append(event: E): Promise<void> {
    return this.#next(async () => {
      const { text, digest } = this.#line(event, this.#seq, this.#head);
      await this.#store.append(text, this.#head);
      this.#seq++; this.#lines++; this.#head = digest;
    });
  }
  /** Puts a shorter list in place of the whole one. The chain goes on, so an older copy of the file does not fit any more. */
  replace(events: readonly E[]): Promise<void> {
    return this.#next(async () => {
      const header: JournalHeader = { schema: JOURNAL_SCHEMA, ...this.#name, start: { seq: this.#seq, previous: this.#head }, retired: this.#seq };
      let head = this.#head, seq = this.#seq;
      const lines = events.map((e) => { const l = this.#line(e, seq++, head); head = l.digest; return l.text; });
      await this.#store.replace(header, lines, this.#head);
      this.#seq = seq; this.#head = head; this.#lines = lines.length;
    });
  }
  async close(): Promise<void> { await this.#queue; this.#halted = true; await this.#store.close(); }
}

/** The lines of a file, for reading only. `FileJournal` takes the lock and is the only way to write. */
export function contentOf(bytes: Buffer): JournalContent {
  const end = bytes.lastIndexOf(0x0a) + 1, [first, ...lines] = bytes.subarray(0, end).toString('utf8').split('\n').slice(0, -1);
  let header: unknown;
  try { header = JSON.parse(first ?? ''); } catch { throw damaged('its first line'); }
  if (!validate(HEADER, header).valid) throw damaged('its first line');
  return { header: header as JournalHeader, lines, tornBytes: bytes.length - end };
}

const MAX_BYTES = 64 * 2 ** 20;
/** The same for a file by its path. It takes no lock and changes nothing. */
export function readContent(path: string): JournalContent {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { throw new Refusal('STORE_MISSING', 'the store cannot be opened'); }
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.size > MAX_BYTES) throw damaged('this is not a store');
    return contentOf(readFileSync(fd));
  } finally { closeSync(fd); }
}
