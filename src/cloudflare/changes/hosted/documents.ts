/**
 * What releases (#96) and recoveries (#99) remember, on the append-only store of #84.
 * After a crash the ledger still knows every write. Only these documents know which
 * release or case a write belonged to, what was approved and what comes next.
 *
 * One journal for one project in one environment, in a file of its own. Each line holds a
 * whole document and names the line before it by digest. What was saved is durable, and
 * after a failed write nothing is read or saved until the journal was opened again.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { firstLink, JOURNAL_SCHEMA, type JournalHeader, type JournalStore, type Ledger, MIN_RETENTION_MS } from '../../identity/audit/index.ts';
import { deepFreeze } from '../../identity/profile/index.ts';
import { type Release, RELEASE_SCHEMA, type ReleaseStore } from '../dev-release/index.ts';
import { parseTime, refFor } from '../planner/index.ts';
import { CASE_SCHEMA, KNOWN_GOOD_SCHEMA } from '../recovery/contracts.ts';
import { type CaseStore, type KnownGood, type KnownGoodStore, type RecoveryCase, soundKnownGood } from '../recovery/index.ts';

type Entry = { readonly kind: 'release'; readonly doc: Release } | { readonly kind: 'case'; readonly doc: RecoveryCase } | { readonly kind: 'known-good'; readonly doc: KnownGood };
type Change = Entry | { readonly kind: 'retired'; readonly front: string };
export interface DocumentsOptions { readonly store: JournalStore; readonly project: string; readonly environment: string; /** A head known from elsewhere. Without one, a cut-off end cannot be seen. */ readonly expect?: { readonly seq: number; readonly digest: string } }
/** `heldBy` is the document that keeps everything after it. */
export interface RetiredDocuments { readonly dropped: number; readonly heldBy: string | null }

const damaged = (): Refusal => new Refusal('JOURNAL_DAMAGED', 'the journal of the releases does not verify');
const stopped = (): Refusal => new Refusal('JOURNAL_UNAVAILABLE', 'the journal of the releases cannot be read or written now');
const frontOf = ({ start, retired }: JournalHeader): string => digestJson({ start, retired });
const atOf = (x: { readonly at: string } | undefined): number => (x ? parseTime(x.at) : NaN);

