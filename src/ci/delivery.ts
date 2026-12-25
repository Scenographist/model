import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { closed, HEX40, HEX64, recordDigest, safePath, sha256 } from '../policy/index.ts';
import type { ProductCi } from './product-ci.ts';

export const DELIVERY_LIMITS: Readonly<Record<'fileBytes' | 'totalBytes' | 'files' | 'artifacts' | 'attempts', number>> = Object.freeze({ fileBytes: 8 * 1024 ** 2, totalBytes: 64 * 1024 ** 2, files: 2_000, artifacts: 500, attempts: 50 });
const COLLECTION = 'sceno.intelligence.collection/v1';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CODE = /^[a-z][a-z0-9:-]{0,63}$/;
const WORD = /^[a-z_]{1,32}$/;
const OUTCOMES = ['verified', 'unbound', 'untrusted', 'refused', 'missing'];

export interface CollectedRun {
  readonly id: string;
  readonly attempt: number;
  readonly workflowPath: string;
  readonly headSha: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
}
export interface CollectedArtifact {
  readonly name: string;
  readonly recordId: string | null;
  readonly outcome: string;
  readonly manifestDigest: string | null;
  readonly problems: readonly string[];
  /** Redacted text of the stored members, already checked against the digests in the record. */
  readonly files: ReadonlyMap<string, Buffer>;
  /** Members the collector saw and did not keep, because they were unreadable or private. */
  readonly withheld: ReadonlySet<string>;
  /** Same bytes and same record give the same value, whatever directory they came in. */
  readonly contentDigest: string;
}
export interface CollectedAttempt {
  readonly run: CollectedRun;
  readonly artifacts: readonly CollectedArtifact[];
  /** Refusals the collector could not name. */
  readonly unnamed: number;
}

/** A closed code for a delivery that cannot be read. File names and contents are never in it. */
export class DeliveryError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'DeliveryError';
    this.code = code;
  }
}
const need = (ok: boolean, code: string): void => {
  if (!ok) throw new DeliveryError(code);
};
const codes = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 64 && v.every((c) => typeof c === 'string' && CODE.test(c));

interface Budget { bytes: number; files: number }

