/**
 * What releases (#96) and recoveries (#99) remember. After a crash the ledger still knows
 * every write. Only these documents know which release or case a write belonged to, what
 * was approved and what comes next. One journal, in a file of its own.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject, validate } from '../../../core/json-schema.ts';
import type { Ledger } from '../../identity/audit/index.ts';
import { deepFreeze } from '../../identity/profile/index.ts';
import { type Release, RELEASE_SCHEMA, type ReleaseStore } from '../dev-release/index.ts';
import { parseTime, refFor } from '../planner/index.ts';
import { CASE_SCHEMA, KNOWN_GOOD_SCHEMA } from '../recovery/contracts.ts';
import { type CaseStore, type KnownGood, type KnownGoodStore, type RecoveryCase, soundKnownGood } from '../recovery/index.ts';
import { DocumentJournal, type DocumentsOptions, type RetiredDocuments, THERE } from './document-journal.ts';

type Entry = { readonly kind: 'release'; readonly doc: Release } | { readonly kind: 'case'; readonly doc: RecoveryCase } | { readonly kind: 'known-good'; readonly doc: KnownGood };
const atOf = (x: { readonly at: string } | undefined): number => (x ? parseTime(x.at) : NaN);

export class ReleaseDocuments {
  readonly #releases = new Map<string, Release>();
  readonly #cases = new Map<string, RecoveryCase>();
  readonly #known = new Map<string, KnownGood>();
  /** The case that ran each plan, also after it went on to another one. */
  readonly #plans = new Map<string, string>();
  readonly #environment: string;
  #journal!: DocumentJournal<Entry>;
  private constructor(environment: string) { this.#environment = environment; }

  static async open(options: DocumentsOptions): Promise<ReleaseDocuments> {
    const docs = new ReleaseDocuments(options.environment);
    docs.#journal = await DocumentJournal.open<Entry>(options, { name: 'releases', problem: (c) => docs.#problem(c), apply: (c) => docs.#apply(c) });
    return docs;
  }

  /** For `ReleasePorts.releases`. */
  readonly releases: ReleaseStore = { get: async (ref) => this.#journal.read(this.#releases.get(ref)), save: (doc) => this.#journal.put({ kind: 'release', doc }) };
  /** For `RecoveryPorts.cases`. */
  readonly cases: CaseStore = {
    get: async (ref) => this.#journal.read(this.#cases.get(ref)),
    save: (doc) => this.#journal.put({ kind: 'case', doc }),
    open: async (workerTarget) => this.#journal.read(this.#openCase(workerTarget)),
    incidentStart: async (workerTarget, ref) => this.#journal.read([...this.#cases.values()].flatMap(({ packet: p }) => (p.workerTarget === workerTarget && p.incident?.ref === ref ? [p.incident.startedAt] : [])).sort((a, b) => parseTime(a) - parseTime(b))[0]),
    byPlan: async (workerTarget, planRef) => { const c = this.#cases.get(this.#plans.get(planRef) ?? ''); return this.#journal.read(c?.packet.workerTarget === workerTarget ? c : undefined); },
  };
  /** For `RecoveryPorts.knownGood`, and through `releaseEvidence` for the planner. */
  readonly knownGood: KnownGoodStore = { get: async (ref) => this.#journal.read(this.#known.get(ref)), put: (doc) => this.#journal.put({ kind: 'known-good', doc }, () => {
    const same = (d: unknown): boolean => d !== undefined && canonicalJson(d) === canonicalJson(doc);
    if (same(this.#known.get(doc.ref))) return THERE;
    // Only a case that watched the release and wrote its receipt makes it a known one. Later that case may be retired.
    return same(this.#cases.get(doc.caseRef)?.receipt?.knownGood) ? null : 'no verified case stands behind it';
  }) };

  /** For `EnginePolicy.knows`: a release, or a known release, that this project has. Any other handle looks like one that does not exist. */
  readonly knows = ({ project, environment }: { readonly project: string; readonly environment: string }, ref: string): boolean =>
    !this.#journal.halted && project === this.#journal.project && environment === this.#environment && (this.#releases.has(ref) || this.#known.has(ref));
  get durable(): boolean { return this.#journal.durable; }
  /** The last line. Keep it elsewhere and pass it as `expect`. */
  get head(): { readonly seq: number; readonly digest: string } { return this.#journal.head; }
  /** What is not at its end, for whoever looks after a restart or before a shutdown. */
  unfinished(): readonly { readonly kind: 'release' | 'case'; readonly ref: string; readonly status: string; readonly code: string }[] {
    this.#journal.read(null);
    const of = (kind: 'release' | 'case') => ({ ref, status, code }: Release | RecoveryCase) => ({ kind, ref, status, code });
    return [...[...this.#releases.values()].filter((r) => !ended(r)).map(of('release')), ...[...this.#cases.values()].filter((c) => !ended(c)).map(of('case'))];
  }

  /**
   * Drops the oldest documents that ended before `before`, and stops at the first line of one that has to stay:
   * one that is open or younger, one with a change that is unknown in the ledger, a known release that has not
   * expired or that a case here rests on, and every case of an incident that a kept case belongs to.
   */
  retire(before: number, { clock, ledger }: { readonly clock: Clock; readonly ledger: Ledger }): Promise<RetiredDocuments> {
    return this.#journal.retire(before, clock, () => {
      const unknown = new Set(ledger.unresolved().map((e) => e.facts.planRefDigest)), waits = (planRef: string): boolean => unknown.has(digestJson(planRef)), kept = new Set<string>();
      const old = (d: Release | RecoveryCase): boolean => ended(d) && atOf(d.history.at(-1)) < before;
      for (const r of this.#releases.values()) if (!old(r) || r.steps.some((s) => waits(s.planRef))) kept.add(r.ref);
      for (const c of this.#cases.values()) if (!old(c)) kept.add(c.ref);
      for (const [planRef, ref] of this.#plans) if (waits(planRef)) kept.add(ref);
      // The first start of an incident may stand only in its oldest case.
      const incident = ({ packet: p }: RecoveryCase): string | null => p.incident && canonicalJson([p.workerTarget, p.incident.ref]), open = new Set([...this.#cases.values()].filter((c) => kept.has(c.ref)).map(incident));
      for (const c of this.#cases.values()) if (incident(c) !== null && open.has(incident(c))) kept.add(c.ref);
      const base = new Set([...this.#cases.values()].filter((c) => kept.has(c.ref)).map((c) => c.packet.knownGoodRef));
      for (const k of this.#known.values()) if (!(parseTime(k.expiresAt) < before) || base.has(k.ref)) kept.add(k.ref);
      return kept;
    }, (refs) => {
      for (const ref of refs) { this.#releases.delete(ref); this.#cases.delete(ref); this.#known.delete(ref); }
      for (const [planRef, ref] of this.#plans) if (refs.has(ref)) this.#plans.delete(planRef);
    });
  }

  // ---- Inside -------------------------------------------------------------

  #openCase(workerTarget: string): RecoveryCase | undefined { return [...this.#cases.values()].find((c) => c.status === 'open' && c.packet.workerTarget === workerTarget); }

  #problem(c: Entry): string | null {
    if (Object.keys(c).length !== 2 || !isPlainObject(c.doc)) return 'it has another form';
    if (c.kind === 'known-good') {
      if (!validate(KNOWN_GOOD_SCHEMA, c.doc).valid || !soundKnownGood(c.doc, c.doc.ref)) return 'it is no verified release';
      return c.doc.environment === this.#environment ? null : 'it is of another environment';
    }
    if (c.kind !== 'release' && c.kind !== 'case') return 'nobody knows this kind';
    const { doc } = c, stored = c.kind === 'release' ? this.#releases.get(doc.ref) : this.#cases.get(doc.ref);
    if (c.kind === 'case' ? !validate(CASE_SCHEMA, doc).valid : !releaseForm(c.doc)) return 'it has another form';
    if (doc.packet.environment !== this.#environment) return 'it is of another environment';
    const [first] = doc.history;
    // What was approved never changes, and the name says so.
    if (digestJson(doc.packet) !== doc.packetDigest || (stored ? stored.packetDigest !== doc.packetDigest : doc.ref !== refFor(c.kind, { packetDigest: doc.packetDigest, at: first?.at }))) return 'it does not fit what it is about';
    if (doc.revision !== (stored?.revision ?? 0) + 1) return 'somebody else saved first';
    if (stored && ended(stored)) return 'it has ended';
    if (c.kind === 'case' && !witnessed(c.doc)) return 'it has no receipt of what was seen';
    if (c.kind === 'case' && c.doc.status === 'open' && (this.#openCase(c.doc.packet.workerTarget)?.ref ?? doc.ref) !== doc.ref) return 'another case is open';
    return null;
  }
  #apply({ kind, doc }: Entry): string {
    if (kind === 'release') this.#releases.set(doc.ref, deepFreeze(doc));
    else if (kind === 'known-good') this.#known.set(doc.ref, deepFreeze(doc));
    else { this.#cases.set(doc.ref, deepFreeze(doc)); if (doc.running !== null) this.#plans.set(doc.running, doc.ref); }
    return doc.ref;
  }
}

/** A held release waits for a person and can still go on. */
const ended = (d: Release | RecoveryCase): boolean => (d.schema === RELEASE_SCHEMA ? d.status === 'done' || d.status === 'failed' : d.status !== 'open');
/** Verified means that there is a sealed receipt about this very packet, and nothing else has one. */
function witnessed({ status, receipt, ref, packetDigest }: RecoveryCase): boolean {
  if (receipt === null) return status !== 'verified';
  const { digest, ...body } = receipt;
  return status === 'verified' && receipt.caseRef === ref && receipt.packetDigest === packetDigest && digestJson(body) === digest;
}
const RELEASE_KEYS = ['code', 'fields', 'history', 'packet', 'packetDigest', 'phase', 'receipt', 'ref', 'revision', 'schema', 'since', 'status', 'steps', 'versionRef'];
function releaseForm(r: Release): boolean {
  return r.schema === RELEASE_SCHEMA && canonicalJson(Object.keys(r).sort()) === canonicalJson(RELEASE_KEYS) && Number.isSafeInteger(r.revision) && isPlainObject(r.packet) && Array.isArray(r.steps) && r.steps.every((s) => isPlainObject(s) && typeof s.planRef === 'string') && Array.isArray(r.history) && r.history.length > 0;
}
