/**
 * Incidents, their repairs and what was sent to GitHub, on the append-only store of #84.
 * Nothing here is an authority: who approved is checked by the policy engine, and whether
 * a change ran is asked of the ledger, whatever these documents say.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject } from '../../../core/json-schema.ts';
import { DocumentJournal, type DocumentsOptions, type RetiredDocuments, THERE } from '../../changes/hosted/index.ts';
import type { Ledger } from '../../identity/audit/index.ts';
import { deepFreeze } from '../../identity/profile/index.ts';
import { type DeskMemory, incidentId, type Packet, type Plan, type Published, type SavedIncident, type Sent, STEPS } from '../response/index.ts';
import type { SavedRepair } from './repair.ts';

interface Shown { readonly ref: string; readonly digest: string; readonly marker: string; readonly published: Published | null }
type SentDoc = Sent & { readonly ref: string };
/** One line for both, so that a crash cannot leave an incident without its repair. */
interface Kept { readonly ref: string; readonly incident: SavedIncident; readonly repair: SavedRepair | null }
type Entry = { readonly kind: 'incident'; readonly doc: Kept } | { readonly kind: 'sent'; readonly doc: SentDoc } | { readonly kind: 'shown'; readonly doc: Shown };
const KEYS: Readonly<Record<Entry['kind'], readonly string[]>> = {
  incident: ['incident', 'ref', 'repair'], sent: ['key', 'number', 'ref', 'state'], shown: ['digest', 'marker', 'published', 'ref'],
};
const INCIDENT = ['closedAt', 'evidence', 'incident', 'log', 'packet', 'plan', 'receipts', 'ref', 'watched'], REPAIR = ['approvers', 'asked', 'changes', 'incidentId', 'issue', 'packet', 'plan', 'repairedAt'];
const same = (a: unknown, b: unknown): boolean => b !== undefined && canonicalJson(a) === canonicalJson(b);
const sound = (p: Packet): boolean => { const { digest, ...rest } = p; return digestJson(rest) === digest; };
/** The proposal is the one that its ref names, and the packet is about it. */
const fits = (plan: Plan, packet: Packet, id: string): boolean => { const { ref, ...body } = plan; return ref === `plan-${digestJson(body).slice(0, 16)}` && plan.incidentId === id && packet.incidentId === id && packet.planRef === ref && sound(packet); };