export class ReleaseDocuments {
  readonly #store: JournalStore;
  readonly #environment: string;
  readonly #releases = new Map<string, Release>();
  readonly #cases = new Map<string, RecoveryCase>();
  readonly #known = new Map<string, KnownGood>();
  /** The case that ran each plan, also after it went on to another one. */
  readonly #plans = new Map<string, string>();
  #lines: { readonly text: string; readonly ref: string | null }[] = [];
  #header: JournalHeader;
  #last: string;
  #halted = false;
  #queue: Promise<unknown> = Promise.resolve();
  private constructor(store: JournalStore, header: JournalHeader) { this.#store = store; this.#header = header; this.#environment = header.environment; this.#last = header.start.previous; }
  get #seq(): number { return this.#header.start.seq + this.#lines.length; }

  /** Reads and verifies everything. The journal of another project or environment is refused. */
  static async open({ store, project, environment, expect }: DocumentsOptions): Promise<ReleaseDocuments> {
    const first = firstLink(project, environment), found = await store.load();
    const header: JournalHeader = found?.header ?? { schema: JOURNAL_SCHEMA, project, environment, start: { seq: 0, previous: first }, retired: 0 };
    if (!found) await store.create(header);
    else if (found.header.project !== project || found.header.environment !== environment) throw new Refusal('JOURNAL_FOREIGN', 'the journal belongs to another project or environment');
    else if (header.retired !== header.start.seq || (header.start.seq === 0 && header.start.previous !== first)) throw damaged();
    const docs = new ReleaseDocuments(store, header);
    let seen = !expect || (expect.seq === header.start.seq - 1 && expect.digest === header.start.previous), vouched: string | null = null;
    for (const text of found?.lines ?? []) {
      let line: unknown;
      try { line = JSON.parse(text); } catch { throw damaged(); }
      if (!isPlainObject(line) || canonicalJson(line) !== text) throw damaged();
      const { digest, ...body } = line, { seq, previous, ...change } = body;
      if (seq !== docs.#seq || previous !== docs.#last || digestJson(body) !== digest || docs.#problem(change as unknown as Change) !== null) throw damaged();
      if (change['kind'] === 'retired') vouched = change['front'] as string;
      docs.#apply(change as unknown as Change, digest as string, text);
      if (expect?.seq === seq && expect?.digest === digest) seen = true;
    }
    // The front can be missing only where the journal itself has said so.
    if (header.start.seq > 0 && vouched !== frontOf(header)) throw damaged();
    if (!seen) throw new Refusal('JOURNAL_TRUNCATED', 'the journal of the releases misses a line that is known from elsewhere');
    return docs;
  }

  /** For `ReleasePorts.releases`. */
  readonly releases: ReleaseStore = { get: async (ref) => this.#read(this.#releases.get(ref)), save: (doc) => this.#put({ kind: 'release', doc }) };
  /** For `RecoveryPorts.cases`. */
  readonly cases: CaseStore = {
    get: async (ref) => this.#read(this.#cases.get(ref)),
    save: (doc) => this.#put({ kind: 'case', doc }),
    open: async (workerTarget) => this.#read(this.#openCase(workerTarget)),
    incidentStart: async (workerTarget, ref) => this.#read([...this.#cases.values()].flatMap(({ packet: p }) => (p.workerTarget === workerTarget && p.incident?.ref === ref ? [p.incident.startedAt] : [])).sort((a, b) => parseTime(a) - parseTime(b))[0]),
    byPlan: async (workerTarget, planRef) => { const c = this.#cases.get(this.#plans.get(planRef) ?? ''); return this.#read(c?.packet.workerTarget === workerTarget ? c : undefined); },
  };
  /** For `RecoveryPorts.knownGood`, and through `releaseEvidence` for the planner. */
  readonly knownGood: KnownGoodStore = { get: async (ref) => this.#read(this.#known.get(ref)), put: (doc) => this.#put({ kind: 'known-good', doc }) };

  get durable(): boolean { return this.#store.durable === true; }
  /** The last line. Keep it elsewhere and pass it as `expect`. */
  get head(): { readonly seq: number; readonly digest: string } { return { seq: this.#seq - 1, digest: this.#last }; }
  /** What is not at its end, for whoever looks after a restart or before a shutdown. */
  unfinished(): readonly { readonly kind: 'release' | 'case'; readonly ref: string; readonly status: string; readonly code: string }[] {
    if (this.#halted) throw stopped();
    const of = (kind: 'release' | 'case') => ({ ref, status, code }: Release | RecoveryCase) => ({ kind, ref, status, code });
    return [...[...this.#releases.values()].filter((r) => !ended(r)).map(of('release')), ...[...this.#cases.values()].filter((c) => !ended(c)).map(of('case'))];
  }

  /**
   * Drops the oldest documents that ended before `before`, and stops at the first line of one that has to stay:
   * one that is open or younger, one with a change that is unknown in the ledger, a known release that has not
   * expired or that a case here rests on, and every case of an incident that a kept case belongs to.
   */
  retire(before: number, { clock, ledger }: { readonly clock: Clock; readonly ledger: Ledger }): Promise<RetiredDocuments> {
    return this.#one(async () => {
      if (!(before <= clock.now() - MIN_RETENTION_MS)) throw new Refusal('RETENTION', 'releases of this age must be kept');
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

      const last = new Map(this.#lines.map((l, i) => [l.ref, i]));
      let cut = 0, reach = -1, heldBy: string | null = null;
      for (const [i, { ref }] of this.#lines.entries()) {
        if (ref !== null && kept.has(ref)) { heldBy = ref; break; }
        reach = Math.max(reach, ref === null ? i : last.get(ref)!);
        // Never a part of a document.
        if (reach === i) cut = i + 1;
      }
      const dropped = new Set(this.#lines.slice(0, cut).flatMap((l) => l.ref ?? []));
      if (dropped.size === 0) return { dropped: 0, heldBy };
      const rest = this.#lines.slice(cut), { digest } = JSON.parse(this.#lines[cut - 1]!.text) as { digest: string }, { start, retired } = this.#header;
      const header: JournalHeader = { ...this.#header, start: { seq: start.seq + cut, previous: digest }, retired: retired + cut }, change: Change = { kind: 'retired', front: frontOf(header) }, made = this.#line(change);
      // In the same swap, so that the header and the line that vouches for it cannot part.
      try { await this.#store.replace(header, [...rest.map((l) => l.text), made.text], this.#last); } catch { this.#halted = true; throw stopped(); }
      this.#header = header; this.#lines = rest;
      for (const ref of dropped) { this.#releases.delete(ref); this.#cases.delete(ref); this.#known.delete(ref); }
      for (const [planRef, ref] of this.#plans) if (dropped.has(ref)) this.#plans.delete(planRef);
      this.#apply(change, made.digest, made.text);
      return { dropped: dropped.size, heldBy };
    });
  }

  // ---- Inside -------------------------------------------------------------

  #read<T>(found: T | undefined): T | null { if (this.#halted) throw stopped(); return found === undefined ? null : structuredClone(found); }
  #openCase(workerTarget: string): RecoveryCase | undefined { return [...this.#cases.values()].find((c) => c.status === 'open' && c.packet.workerTarget === workerTarget); }

  /** Why this line cannot come next, or null. The same rules hold when it is written and when it is read back. */
  #problem(c: Change): string | null {
    if (!isPlainObject(c)) return 'it is not data';
    if (c.kind === 'retired') return Object.keys(c).length === 2 && typeof c.front === 'string' ? null : 'it has another form';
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
  #put(change: Entry): Promise<void> {
    return this.#one(async () => {
      let c: Entry;
      try { c = structuredClone(change); } catch { throw new Refusal('DOCUMENT_REFUSED', 'it is not data'); }
      const same = (d: unknown): boolean => canonicalJson(d) === canonicalJson(c.doc);
      if (c.kind === 'known-good' && this.#known.has(c.doc?.ref) && same(this.#known.get(c.doc.ref))) return;
      // Only a case that watched the release and wrote its receipt makes it a known one. Later that case may be retired.
      const problem = this.#problem(c) ?? (c.kind === 'known-good' && !same(this.#cases.get(c.doc.caseRef)?.receipt?.knownGood ?? null) ? 'no verified case stands behind it' : null);
      if (problem !== null) throw new Refusal('DOCUMENT_REFUSED', problem);
      const { text, digest } = this.#line(c);
      // The line may be there after a failure. Nobody may go on from either state until the journal was read again.
      try { await this.#store.append(text, this.#last); } catch { this.#halted = true; throw stopped(); }
      this.#apply(c, digest, text);
    });
  }
  #line(change: Change): { readonly text: string; readonly digest: string } { const body = { seq: this.#seq, previous: this.#last, ...change }, digest = digestJson(body); return { digest, text: canonicalJson({ ...body, digest }) }; }
  #apply(c: Change, digest: string, text: string): void {
    if (c.kind === 'release') this.#releases.set(c.doc.ref, deepFreeze(c.doc));
    else if (c.kind === 'known-good') this.#known.set(c.doc.ref, deepFreeze(c.doc));
    else if (c.kind === 'case') { this.#cases.set(c.doc.ref, deepFreeze(c.doc)); if (c.doc.running !== null) this.#plans.set(c.doc.running, c.doc.ref); }
    this.#lines.push({ text, ref: c.kind === 'retired' ? null : c.doc.ref });
    this.#last = digest;
  }
  #one<T>(work: () => Promise<T>): Promise<T> { const next = this.#queue.then(() => { if (this.#halted) throw stopped(); return work(); }); this.#queue = next.catch(() => {}); return next; }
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
