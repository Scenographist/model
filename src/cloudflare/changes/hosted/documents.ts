/**
 * What releases (#96) and recoveries (#99) remember. After a crash the ledger still knows
 * every write. Only these documents know which release or case a write belonged to, what
 * was approved and what comes next. One journal, in a file of its own.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject, type Schema, validate } from '../../../core/json-schema.ts';
import { DIGEST, list, object, oneOf, REF, REQUEST_ID, text, UTC } from '../../architecture/catalog/index.ts';
import type { Ledger } from '../../identity/audit/index.ts';
import { deepFreeze } from '../../identity/profile/index.ts';
import { RELEASE_RECEIPT_SCHEMA } from '../dev-release/contracts.ts';
import { PHASES, receiptProblems, type Release, RELEASE_SCHEMA, type ReleaseStore, type StepRecord } from '../dev-release/index.ts';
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
    docs.#journal = await DocumentJournal.open<Entry>(options, { name: 'releases', problem: (c, thinned) => docs.#problem(c, thinned), apply: (c) => docs.#apply(c) });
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
  readonly knownGood: KnownGoodStore = { get: async (ref) => this.#journal.read(this.#known.get(ref)), put: (doc) => this.#journal.put({ kind: 'known-good', doc }, () => (same(doc, this.#known.get(doc?.ref)) ? THERE : null)) };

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
   * expired, that a case here rests on or that is the newest of its service, and every case of an incident that a kept case belongs to.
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
      // During an incident the newest one of a service is a way back even after it has expired.
      const newest = new Map<string, KnownGood>(), service = (k: KnownGood): string => canonicalJson([k.workerTarget, k.webTarget]);
      for (const k of this.#known.values()) if (!(parseTime(newest.get(service(k))?.verifiedAt ?? '') > parseTime(k.verifiedAt))) newest.set(service(k), k);
      for (const k of this.#known.values()) if (!(parseTime(k.expiresAt) < before) || base.has(k.ref) || newest.get(service(k)) === k) kept.add(k.ref);
      return kept;
    }, (refs) => {
      for (const ref of refs) { this.#releases.delete(ref); this.#cases.delete(ref); this.#known.delete(ref); }
      for (const [planRef, ref] of this.#plans) if (refs.has(ref)) this.#plans.delete(planRef);
    });
  }

  // ---- Inside -------------------------------------------------------------

  #openCase(workerTarget: string): RecoveryCase | undefined { return [...this.#cases.values()].find((c) => c.status === 'open' && c.packet.workerTarget === workerTarget); }

  #problem(c: Entry, thinned: boolean): string | null {
    if (Object.keys(c).length !== 2 || !isPlainObject(c.doc)) return 'it has another form';
    if (c.kind === 'known-good') {
      if (!validate(KNOWN_GOOD_SCHEMA, c.doc).valid || !soundKnownGood(c.doc, c.doc.ref)) return 'it is no verified release';
      if (c.doc.environment !== this.#environment) return 'it is of another environment';
      // Only a case that watched the release and wrote its receipt makes it a known one. Later that case may be retired.
      const behind = this.#cases.get(c.doc.caseRef);
      return (behind === undefined && thinned) || same(c.doc, behind?.receipt?.knownGood) ? null : 'no verified case stands behind it';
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
    if (c.kind === 'release' && !goesOn(stored as Release | undefined, c.doc)) return 'it does not follow from what is recorded';
    if (c.kind === 'case' && stored && !advances(stored as RecoveryCase, c.doc)) return 'it does not follow from what is recorded';
    if (c.kind === 'case' && !witnessed(c.doc, stored as RecoveryCase | undefined)) return 'it has no receipt of what was seen';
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
const same = (a: unknown, b: unknown): boolean => b !== undefined && canonicalJson(a) === canonicalJson(b);
/** One step at a time, and a step that a tool sends leaves a try or an entry of the ledger. Neither ever goes. */
function advances(old: RecoveryCase, next: RecoveryCase): boolean {
  const grows = (a: readonly unknown[], b: readonly unknown[]): boolean => b.length >= a.length && same(b.slice(0, a.length), a), { tries, entries, done } = next;
  if (done < old.done || done > old.done + 1 || !grows(old.entries, entries) || tries.length < old.tries.length) return false;
  return done === old.done || old.packet.steps[old.done]?.by !== 'tool' || entries.length > old.entries.length || tries.some((t) => t.step === old.done);
}
/** Verified means that every step was seen before, and that there is a sealed receipt about this very packet and what it asked for. Nothing else has one. */
function witnessed(c: RecoveryCase, stored: RecoveryCase | undefined): boolean {
  const { status, receipt: r, packet: p } = c;
  if (r === null) return status !== 'verified';
  const { digest, ...body } = r, k = r.knownGood;
  return status === 'verified' && stored?.status === 'open' && stored.done === p.steps.length && c.done === p.steps.length && digestJson(body) === digest && r.caseRef === c.ref && r.packetDigest === c.packetDigest
    && r.purpose === p.purpose && r.scope === p.scope && r.environment === p.environment && same(r.identity, p.identities) && same(r.rollback, p.rollback) && same(r.entries, c.entries) && r.recovery?.startedAt === p.incident?.startedAt
    && soundKnownGood(k, k.ref) && k.caseRef === c.ref && k.environment === p.environment && k.workerTarget === p.workerTarget && k.webTarget === p.webTarget && k.versionRef === p.versionRef && same(k.commits, p.to) && k.healthDigest === r.health.digest && k.verifiedAt === r.verifiedAt;
}
const WORD = text('^[A-Z][A-Z0-9_]{0,63}$', 64), STATUS = oneOf('ready', 'waiting', 'held', 'failed', 'done');
const nullable = (s: Schema): Schema => ({ anyOf: [s, { type: 'null' }] });
/** `fields` are names of fields and never their values, but some of the names are the provider's. The packet is checked by its digest, and the receipt by itself. */
const RELEASE_FORM: Schema = object({
  schema: { const: RELEASE_SCHEMA }, ref: REF, revision: { type: 'integer', minimum: 1, maximum: 1e9 }, packetDigest: DIGEST, phase: oneOf(...PHASES), status: STATUS, code: WORD, fields: list(text('^[^\\p{C}]+$', 300), 200), since: UTC, versionRef: nullable(REF),
  steps: list(object({ step: oneOf('build', 'upload', 'traffic'), planRef: REF, grantRef: REF, requestId: REQUEST_ID, projectRef: REF, actorRef: REF, openedAt: UTC, entryRef: nullable(REF), outcome: oneOf('open', 'succeeded', 'failed'), code: WORD }), 200),
  history: list(object({ phase: oneOf(...PHASES), status: STATUS, code: WORD, at: UTC }), 100, { minItems: 1 }),
});
/** A release that found every step done already has no entry of its own. */
const RELEASE_RECEIPT = { ...RELEASE_RECEIPT_SCHEMA, properties: { ...(RELEASE_RECEIPT_SCHEMA['properties'] as Record<string, Schema>), entries: list(REF, 3) } } as Schema;
function releaseForm(r: Release): boolean {
  const { packet: p, receipt: q, ...rest } = r;
  if (!isPlainObject(p) || q === undefined || !validate(RELEASE_FORM, rest).valid) return false;
  const last = r.history.at(-1)!;
  if (last.phase !== r.phase || last.status !== r.status || last.code !== r.code || r.steps.filter((s) => s.outcome === 'open').length > 1 || r.steps.some((s) => s.outcome === 'succeeded' && s.entryRef === null)) return false;
  if ((r.status === 'done') !== (q !== null) || (r.status === 'done') !== (r.phase === 'healthy')) return false;
  return q === null || (validate(RELEASE_RECEIPT, q).valid && !receiptProblems(q).length && q.releaseRef === r.ref && q.packetDigest === r.packetDigest && q.versionRef === r.versionRef && q.recipe === p.recipe && q.worker === p.worker
    && q.identityDigest === p.identity.digest && same(q.entries, r.steps.flatMap((s) => (s.entryRef && s.outcome === 'succeeded' ? [s.entryRef] : []))));
}
/** A release begins at its first phase and ends as `done` only after its deployment was observed. What was recorded about a step stays. One that was refused before anything was reserved can open again, because its write may have started elsewhere. */
function goesOn(old: Release | undefined, next: Release): boolean {
  if (!old) return next.phase === 'prepared' && next.status === 'ready' && !next.steps.length;
  if (next.status === 'done' && (old.phase !== 'deployment-observed' || !same(old.steps, next.steps))) return false;
  const about = ({ outcome: _o, code: _c, entryRef: _e, ...rest }: StepRecord): object => rest;
  return PHASES.indexOf(next.phase) >= PHASES.indexOf(old.phase) && next.steps.length >= old.steps.length && old.steps.every((s, i) => { const n = next.steps[i]!; return same(s, n) || (s.entryRef === null && s.outcome !== 'succeeded' && same(about(s), about(n))); });
}
