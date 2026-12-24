// Where records are kept. A store only appends whole lines and reads them back.
import { closeSync, constants, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sha256 } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { LEDGER_REASONS } from './record.ts';

export const JOURNAL_SCHEMA = 'sceno.cloudflare.audit-journal/v1';
/** First line of a journal. It says whose it is and where its chain begins. */
export interface JournalHeader {
  readonly schema: typeof JOURNAL_SCHEMA;
  readonly project: string;
  readonly environment: string;
  readonly start: { readonly seq: number; readonly previous: string };
  /** Records dropped by retention so far. */
  readonly retired: number;
}
export interface JournalContent { readonly header: JournalHeader; readonly lines: readonly string[]; /** Bytes of an unfinished last line, which nobody was told about. */ readonly tornBytes: number }

/**
 * `append` resolves only when the line is durable. If it rejects, the line may
 * or may not be there, so the ledger stops until it has read the journal again.
 */
export interface JournalStore {
  load(): Promise<JournalContent | null>;
  create(header: JournalHeader): Promise<void>;
  append(line: string): Promise<void>;
  /** Swaps in a shorter journal. Either the old or the new one is there afterwards. */
  replace(header: JournalHeader, lines: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

/** The system calls that matter for durability. Tests make each of them fail. */
export interface FileOps {
  write(fd: number, data: Buffer): void;
  sync(fd: number): void;
  rename(from: string, to: string): void;
}
export const fileOps: FileOps = {
  write(fd, data) { for (let n = 0; n < data.length;) n += writeSync(fd, data, n); },
  sync: fsyncSync,
  rename: renameSync,
};

const damaged = (): Refusal => new Refusal('JOURNAL_DAMAGED', LEDGER_REASONS.JOURNAL_DAMAGED);

/** One journal in one private file, for offline use by one process at a time. */
export class FileJournal implements JournalStore {
  readonly #path: string;
  readonly #ops: FileOps;
  #fd: number | null = null;
  #size = 0;
  #locked = false;

  /** `takeOver` replaces the lock of a process that is known to have ended. */
  constructor(path: string, options: { readonly ops?: FileOps; readonly takeOver?: boolean } = {}) {
    this.#path = path;
    this.#ops = options.ops ?? fileOps;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (options.takeOver && existsSync(this.#lock)) unlinkSync(this.#lock);
    try { closeSync(openSync(this.#lock, 'wx', 0o600)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Refusal('JOURNAL_LOCKED', LEDGER_REASONS.JOURNAL_LOCKED);
      throw e;
    }
    this.#locked = true;
  }
  get #lock(): string { return `${this.#path}.lock`; }

  async load(): Promise<JournalContent | null> {
    this.#mustHold();
    if (!existsSync(this.#path)) return null;
    const fd = openSync(this.#path, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW);
    try {
      const bytes = readFileSync(fd);
      const end = bytes.lastIndexOf(0x0a) + 1;
      const text = bytes.subarray(0, end).toString('utf8');
      const [first, ...lines] = text.split('\n').slice(0, -1);
      if (first === undefined) throw damaged();
      const header = parseHeader(first);
      const tornBytes = bytes.length - end;
      if (tornBytes > 0) { ftruncateSync(fd, end); this.#ops.sync(fd); }
      if (this.#fd !== null) closeSync(this.#fd);
      this.#fd = fd;
      this.#size = end;
      return { header, lines, tornBytes };
    } catch (e) { closeSync(fd); throw e; }
  }

  async create(header: JournalHeader): Promise<void> {
    this.#mustHold();
    if (existsSync(this.#path)) throw new Error('the journal already exists');
    this.#swap([canonicalJson(header)]);
  }

  async append(line: string): Promise<void> {
    this.#mustHold();
    if (this.#fd === null) throw new Error('the journal is not open');
    if (line.includes('\n')) throw new TypeError('a record is one line');
    if (fstatSync(this.#fd).size !== this.#size) throw new Error('something else has written to the journal');
    const data = Buffer.from(`${line}\n`, 'utf8');
    this.#ops.write(this.#fd, data);
    this.#ops.sync(this.#fd);
    this.#size += data.length;
  }

  async replace(header: JournalHeader, lines: readonly string[]): Promise<void> {
    this.#mustHold();
    this.#swap([canonicalJson(header), ...lines]);
  }

  async close(): Promise<void> {
    if (this.#fd !== null) closeSync(this.#fd);
    this.#fd = null;
    if (this.#locked) unlinkSync(this.#lock);
    this.#locked = false;
  }

  #mustHold(): void { if (!this.#locked) throw new Error('the journal is closed'); }

  #swap(lines: readonly string[]): void {
    const next = `${this.#path}.next`;
    const data = Buffer.from(lines.map((l) => `${l}\n`).join(''), 'utf8');
    const fd = openSync(next, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try { this.#ops.write(fd, data); this.#ops.sync(fd); } finally { closeSync(fd); }
    this.#ops.rename(next, this.#path);
    const dir = openSync(dirname(join(this.#path)), constants.O_RDONLY);
    try { this.#ops.sync(dir); } finally { closeSync(dir); }
    if (this.#fd !== null) closeSync(this.#fd);
    this.#fd = openSync(this.#path, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW);
    this.#size = data.length;
  }
}

/** Forgets everything when the process ends. For tests of what does not concern storage. */
export class MemoryJournal implements JournalStore {
  header: JournalHeader | null = null;
  lines: string[] = [];
  /** Runs before a line is kept. Throw to make the append fail. */
  before: ((line: string) => void | Promise<void>) | null = null;
  /** Runs after a line is kept and before the ledger hears of it. */
  after: ((line: string) => void | Promise<void>) | null = null;
  async load(): Promise<JournalContent | null> { return this.header && { header: this.header, lines: [...this.lines], tornBytes: 0 }; }
  async create(header: JournalHeader): Promise<void> { this.header = header; }
  async append(line: string): Promise<void> { await this.before?.(line); this.lines.push(line); await this.after?.(line); }
  async replace(header: JournalHeader, lines: readonly string[]): Promise<void> { this.header = header; this.lines = [...lines]; }
  async close(): Promise<void> { /* nothing is open */ }
}

export const firstLink = (project: string, environment: string): string => sha256(canonicalJson({ schema: JOURNAL_SCHEMA, project, environment }));

function parseHeader(line: string): JournalHeader {
  let h: unknown;
  try { h = JSON.parse(line); } catch { throw damaged(); }
  const start = isPlainObject(h) ? h['start'] : null;
  if (!isPlainObject(h) || Object.keys(h).length !== 5 || h['schema'] !== JOURNAL_SCHEMA || typeof h['project'] !== 'string' || typeof h['environment'] !== 'string' || !Number.isSafeInteger(h['retired'])
    || !isPlainObject(start) || Object.keys(start).length !== 2 || !Number.isSafeInteger(start['seq']) || typeof start['previous'] !== 'string') throw damaged();
  return h as unknown as JournalHeader;
}
