// Which package and configuration one project runs, and how it changes. A step
// that is refused changes nothing. Two projects have two installations.
import { type Clock, isoTime } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type AdapterManifest, checkCompatible } from '../boundary/versions.ts';
import { int, object, oneOf, text } from '../catalog/primitives.ts';
import { CredentialLimits } from '../transport/ports.ts';
import { isVerified, type VerifiedRelease } from './release.ts';

export interface Configuration {
  readonly project: string;
  readonly environment: 'development' | 'preview' | 'production';
  /** Goes up with every change. */
  readonly revision: number;
  readonly profileSchema: number;
  readonly needsContract: string;
  /** How long an ordinary read may be answered from memory. 0 turns that off. */
  readonly cacheMs: number;
  readonly concurrency: number;
}
const CONFIGURATION: Schema = object({ project: text('^[a-z][a-z0-9-]*$', 40), environment: oneOf('development', 'preview', 'production'), revision: int(1, 1_000_000), profileSchema: int(1, 1000), needsContract: text('^[0-9]{1,4}\\.[0-9]{1,4}$', 9), cacheMs: int(0, 300_000), concurrency: int(1, 4) });

export interface Active { readonly release: VerifiedRelease; readonly configuration: Configuration; /** Changes with every step. What was opened under another one stops working. */ readonly epoch: number }
/** What the operator believes is running. */
export interface Running { readonly releaseDigest: string; readonly configurationDigest: string }
export interface Receipt { readonly action: 'install' | 'upgrade' | 'rollback'; readonly at: string; readonly project: string; readonly from: string | null; readonly to: string; readonly version: string; readonly configurationRevision: number; readonly epoch: number }

const compare = (a: string, b: string): number => { const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]]; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return 0; };

export class Installation {
  readonly project: string;
  readonly #clock: Clock;
  readonly #adapter: AdapterManifest;
  readonly #openWrites: () => number;
  #active: Active | null = null;
  #previous: Omit<Active, 'epoch'> | null = null;
  #receipts: readonly Receipt[] = [];
  /** Never used twice, also when a step fails. */
  #epoch = 0;
  /** Writes of this process that have not ended, and records of those whose outcome is unknown. */
  #writing = 0;
  #writes = 0;
  readonly #unresolved = new Set<string>();
  /** What the provider wants of a credential does not end with a package. */
  readonly limits = new CredentialLimits();
  /** Every version of the stored records that some package here has written. They may all still be there. */
  readonly #stored = new Set<number>();
  /** A revision stands for one configuration for good, also after a rollback. */
  readonly #revisions = new Map<number, string>();

