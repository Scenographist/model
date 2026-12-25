// Where records are kept. A store only appends whole lines and reads them back.
import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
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
 *
 * `previous` is the digest of the last record that the caller knows, or the start
 * of the chain. A store refuses it when its own last record is another one, so
 * two ledgers cannot both go on from the same place.
 */
export interface JournalStore {
  /** Set only by a store whose lines outlive the process. A host that is not a simulation refuses any other. */
  readonly durable?: true;
  load(): Promise<JournalContent | null>;
  create(header: JournalHeader): Promise<void>;
  append(line: string, previous: string): Promise<void>;
  /** Swaps in a shorter journal. Either the old or the new one is there afterwards. */
  replace(header: JournalHeader, lines: readonly string[], previous: string): Promise<void>;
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

/** Where the chain of these lines ends. Null if the last one is no record. */
function tailOf(header: JournalHeader, lines: readonly string[]): string | null {
  const last = lines.at(-1);
  return last === undefined ? header.start.previous : digestOfLine(last);
}
function digestOfLine(line: string): string | null { try { return (JSON.parse(line) as { digest?: string }).digest ?? null; } catch { return null; } }
const goOn = (tail: string | null, previous: string): void => { if (tail !== previous) throw new Error('something else has written to the journal'); };
const damaged = (): Refusal => new Refusal('JOURNAL_DAMAGED', LEDGER_REASONS.JOURNAL_DAMAGED);

/** One journal in one private file, for offline use by one process at a time. */
export class FileJournal implements JournalStore {
  readonly durable = true;
  readonly #path: string;
  readonly #ops: FileOps;
  #fd: number | null = null;
  #size = 0;
  /** Bytes of an unfinished last line. They go when the first new line comes, after the ledger has verified the rest. */
  #torn = 0;
  #tail: string | null = null;
  /** In the lock file as long as this object holds it. */
  readonly #token = randomUUID();
  #locked = false;

  /** `takeOver` replaces the lock of a process that is known to have ended. */
  constructor(path: string, options: { readonly ops?: FileOps; readonly takeOver?: boolean } = {}) {
    this.#path = path;
    this.#ops = options.ops ?? fileOps;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (options.takeOver && existsSync(this.#lock)) unlinkSync(this.#lock);
    try { writeFileSync(this.#lock, this.#token, { flag: 'wx', mode: 0o600 }); } catch (e) {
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
      fchmodSync(fd, 0o600);
      if (this.#fd !== null) closeSync(this.#fd);
      this.#fd = fd;
      this.#size = end;
      this.#torn = tornBytes;
      this.#tail = tailOf(header, lines);
      return { header, lines, tornBytes };
    } catch (e) { closeSync(fd); throw e; }
  }

  async create(header: JournalHeader): Promise<void> {
    this.#mustHold();
    if (existsSync(this.#path)) throw new Error('the journal already exists');
    this.#swap(header, []);
  }

  async append(line: string, previous: string): Promise<void> {
    this.#mustHold();
    if (this.#fd === null) throw new Error('the journal is not open');
    if (line.includes('\n')) throw new TypeError('a record is one line');
    goOn(this.#tail, previous);
    this.#mustBeMine(this.#size + this.#torn);
    if (this.#torn > 0) { ftruncateSync(this.#fd, this.#size); this.#torn = 0; }
    const data = Buffer.from(`${line}\n`, 'utf8');
    this.#ops.write(this.#fd, data);
    this.#ops.sync(this.#fd);
    this.#size += data.length;
    // Whoever took over while this was written has not read it, or has read it as theirs. Either way it does not count here.
    this.#mustBeMine(this.#size);
    this.#tail = digestOfLine(line);
  }

  async replace(header: JournalHeader, lines: readonly string[], previous: string): Promise<void> {
    this.#mustHold();
    goOn(this.#tail, previous);
    this.#mustBeMine(this.#size + this.#torn);
    this.#swap(header, lines);
  }

  async close(): Promise<void> {
    if (this.#fd !== null) closeSync(this.#fd);
    this.#fd = null;
    if (this.#locked && this.#holds()) unlinkSync(this.#lock);
    this.#locked = false;
  }

  #mustHold(): void {
    if (!this.#locked) throw new Error('the journal is closed');
    if (!this.#holds()) throw new Error('another process has taken over the journal');
  }
  #holds(): boolean { try { return readFileSync(this.#lock, 'utf8') === this.#token; } catch { return false; } }
  /** Still the holder, and the open file is still the journal, with nothing in it that is not known here. */
  #mustBeMine(size: number): void {
    this.#mustHold();
    const file = fstatSync(this.#fd!);
    if (file.size !== size || statSync(this.#path).ino !== file.ino) throw new Error('something else has written to the journal');
  }

  #swap(header: JournalHeader, lines: readonly string[]): void {
    const next = `${this.#path}.next`;
    const data = Buffer.from([canonicalJson(header), ...lines].map((l) => `${l}\n`).join(''), 'utf8');
    // One that a crash left behind may have another mode.
    rmSync(next, { force: true });
    const fd = openSync(next, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { this.#ops.write(fd, data); this.#ops.sync(fd); } finally { closeSync(fd); }
    this.#mustHold();
    this.#ops.rename(next, this.#path);
    const dir = openSync(dirname(join(this.#path)), constants.O_RDONLY);
    try { this.#ops.sync(dir); } finally { closeSync(dir); }
    if (this.#fd !== null) closeSync(this.#fd);
    this.#fd = openSync(this.#path, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW);
    this.#size = data.length;
    this.#torn = 0;
    this.#tail = tailOf(header, lines);
    this.#mustBeMine(this.#size);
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
  async append(line: string, previous: string): Promise<void> { goOn(tailOf(this.header!, this.lines), previous); await this.before?.(line); this.lines.push(line); await this.after?.(line); }
  async replace(header: JournalHeader, lines: readonly string[], previous: string): Promise<void> { goOn(tailOf(this.header!, this.lines), previous); this.header = header; this.lines = [...lines]; }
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
