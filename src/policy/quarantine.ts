import { chmodSync, closeSync, constants, copyFileSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closed, HEX64, sha256 } from './digest.ts';
import type { AssetFacts, PolicyDecision, PolicyEngine } from './engine.ts';
import { PolicyError } from './engine.ts';
import type { ProductModules } from './product-modules.ts';
import { loadStrictRunner } from './strict-runner.ts';
import type { StrictRunner } from './strict-runner.ts';

export interface QuarantineLimits {
  readonly fileBytes: number;
  readonly archiveEntries: number;
  /** Everything all nested archives may expand to, together. */
  readonly expandedBytes: number;
  readonly depth: number;
  readonly ratio: number;
  readonly pixels: number;
  readonly parseMs: number;
}
/** Ceilings. A caller may lower one and can never raise one. */
export const QUARANTINE_LIMITS: QuarantineLimits = Object.freeze({
  fileBytes: 12 * 1024 ** 2, archiveEntries: 1_000, expandedBytes: 64 * 1024 ** 2, depth: 2, ratio: 100, pixels: 64_000_000, parseMs: 10_000,
});

/** All files that wait here together. */
export const STORE_LIMITS = Object.freeze({ files: 1_000, bytes: 256 * 1024 ** 2 });

export interface Verdict {
  /** `unavailable` means that nothing looked at the file. It is never a pass. */
  readonly outcome: 'clean' | 'refused' | 'unavailable';
  readonly code: string;
  readonly digest: string;
  readonly format: 'text' | 'json' | 'png' | 'zip' | 'gzip' | null;
  readonly entries: number;
  readonly expandedBytes: number;
  readonly depth: number;
}

const CHUNK = 1024 ** 2;
const WORKER = fileURLToPath(new URL('./inspect-worker.ts', import.meta.url));

/** Bytes that nothing has looked at yet, stored under a hash of project and content. Nothing here parses on the host. */
export class Quarantine {
  readonly #dir: string;
  readonly #engine: PolicyEngine;
  readonly #runner: StrictRunner;
  readonly #parser: string;
  readonly #limits: QuarantineLimits;
  readonly #items = new Map<string, { project: string; digest: string; extension: string; verdict: Verdict | null; size: number }>();
  #stored = 0;