export class IncidentDocuments implements DeskMemory {
  readonly #docs = new Map<string, Entry>();
  /** How often each dropped incident had come back. */
  #past = new Map<string, number>();
  readonly #environment: string;
  #journal!: DocumentJournal<Entry>;
  private constructor(environment: string) { this.#environment = environment; }
  static async open(options: DocumentsOptions): Promise<IncidentDocuments> {
    const d = new IncidentDocuments(options.environment);
    d.#journal = await DocumentJournal.open<Entry>(options, { name: 'incidents', problem: (c) => { try { return d.#problem(c); } catch { return 'it has another form'; } }, apply: (c) => { d.#docs.set(c.doc.ref, deepFreeze(c)); return c.doc.ref; },
      carry: (dropped) => Object.fromEntries([...d.#past, ...d.#all('incident').filter((k) => dropped.has(k.ref)).map((k) => [k.ref, k.incident.incident.recurrences] as const)].sort(([a], [b]) => (a < b ? -1 : 1))),
      carried: (v) => { if (!isPlainObject(v) || !Object.entries(v).every(([id, n]) => ID.test(id) && Number.isSafeInteger(n) && (n as number) >= 0)) return false; d.#past = new Map(Object.entries(v) as [string, number][]); return true; } });
    return d;
  }
  #all<K extends Entry['kind']>(kind: K): Extract<Entry, { kind: K }>['doc'][] { return this.#journal.read([...this.#docs.values()].filter((e) => e.kind === kind).map((e) => e.doc))! as never; }

  /** For `Response`. */
  get incidents(): readonly SavedIncident[] { return this.#all('incident').map((d) => d.incident); }
  /** For `Response`, about incidents whose records were dropped. */
  readonly past = (id: string): number | null => this.#past.get(id) ?? null;
  /** For `SupervisedRepair`. */
  get repairs(): readonly SavedRepair[] { return this.#all('incident').flatMap((d) => d.repair ?? []); }
  get durable(): boolean { return this.#journal.durable; }
  get head(): { readonly seq: number; readonly digest: string } { return this.#journal.head; }

  /** What did not change is no line. */
  keep(incident: SavedIncident, repair: SavedRepair | null): Promise<void> { return this.#put({ kind: 'incident', doc: { ref: incident.ref, incident, repair } }); }
  // For `PublishingDesk`.
  get sent(): readonly Sent[] { return this.#all('sent').map(({ key, state, number }) => ({ key, state, number })); }
  get shown(): readonly { readonly digest: string; readonly published: Published }[] { return this.#all('shown').flatMap(({ digest, published }) => (published ? [{ digest, published }] : [])); }
  note(sent: Sent): Promise<void> { return this.#put({ kind: 'sent', doc: { ref: `sent-${sent.key.replace(' ', '-')}`, ...sent } }); }
  show(digest: string, marker: string, published: Published | null): Promise<void> { return this.#put({ kind: 'shown', doc: { ref: `shown-${digest}`, digest, marker, published } }); }

  /**
   * Drops the oldest incidents that ended before `before`, with their repairs and what was sent for them. One stays while it is
   * open, while the ledger does not know how its change ended, or while nobody knows whether its issue is on GitHub.
   * Of those that go, only the name and how often it came back stays. So one that comes back gets a new issue.
   */
  retire(before: number, { clock, ledger }: { readonly clock: Clock; readonly ledger: Ledger }): Promise<RetiredDocuments> {
    return this.#journal.retire(before, clock, () => {
      const unknown = new Set(ledger.unresolved().map((e) => e.facts.planRefDigest)), ids = new Set<string>(), all = [...this.#docs.values()];
      for (const { kind, doc } of all) {
        if (kind === 'incident') {
          const { incident: { incident, log }, repair } = doc;
          if (!['resolved', 'false-alarm'].includes(incident.state) || !((log.at(-1)?.at ?? NaN) < before) || repair?.changes.some((ref) => unknown.has(digestJson(ref)))) ids.add(doc.ref);
        }
        if (kind === 'sent' && doc.state === 'open') ids.add(idOf(doc.key.split(' ')[1]!));
      }
      return new Set(all.filter(({ kind, doc }) => ids.has(kind === 'incident' ? doc.ref : idOf(kind === 'sent' ? doc.key.split(' ')[1]! : doc.marker))).map((e) => e.doc.ref));
    }, (refs) => { for (const ref of refs) { const d = this.#docs.get(ref); if (d?.kind === 'incident') this.#past.set(ref, d.doc.incident.incident.recurrences); this.#docs.delete(ref); } });
  }

  #put(entry: Entry): Promise<void> { return this.#journal.put(entry, (c) => (same(c, this.#docs.get(c.doc.ref)) ? THERE : null)); }
  #problem({ kind, doc, ...more }: Entry): string | null {
    if (Object.keys(more).length || !isPlainObject(doc) || !Object.hasOwn(KEYS, kind) || !same(Object.keys(doc).sort(), KEYS[kind])) return 'it has another form';
    const old = this.#docs.get(doc.ref);
    if (old && old.kind !== kind) return 'the ref belongs to something else';
    if (kind === 'incident') {
      const { incident: saved, repair } = doc, { incident: i, evidence, plan, packet, log } = saved;
      if (!same(Object.keys(saved).sort(), INCIDENT) || saved.ref !== doc.ref || (repair && !same(Object.keys(repair).sort(), REPAIR))) return 'it has another form';
      if (i.id !== doc.ref || incidentId(evidence.alert) !== i.id || i.environment !== this.#environment || evidence.alert.environment !== i.environment) return 'it is about another incident or environment';
      if (!Object.hasOwn(STEPS, i.state) || digestJson(evidence) !== i.evidenceDigest || log.at(-1)?.to !== i.state) return 'its state does not fit its evidence and history';
      if ((plan === null) !== (packet === null) || (plan && packet && !fits(plan, packet, i.id))) return 'its proposal was changed';
      if (!connected(log, i.id)) return 'its history does not connect';
      const before = old?.kind === 'incident' ? old.doc.incident : null, was = before?.log ?? [];
      // A repair is on record before it is judged, and only that closes an incident.
      if (i.state === 'executed' && !repaired(saved)) return 'no receipt fits its proposal';
      if (i.state === 'resolved' && !(repaired(saved) && saved.closedAt !== null && before && ['executed', 'unresolved', 'resolved'].includes(before.incident.state) && same(before.receipts, saved.receipts))) return 'nothing shows that it was resolved';
      if (repair && !(repair.incidentId === i.id && fits(repair.plan, repair.packet, i.id) && repair.changes.every((r) => typeof r === 'string'))) return 'the repair does not fit its incident';
      return same(log.slice(0, was.length), was) ? null : 'its history was changed';
    }
    if (kind === 'sent') return /^(issue|pull) incident-[0-9a-f]{16}(-again-\d+)?$/.test(doc.key) && doc.ref === `sent-${doc.key.replace(' ', '-')}` && (doc.state === 'made' ? Number.isSafeInteger(doc.number) : ['open', 'absent'].includes(doc.state) && doc.number === null) ? null : 'it has another form';
    return doc.ref === `shown-${doc.digest}` && (doc.published === null || Number.isSafeInteger(doc.published.issue)) ? null : 'it has another form';
  }
}
const idOf = (marker: string): string => marker.replace(/-again-\d+$/, '');
const ID = /^incident-[0-9a-f]{16}$/, HEX64 = /^[0-9a-f]{64}$/;
/** It begins with the alert, and each step is one that the workflow has. */
const connected = (log: SavedIncident['log'], id: string): boolean => log.every((l, n) => l.id === id && (n === 0 ? l.from === null : l.from !== null && l.from === log[n - 1]!.to && ([...STEPS[l.from], ...(l.from === 'resolved' ? ['false-alarm'] : [])] as string[]).includes(l.to)));
/** The newest receipt is about the proposal that is on record, by a person, from the state that it saw. */
function repaired({ plan, receipts }: SavedIncident): boolean {
  const r = receipts.at(-1)?.receipt;
  return plan !== null && r !== undefined && r.planRef === plan.ref && /^person:[A-Za-z0-9._-]+$/.test(r.by) && Number.isSafeInteger(r.at) && ['done', 'failed'].includes(r.outcome) && HEX64.test(r.beforeDigest) && HEX64.test(r.afterDigest) && (plan.stateDigest === null || r.beforeDigest === plan.stateDigest);
}