function read(path: string, budget: Budget): Buffer {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new DeliveryError('unreadable-file');
  }
  try {
    const s = fstatSync(fd);
    need(s.isFile() && s.nlink === 1, 'not-a-plain-file');
    need(s.size <= DELIVERY_LIMITS.fileBytes && budget.bytes + s.size <= DELIVERY_LIMITS.totalBytes && budget.files < DELIVERY_LIMITS.files, 'too-large');
    budget.bytes += s.size;
    budget.files++;
    const out = Buffer.alloc(s.size + 1);
    let n = 0;
    for (let got = -1; got !== 0 && n < out.length; n += got) got = readSync(fd, out, n, out.length - n, null);
    need(n === s.size, 'changed-while-reading');
    return out.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

function list(dir: string): string[] {
  const s = lstatSync(dir, { throwIfNoEntry: false });
  need(s?.isDirectory() ?? false, 'unreadable-directory');
  const names = readdirSync(dir).sort();
  need(names.length <= DELIVERY_LIMITS.files, 'too-large');
  return names;
}

function walk(dir: string, prefix = '', depth = 0): string[] {
  need(depth <= 16, 'too-deep');
  return list(dir).flatMap((name) => {
    const path = join(dir, name);
    return lstatSync(path).isDirectory() ? walk(path, `${prefix}${name}/`, depth + 1) : [prefix + name];
  });
}

function runOf(v: unknown): CollectedRun {
  const r = v as Record<string, unknown> | null;
  need(r !== null && typeof r === 'object' && typeof r['id'] === 'string' && /^[1-9]\d{0,19}$/.test(r['id']) && Number.isSafeInteger(r['attempt']) && (r['attempt'] as number) >= 1 &&
    typeof r['headSha'] === 'string' && HEX40.test(r['headSha']) && typeof r['workflowPath'] === 'string' && /^\.github\/workflows\/[A-Za-z0-9_.-]{1,100}\.ya?ml$/.test(r['workflowPath']) &&
    typeof r['event'] === 'string' && /^[a-z_]{1,64}$/.test(r['event']) && typeof r['status'] === 'string' && WORD.test(r['status']) && (r['conclusion'] === null || (typeof r['conclusion'] === 'string' && WORD.test(r['conclusion']))), 'malformed-record');
  return { id: r!['id'] as string, attempt: r!['attempt'] as number, headSha: r!['headSha'] as string, workflowPath: r!['workflowPath'] as string, event: r!['event'] as string, status: r!['status'] as string, conclusion: r!['conclusion'] as string | null };
}

/**
 * Reads one `<run>/<attempt>` directory written by the product collector. The
 * collector's claims are checked again: identity, record id, and the digest of
 * every stored file. Nothing here is executed or imported.
 */
export function readAttempt(ci: ProductCi, dir: string, repository: string): CollectedAttempt {
  const budget: Budget = { bytes: 0, files: 0 };
  const parse = (path: string): unknown => {
    const bytes = read(path, budget);
    try {
      return ci.parse(bytes);
    } catch {
      throw new DeliveryError('malformed-json');
    }
  };
  const doc = parse(join(dir, '_run.json'));
  if (!closed(doc, ['schema', 'repository', 'run', 'trust', 'otherAttempts', 'artifacts'])) throw new DeliveryError('malformed-record');
  need(doc['schema'] === COLLECTION && doc['repository'] === repository && Array.isArray(doc['artifacts']) && doc['artifacts'].length <= DELIVERY_LIMITS.artifacts, 'malformed-record');
  const run = runOf(doc['run']);
  const trusted = (doc['trust'] as { trusted?: unknown } | null)?.trusted === true;
  const runDigest = recordDigest([doc['run'], doc['trust']]);

  const names = new Set<string>();
  let unnamed = 0;
  const artifacts: CollectedArtifact[] = [];
  for (const row of doc['artifacts'] as unknown[]) {
    if (!closed(row, ['name', 'outcome', 'problems'], ['id']) || !OUTCOMES.includes(row['outcome'] as string) || !codes(row['problems'])) throw new DeliveryError('malformed-record');
    if (row['name'] === null) {
      need(row['outcome'] === 'refused', 'malformed-record');
      unnamed++;
      continue;
    }
    const name = row['name'];
    need(typeof name === 'string' && NAME.test(name) && !names.has(name), 'malformed-record');
    names.add(name as string);
    artifacts.push(readArtifact(name as string, row, trusted));
  }
  for (const entry of list(dir)) need(entry === '_run.json' || names.has(entry), 'unlisted-entry');
  return { run, artifacts, unnamed };

  function readArtifact(name: string, row: Record<string, unknown>, isTrusted: boolean): CollectedArtifact {
    const problems = (row['problems'] as string[]).map((c) => (ci.collectorProblems.includes(c) ? c : 'unknown-problem'));
    const withheld = new Set<string>();
    const files = new Map<string, Buffer>();
    const base = { name, recordId: null as string | null, outcome: row['outcome'] as string, manifestDigest: null as string | null };
    const finish = (record: unknown): CollectedArtifact => ({
      ...base, problems: [...new Set(problems)].sort(), files, withheld,
      contentDigest: recordDigest([runDigest, row, record ?? null, [...files].map(([p, b]) => [p, sha256(b)]).sort()]),
    });
    const id = ci.eventId(repository, run.id, run.attempt, name);
    if (row['id'] !== id) problems.push('record-id-mismatch');
    const home = join(dir, name);
    if (base.outcome === 'refused') {
      // The collector keeps nothing of a refused artifact, so a directory for one did not come from it.
      if (lstatSync(home, { throwIfNoEntry: false })) problems.push('unlisted-entry');
      return finish(null);
    }
    try {
      const record = parse(join(home, 'record.json'));
      if (!closed(record, ['schema', 'repository', 'run', 'trust', 'id', 'artifact', 'outcome', 'problems', 'members'], ['zipCode', 'manifestDigest'])) throw new DeliveryError('malformed-record');
      need(record['schema'] === COLLECTION && record['repository'] === repository && recordDigest([record['run'], record['trust']]) === runDigest, 'record-mismatch');
      need(record['id'] === id && (record['artifact'] as { name?: unknown } | null)?.name === name && record['outcome'] === row['outcome'] && recordDigest(record['problems']) === recordDigest(row['problems']), 'record-mismatch');
      need(record['manifestDigest'] === undefined || (typeof record['manifestDigest'] === 'string' && HEX64.test(record['manifestDigest'])), 'malformed-record');
      need(base.outcome !== 'verified' || (isTrusted && (record['problems'] as unknown[]).length === 0 && record['manifestDigest'] !== undefined), 'record-mismatch');
      const members = record['members'];
      need(Array.isArray(members) && members.length <= DELIVERY_LIMITS.files, 'malformed-record');
      const stored = new Map<string, string>();
      for (const m of members as Record<string, unknown>[]) {
        need(m !== null && typeof m === 'object' && safePath(m['path']) && !stored.has(m['path'] as string), 'malformed-record');
        if (m['stored'] !== true) {
          withheld.add(m['path'] as string);
          continue;
        }
        need(typeof m['storedSha256'] === 'string' && HEX64.test(m['storedSha256']), 'malformed-record');
        stored.set(m['path'] as string, m['storedSha256'] as string);
      }
      const present = lstatSync(join(home, 'files'), { throwIfNoEntry: false }) ? walk(join(home, 'files')) : [];
      need(list(home).every((e) => e === 'record.json' || e === 'files') && present.every((p) => stored.has(p)), 'unlisted-entry');
      for (const [path, digest] of stored) {
        const bytes = read(join(home, 'files', path), budget);
        need(sha256(bytes) === digest, 'stored-digest-mismatch');
        files.set(path, bytes);
      }
      base.recordId = id;
      base.manifestDigest = (record['manifestDigest'] as string | undefined) ?? null;
      return finish(record);
    } catch (error) {
      if (!(error instanceof DeliveryError)) throw error;
      files.clear();
      problems.push(error.code);
      base.outcome = 'refused';
      return finish(null);
    }
  }
}

/** Every attempt directory of one run under a delivery root, newest attempt last. */
export function attemptDirs(root: string, runId: string): { readonly attempt: number; readonly dir: string }[] {
  const base = join(root, runId);
  if (!lstatSync(base, { throwIfNoEntry: false })) return [];
  const names = list(base).filter((n) => /^[1-9]\d{0,3}$/.test(n));
  need(names.length <= DELIVERY_LIMITS.attempts, 'too-large');
  return names.map((n) => ({ attempt: Number(n), dir: join(base, n) })).sort((a, b) => a.attempt - b.attempt);
}