  /** `dir` must not exist yet: the quarantine owns it. */
  constructor(options: { dir: string; engine: PolicyEngine; runner: StrictRunner; parser: string; limits?: Partial<QuarantineLimits> }) {
    const limits = { ...QUARANTINE_LIMITS, ...options.limits };
    for (const [k, v] of Object.entries(limits)) {
      const max = QUARANTINE_LIMITS[k as keyof QuarantineLimits] as number | undefined;
      if (max === undefined || !Number.isSafeInteger(v) || v < 1 || v > max) throw new PolicyError('invalid-limit');
    }
    this.#limits = Object.freeze(limits);
    mkdirSync(options.dir, { mode: 0o700 });
    this.#dir = options.dir;
    this.#engine = options.engine;
    this.#runner = options.runner;
    this.#parser = options.parser;
    options.engine.onInvalidate((event) => {
      if (event.kind === 'all' || !event.withdrawn) return;
      for (const [key, item] of this.#items) {
        if (item.project !== event.project || (event.kind === 'asset' && item.digest !== event.digest)) continue;
        rmSync(join(this.#dir, key), { force: true });
        this.#items.delete(key);
        this.#stored -= item.size;
      }
    });
  }

  static async open(options: { dir: string; engine: PolicyEngine; product: ProductModules; runner?: StrictRunner; limits?: Partial<QuarantineLimits> }): Promise<Quarantine> {
    const { product, runner, ...rest } = options;
    return new Quarantine({ ...rest, runner: runner ?? (await loadStrictRunner(product)), parser: product.file('scripts/intelligence/bounded-input.mjs') });
  }

  #key(project: string, digest: string): string {
    return sha256(`${project}\0${digest}`);
  }

  /** Stores bytes and returns their digest. The name is used for its extension and then forgotten. */
  put(project: string, name: string, bytes: Uint8Array): string {
    if (this.#engine.stopped()) throw new PolicyError('emergency-stop');
    if (bytes.length === 0) throw new PolicyError('empty');
    if (bytes.length > this.#limits.fileBytes) throw new PolicyError('too-large');
    // The last extension counts, and an executable one anywhere in the name refuses it.
    const parts = name.toLowerCase().split('.');
    if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069/\\]/.test(name) || parts.length < 2) throw new PolicyError('unsafe-name');
    if (parts.slice(1).some((p) => /^(?:exe|dll|so|dylib|com|bat|cmd|ps1|sh|js|mjs|cjs|vbs|jar|scr|msi|docm|xlsm|pptm)$/.test(p))) throw new PolicyError('executable');
    const digest = sha256(bytes);
    const key = this.#key(project, digest);
    const extension = parts.at(-1)!;
    const known = this.#items.get(key);
    if (known) {
      // The same bytes under another extension are another claim, and need another look.
      if (known.extension !== extension) {
        this.#items.set(key, { ...known, extension, verdict: null });
        this.#engine.distrust(project, digest);
      }
      return digest;
    }
    if (this.#items.size >= STORE_LIMITS.files || this.#stored + bytes.length > STORE_LIMITS.bytes) throw new PolicyError('quarantine-full');
    writeFileSync(join(this.#dir, key), bytes, { flag: 'wx', mode: 0o600 });
    chmodSync(join(this.#dir, key), 0o400);
    this.#items.set(key, { project, digest, extension, verdict: null, size: bytes.length });
    this.#stored += bytes.length;
    return digest;
  }

  #bytes(project: string, digest: string): Buffer {
    const fd = openSync(join(this.#dir, this.#key(project, digest)), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const s = fstatSync(fd);
      if (!s.isFile() || s.size > this.#limits.fileBytes) throw new PolicyError('digest-mismatch');
      const data = readFileSync(fd);
      if (sha256(data) !== digest) throw new PolicyError('digest-mismatch');
      return data;
    } finally {
      closeSync(fd);
    }
  }

  /** Parses one file inside the strict sandbox. Needs a live file-parse decision for the inspection purpose. */
  inspect(decision: PolicyDecision, digest: string): Verdict {
    const none = { digest, format: null, entries: 0, expandedBytes: 0, depth: 0 } as const;
    const live = this.#engine.recheck(decision);
    if (!live.ok) throw new PolicyError(live.reason);
    const { project, operation, purpose, assets } = live.decision;
    const item = this.#items.get(this.#key(project, digest));
    if (operation !== 'file-parse' || purpose !== 'inspection' || !assets.includes(digest) || !item) throw new PolicyError('not-visible');
    const unavailable = (code: string): Verdict => Object.freeze({ ...none, outcome: 'unavailable', code });
    if (!this.#runner.strictIsolationAvailable()) return unavailable('isolation-unavailable');

    const root = mkdtempSync(join(tmpdir(), 'sceno-inspect-'));
    let verdict: Verdict;
    try {
      const bytes = this.#bytes(project, digest);
      mkdirSync(join(root, 'input'));
      const files = ['bounded-input.mjs', 'inspect-worker.ts', 'job.json'];
      copyFileSync(this.#parser, join(root, files[0]!));
      copyFileSync(WORKER, join(root, files[1]!));
      writeFileSync(join(root, files[2]!), JSON.stringify({ extension: item.extension, sha256: digest, limits: this.#limits }));
      for (let i = 0; i * CHUNK < bytes.length; i++) {
        const name = `input/${String(i).padStart(5, '0')}`;
        writeFileSync(join(root, name), bytes.subarray(i * CHUNK, (i + 1) * CHUNK));
        files.push(name);
      }
      const argv = [process.execPath, '--permission', '--allow-fs-read=/project', '--max-old-space-size=256', '--disable-warning=ExperimentalWarning', '/project/inspect-worker.ts'];
      const result = this.#runner.runStrictCommand(argv, { root, files, timeoutMs: this.#limits.parseMs });
      if (result.refused !== undefined) {
        // The runner reports a timeout in the same way as a failed start. Neither is a pass.
        verdict = /timed out|output limits/.test(result.refused) ? Object.freeze({ ...none, outcome: 'refused', code: 'parser-limit' }) : unavailable('isolation-unavailable');
      } else verdict = parseVerdict(result.exitCode, result.stdout, digest);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    if (verdict.outcome !== 'unavailable') this.#items.set(this.#key(project, digest), { ...item, verdict });
    if (verdict.outcome === 'refused') this.#engine.distrust(project, digest);
    return verdict;
  }

  /** Records the asset with the inspection result this quarantine saw, whatever the caller believes. */
  register(operator: string, facts: Omit<AssetFacts, 'inspection'>): void {
    const verdict = this.#items.get(this.#key(facts.project, facts.digest))?.verdict;
    if (verdict?.outcome === 'refused') throw new PolicyError('refused-by-inspection');
    this.#engine.registerAsset(operator, { ...facts, inspection: verdict?.outcome === 'clean' ? 'clean' : 'not-inspected' });
  }

  /** Bytes of a clean file, for a live decision that names it. */
  read(decision: PolicyDecision, digest: string): Buffer {
    const live = this.#engine.recheck(decision);
    if (!live.ok) throw new PolicyError(live.reason);
    const item = this.#items.get(this.#key(live.decision.project, digest));
    if (!live.decision.assets.includes(digest) || !item) throw new PolicyError('not-visible');
    if (item.verdict?.outcome !== 'clean') throw new PolicyError('not-inspected');
    return this.#bytes(live.decision.project, digest);
  }

  has(project: string, digest: string): boolean {
    return lstatSync(join(this.#dir, this.#key(project, digest)), { throwIfNoEntry: false })?.isFile() ?? false;
  }
}

/** The worker handled hostile bytes, so its answer is checked like any other untrusted input. */
export function parseVerdict(exitCode: number, stdout: Buffer, digest: string): Verdict {
  const bad: Verdict = Object.freeze({ outcome: 'refused', code: 'parser-failed', digest, format: null, entries: 0, expandedBytes: 0, depth: 0 });
  if (exitCode !== 0 || stdout.length > 1024 || !HEX64.test(digest)) return bad;
  let v: unknown;
  try {
    v = JSON.parse(stdout.toString('utf8'));
  } catch {
    return bad;
  }
  if (!closed(v, ['outcome', 'code', 'format', 'entries', 'expandedBytes', 'depth'])) return bad;
  const counts = [v['entries'], v['expandedBytes'], v['depth']];
  if (!counts.every((n) => Number.isSafeInteger(n) && (n as number) >= 0)) return bad;
  const clean = v['outcome'] === 'clean' && v['code'] === 'ok' && ['text', 'json', 'png', 'zip', 'gzip'].includes(v['format'] as string);
  const refused = v['outcome'] === 'refused' && v['format'] === null && typeof v['code'] === 'string' && /^[a-z0-9-]{1,40}$/.test(v['code']) && v['code'] !== 'ok';
  return clean || refused ? Object.freeze({ ...(v as unknown as Omit<Verdict, 'digest'>), digest }) : bad;
}