  /** `openWrites` counts jobs that were sent or whose outcome is unknown. */
  constructor(project: string, clock: Clock, adapter: AdapterManifest, openWrites: () => number) { this.project = project; this.#clock = clock; this.#adapter = structuredClone(adapter); this.#openWrites = openWrites; }

  get active(): Active | null { return this.#active; }
  get receipts(): readonly Receipt[] { return this.#receipts; }
  get running(): Running | null { const a = this.#active; return a && { releaseDigest: a.release.digest, configurationDigest: digestJson(a.configuration) }; }
  /** Holds every step back until the returned function is called. With an audit id it goes on until `reconciled`. */
  startWrite(): (unknown: string | null) => void { this.#writing++; this.#writes++; let open = true; return (unknown) => { if (!open) return; open = false; this.#writing--; this.#writes++; if (unknown !== null) this.#unresolved.add(unknown); }; }
  /** Audit ids of writes that may or may not have happened, or may still happen. */
  get unresolved(): readonly string[] { return [...this.#unresolved]; }
  /** Changes with every write. Null while one may still change something, so that nothing read then is kept. */
  get quietSince(): number | null { return this.#writing || this.#unresolved.size ? null : this.#writes; }
  /** The host has read back what became of a write (#84). */
  reconciled(auditId: string): void { if (!this.#unresolved.delete(auditId)) throw new Refusal('NOT_FOUND', 'no write with this record is unresolved'); this.#writes++; }
  isCurrent(epoch: number): boolean { return this.#active?.epoch === epoch; }

  install(release: VerifiedRelease, configuration: Configuration): Receipt {
    if (this.#active) throw new Refusal('ALREADY_INSTALLED', 'use upgrade');
    return this.#set('install', this.#fits(release, configuration), null);
  }

  upgrade(release: VerifiedRelease, configuration: Configuration, expected: Running): Receipt {
    const now = this.#expect(expected), next = this.#fits(release, configuration);
    if (compare(release.manifest.version, now.release.manifest.version) <= 0 && release.digest !== now.release.digest) throw new Refusal('NOT_AN_UPGRADE', 'the version must go up');
    if (configuration.environment !== now.configuration.environment) throw new Refusal('NOT_AN_UPGRADE', 'another environment needs its own installation');
    const digest = digestJson(configuration), changed = digest !== digestJson(now.configuration);
    if (changed && configuration.revision <= Math.max(...this.#revisions.keys())) throw new Refusal('NOT_AN_UPGRADE', 'a changed configuration needs a revision that was never used');
    if (release.digest === now.release.digest && !changed) throw new Refusal('NOT_AN_UPGRADE', 'nothing would change');
    this.#readsState(release);
    return this.#set('upgrade', next, { release: now.release, configuration: now.configuration });
  }

  /** Back to the package and the configuration that ran together before. Never to only one of them. */
  rollback(expected: Running): Receipt {
    this.#expect(expected);
    const back = this.#previous;
    if (!back) throw new Refusal('NO_ROLLBACK', 'there is no earlier package');
    this.#fits(back.release, back.configuration);
    this.#readsState(back.release);
    return this.#set('rollback', back, null);
  }

  #expect(expected: Running): Active {
    if (!this.#active) throw new Refusal('NOT_INSTALLED', 'nothing is installed');
    if (digestJson(this.running) !== digestJson(expected)) throw new Refusal('STALE', 'another package or configuration is running than expected');
    if (this.#writing !== 0 || this.#unresolved.size !== 0 || this.#openWrites() !== 0) throw new Refusal('OPEN_WRITES', 'a write is under way or its outcome is unknown. Reconcile it first');
    return this.#active;
  }
  #readsState(next: VerifiedRelease): void {
    if (![...this.#stored].every((v) => next.manifest.state.reads.includes(v))) throw new Refusal('STATE_VERSION', 'the package cannot read all records that were written here');
  }
  #fits(release: VerifiedRelease, given: Configuration): Omit<Active, 'epoch'> {
    if (!isVerified(release)) throw new Refusal('NO_INTEGRITY_PROOF', 'the package was not checked against its published digest');
    const { errors } = validate(CONFIGURATION, given);
    if (errors.length) throw new Refusal('INVALID_CONFIGURATION', errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.keyword}`));
    const configuration = Object.freeze(structuredClone(given)), m = release.manifest;
    if (configuration.project !== this.project) throw new Refusal('INVALID_CONFIGURATION', 'the configuration is for another project');
    checkCompatible({ kind: 'core', contract: m.contract, profileSchemas: m.profileSchemas, host: m.host }, this.#adapter, { kind: 'profile', project: configuration.project, schema: configuration.profileSchema, needsContract: configuration.needsContract });
    return { release, configuration };
  }
  #set(action: Receipt['action'], next: Omit<Active, 'epoch'>, previous: Omit<Active, 'epoch'> | null): Receipt {
    // Everything that can fail comes first, so that a step happens as a whole or not at all.
    const from = this.#active?.release.digest ?? null, epoch = ++this.#epoch, revision = digestJson(next.configuration);
    const receipt = Object.freeze({ action, at: isoTime(this.#clock), project: this.project, from, to: next.release.digest, version: next.release.manifest.version, configurationRevision: next.configuration.revision, epoch });
    this.#active = Object.freeze({ ...next, epoch });
    this.#previous = previous;
    this.#stored.add(next.release.manifest.state.writes);
    this.#revisions.set(next.configuration.revision, revision);
    this.#receipts = Object.freeze([...this.#receipts, receipt]);
    return receipt;
  }
}
