import { digestJson, HEX64 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Change, EvidencePort, Incident, Observation, Packet, Plan, Receipt, State } from './contract.ts';
import { collect, describeIncident, incidentId, type Evidence } from './investigate.ts';
import { laterChange, packet, plan } from './packet.ts';

/** Every step that is allowed. Nothing leads to `resolved` except checked proof. */
export const STEPS: Readonly<Record<State, readonly State[]>> = {
  open: ['proposed', 'escalated'], proposed: ['published', 'open'], escalated: ['published'], published: ['executed', 'open'], executed: ['resolved', 'unresolved'], unresolved: ['proposed', 'escalated', 'resolved'], resolved: ['open'], 'false-alarm': ['open'],
};

/** What GitHub offers to this workflow. There is no way to merge, approve or run anything. */
export interface GitHubPort {
  search(marker: string): Promise<readonly { readonly number: number; readonly kind: 'issue' | 'pull'; readonly marker: string; readonly body: string }[]>;
  createIssue(packet: Packet['issue'], marker: string): Promise<number>;
  createDraft(packet: NonNullable<Packet['draftPr']>, marker: string): Promise<number>;
}
/** What became of one item on GitHub, by kind and marker. `open`: it was sent, and nobody knows whether it is there. */
export interface Sent { readonly key: string; readonly state: 'open' | 'made' | 'absent'; readonly number: number | null }
/** Keeps what the desk sent for the next process. Each of the writes returns when it is stored for good. */
export interface DeskMemory { readonly sent: readonly Sent[]; readonly shown: readonly { readonly digest: string; readonly published: Published }[]; note(sent: Sent): Promise<void>; /** Null when it is not shown any more. */ show(digest: string, marker: string, published: Published | null): Promise<void> }
/** Kept outside the workflow, by the host. The workflow can check a permission and cannot make one. */
export class PublishingDesk {
  #github: GitHubPort; #given = new WeakSet<object>(); #busy = new Map<string, { readonly digest: string; readonly work: Promise<Published> }>(); #made = new Map<string, number>(); #open = new Set<string>(); #shown = new Map<string, Published>(); #memory: DeskMemory | null;
  /** Without a memory a restart forgets which item may be on its way. */
  constructor(github: GitHubPort, memory: DeskMemory | null = null) {
    this.#github = github; this.#memory = memory;
    for (const { key, state, number } of memory?.sent ?? []) if (state === 'open') this.#open.add(key); else if (state === 'made') this.#made.set(key, number!);
    for (const { digest, published } of memory?.shown ?? []) this.#shown.set(digest, published);
  }
  /** A named person agrees to publish exactly this packet. */
  allow(p: Packet, person: string, now: number): Permission {
    if (!/^person:[A-Za-z0-9._-]+$/.test(person)) throw new Refusal('DENIED', 'only a person can allow this');
    const permission = Object.freeze({ digest: p.digest, person, expiresAt: now + 600_000 }); this.#given.add(permission); return permission;
  }
  /** After a lost answer, a person looked at GitHub and it is not there. Only then it may be sent again. */
  async absent(marker: string, kind: 'issue' | 'pull', person: string): Promise<void> {
    if (!/^person:[A-Za-z0-9._-]+$/.test(person)) throw new Refusal('DENIED', 'only a person can say this');
    const key = `${kind} ${marker}`;
    if (!this.#open.has(key)) return;
    await this.#memory?.note({ key, state: 'absent', number: null });
    this.#open.delete(key);
  }
  /** Looks first, then creates what is missing. A search can lag, so what was made or may have been made is remembered here. */
  publish(p: Packet, permission: unknown, now: number): Promise<Published> {
    const { digest, ...rest } = p, ok = typeof permission === 'object' && permission !== null && this.#given.has(permission) ? permission as Permission : null;
    if (!ok || ok.digest !== digest || digestJson(rest) !== digest || ok.expiresAt <= now) return Promise.reject(new Refusal('DENIED', 'there is no valid permission for this packet'));
    const running = this.#busy.get(p.marker);
    if (running) return running.digest === digest ? running.work : Promise.reject(new Refusal('BUSY', 'another packet for this incident is being published'));
    const work = this.#publish(p).finally(() => this.#busy.delete(p.marker)); this.#busy.set(p.marker, { digest, work }); return work;
  }
  /** Where this exact packet can be read, or null. An issue that shows an earlier plan does not count. */
  shown(p: Packet): Published | null { return this.#shown.get(p.digest) ?? null; }
  async #publish(p: Packet): Promise<Published> {
    let created = 0, upToDate = true;
    const find = async (kind: 'issue' | 'pull', body: string) => {
      const key = `${kind} ${p.marker}`, there = (await this.#github.search(p.marker)).filter((x) => x.kind === kind && x.marker === p.marker).sort((a, b) => a.number - b.number)[0];
      if (there) {
        await this.#memory?.note({ key, state: 'made', number: there.number });
        this.#open.delete(key);
        this.#made.set(key, there.number);
        upToDate &&= there.body === body;
        return there.number;
      }
      const remembered = this.#made.get(key) ?? null;
      if (remembered !== null) upToDate = false;
      return remembered;
    };
    const ensure = async (kind: 'issue' | 'pull', body: string, make: () => Promise<number>): Promise<number> => {
      const key = `${kind} ${p.marker}`, there = await find(kind, body); if (there !== null) return there;
      if (this.#open.has(key)) throw new Refusal('UNKNOWN', 'an earlier answer was lost and GitHub shows nothing; a person has to look and say that it is absent');
      // Stored first. A process that dies from here on leaves a question for a person, and no second issue.
      await this.#memory?.note({ key, state: 'open', number: null });
      this.#open.add(key);
      let n: number | null = null;
      try { n = await make(); created++; } catch { /* the answer was lost, or it was refused */ }
      if (n !== null) { await this.#memory?.note({ key, state: 'made', number: n }); this.#made.set(key, n); this.#open.delete(key); return n; }
      const after = await find(kind, body); if (after !== null) return after;
      throw new Refusal('UNKNOWN', 'GitHub gave no answer and shows nothing yet; look again before sending');
    };
    const issue = await ensure('issue', p.issue.body, () => this.#github.createIssue(p.issue, p.marker));
    const draft = p.draftPr;
    const pull = draft ? await ensure('pull', draft.body, () => this.#github.createDraft(draft, p.marker)) : null;
    const out = { issue, pull, created, upToDate };
    if (upToDate) { await this.#memory?.show(p.digest, p.marker, out); this.#shown.set(p.digest, out); } else { this.#shown.delete(p.digest); await this.#memory?.show(p.digest, p.marker, null); }
    return out;
  }
}
/** `upToDate` is false when a previously created item could not be read back with the expected body. */
export interface Published { readonly issue: number; readonly pull: number | null; readonly created: number; readonly upToDate: boolean }
export interface Permission { readonly digest: string; readonly person: string; readonly expiresAt: number }

/** Three good values within a moment prove nothing. */
const PERIOD = 120_000;
/** Values that end longer ago than this do not show that it is good now. */
export const MAX_PROOF_AGE = 900_000;
/** A receipt, and when the state that it speaks of was read back. */
interface Seen { readonly receipt: Receipt; readonly targetRef: string; readonly at: number }
interface Case { incident: Incident; evidence: Evidence; plan: Plan | null; packet: Packet | null; receipts: Seen[]; /** Every resource with an alert, and its limit. */ watched: ReadonlyMap<string, number>; closedAt: number | null }
export interface LogEntry { readonly at: number; readonly id: string; readonly from: State | null; readonly to: State; readonly why: string }
/** One incident as data. It holds codes, checked references and numbers, and no text of a log. */
export interface SavedIncident extends Omit<Case, 'watched' | 'receipts'> { readonly ref: string; readonly receipts: readonly Seen[]; readonly watched: readonly (readonly [string, number])[]; readonly log: readonly LogEntry[] }
/** incident.investigate and remediation.plan, with their memory. Class L: it only computes. */
export class Response {
  #port: EvidencePort; #now: () => number; #cases = new Map<string, Case>(); #log: LogEntry[] = []; #past: (id: string) => number | null;
  /** `saved` is what `save` gave in an earlier process. `past` says how often an incident had come back whose records were dropped, so that it gets a new issue. */
  constructor(port: EvidencePort, now: () => number, saved: readonly SavedIncident[] = [], past: (id: string) => number | null = () => null) {
    this.#port = port; this.#now = now; this.#past = past;
    const order = new Map<LogEntry, number>();
    for (const { ref, watched, log, receipts, ...c } of structuredClone(saved)) { this.#cases.set(ref, { ...c, receipts: [...receipts], watched: new Map(watched) }); let at = -Infinity; for (const l of log) { at = Math.max(at, l.at); order.set(l, at); } this.#log.push(...log); }
    // A clock can go back. The history of one incident keeps its order all the same.
    this.#log.sort((a, b) => order.get(a)! - order.get(b)!);
  }
  /** Everything that is known about one incident, as data. */
  save(id: string): SavedIncident { const { watched, ...c } = this.#case(id); return structuredClone({ ref: id, ...c, watched: [...watched], log: this.#log.filter((l) => l.id === id) }); }
  get incidents(): readonly Incident[] { return [...this.#cases.values()].map((c) => c.incident); }
  get log(): readonly LogEntry[] { return [...this.#log]; }
  #case(id: string): Case { const c = this.#cases.get(id); if (!c) throw new Refusal('NOT_FOUND', 'no such incident'); return c; }
  #move(c: Case, to: State, why: string): void {
    const from = c.incident.state; if (!STEPS[from].includes(to)) throw new Refusal('WRONG_STATE', `an incident cannot go from ${from} to ${to}`);
    c.incident = { ...c.incident, state: to }; this.#log.push({ at: this.#now(), id: c.incident.id, from, to, why });
  }

  /** The same environment, release and symptom is the same incident. Another release is another one. */
  investigate(input: { alertRef: string; windowRef: string; releaseRef: string | null }): Incident {
    const evidence = collect(input, this.#port, this.#now()), old = this.#cases.get(incidentId(evidence.alert)) ?? null;
    // An expired plan is of no use: start again with fresh evidence. A question to a person does not expire.
    if (old?.plan && old.plan.action !== 'none' && old.plan.expiresAt <= this.#now() && ['proposed', 'published'].includes(old.incident.state)) this.#move(old, 'open', 'the plan expired');
    const next = describeIncident(evidence, old?.incident ?? null, this.#past(incidentId(evidence.alert)));
    if (!old) this.#log.push({ at: this.#now(), id: next.id, from: null, to: next.state, why: 'alert' }); else if (old.incident.state !== next.state) this.#log.push({ at: this.#now(), id: next.id, from: old.incident.state, to: next.state, why: 'it came back' });
    // A repeated alert must not swap the evidence under a plan that people are looking at.
    const settled = old && old.incident.state === next.state && (!['open', 'unresolved'].includes(old.incident.state) || old.incident.resourceRef !== next.resourceRef);
    const back = old !== null && next.recurrences > old.incident.recurrences, seen = back ? undefined : old?.watched, { resourceRef, threshold } = evidence.alert;
    const watched = new Map([...(seen ?? []), [resourceRef, Math.min(threshold, seen?.get(resourceRef) ?? Infinity)] as const]);
    this.#cases.set(next.id, settled ? { ...old, watched, incident: { ...old.incident, alertRefs: next.alertRefs, impacted: [...new Set([...old.incident.impacted, ...next.impacted])] } } : { incident: next, evidence, plan: null, packet: null, receipts: old?.receipts ?? [], watched, closedAt: null });
    return this.#case(next.id).incident;
  }
  propose(id: string): { plan: Plan; packet: Packet } {
    const c = this.#case(id), p = plan(c.incident, c.evidence, this.#now()); this.#move(c, p.action === 'none' ? 'escalated' : 'proposed', p.action === 'none' ? p.escalation!.to : p.action);
    c.plan = p; c.packet = packet(c.incident, p, c.evidence); return { plan: p, packet: c.packet };
  }
  published(id: string, numbers: { issue: number; upToDate?: boolean }): void { this.#move(this.#case(id), 'published', `issue ${numbers.issue}${numbers.upToDate === false ? ', which shows an earlier plan' : ''}`); }
  /** The state of a resource right now, asked of the port and never of the caller. */
  #live(c: Case, ref: string): string | null { const { environment } = c.incident; return this.#port.services(environment).find((s) => s.environment === environment && s.ref === ref)?.stateDigest ?? null; }
  /** Asks again, without changing anything: why the plan must not be carried out now, or null. */
  outdated(id: string): 'later-change' | 'state' | 'unreadable' | null {
    const { plan: p, evidence } = this.#case(id), blamed = evidence.changes.find((x: Change) => x.ref === p?.changeRef);
    if (!p || !blamed) return null;
    const e = this.#port.evidence(blamed.environment, blamed.at, this.#now());
    if (laterChange(e.changes, blamed)) return 'later-change';
    return e.unavailable.includes('changes') ? 'unreadable' : this.#live(this.#case(id), p.targetRef!) === p.stateDigest ? null : 'state';
  }
  /** What somebody did, on their own authority. It has to fit the plan, or a person's decision after an escalation. The state is read back, so a receipt alone moves nothing. */
  executed(id: string, r: Receipt): void {
    const c = this.#case(id), p = c.plan;
    if (!p || r.planRef !== p.ref || !/^person:[A-Za-z0-9._-]+$/.test(r.by) || r.at > this.#now() || r.at < p.createdAt || !HEX64.test(r.beforeDigest) || !HEX64.test(r.afterDigest)) throw new Refusal('INVALID_RECEIPT', 'the receipt does not belong to this plan, its time and a person, or has no state digests');
    if (p.action !== 'none' && r.at > p.expiresAt) throw new Refusal('STALE', 'the plan had expired');
    if (p.stateDigest !== null && r.beforeDigest !== p.stateDigest) throw new Refusal('STALE', 'the resource had changed since the plan');
    const targetRef = r.targetRef ?? p.targetRef ?? c.incident.resourceRef;
    if (p.targetRef !== null && targetRef !== p.targetRef || !c.evidence.services.some((s) => s.ref === targetRef)) throw new Refusal('INVALID_RECEIPT', 'the receipt is about another resource');
    if (!STEPS[c.incident.state].includes('executed')) throw new Refusal('WRONG_STATE', `an incident cannot go from ${c.incident.state} to executed`);
    if (r.outcome === 'done' && this.#live(c, targetRef) !== r.afterDigest) throw new Refusal('NOT_SEEN', 'the live state is not the one in the receipt');
    this.#move(c, 'executed', r.outcome); c.receipts.push({ receipt: { ...r }, targetRef, at: this.#now() });
  }
  /** Decides by values from after the repair, for every resource that had an alert. Without enough of them the incident stays unresolved. */
  verify(id: string, after: { observations: readonly Observation[]; unavailable: readonly string[] }): Incident {
    const c = this.#case(id), last = c.receipts.at(-1), a = c.evidence.alert; if (!last || !['executed', 'unresolved'].includes(c.incident.state)) throw new Refusal('WRONG_STATE', 'there is no receipt to verify');
    const { receipt: r, targetRef } = last, was = c.evidence.services.find((s) => s.ref === targetRef)!.stateDigest, live = this.#live(c, targetRef), { toDigest } = c.plan!, now = this.#now();
    const proof = (ref: string, limit: number): string | null => {
      const own = after.observations.filter((o) => o.environment === a.environment && o.metric === a.symptom && o.resourceRef === ref && o.at > last.at && o.at <= now && Number.isFinite(o.value)).sort((x, y) => x.at - y.at), three = own.slice(-3);
      return new Set(three.map((o) => o.at)).size < 3 ? 'too few values after the repair' : three.some((o) => o.value > limit) ? 'the values are still over the limit' : three[2]!.at - three[0]!.at < PERIOD ? 'the values cover too short a time' : now - three[2]!.at > MAX_PROOF_AGE ? 'the newest value is too old' : null;
    };
    const why = r.outcome !== 'done' ? 'the repair failed' : r.beforeDigest === r.afterDigest ? 'the receipt shows no change' : live !== r.afterDigest ? 'the live state is not the one in the receipt' : live === was ? 'the live state is still the one from the evidence' : toDigest !== null && live !== toDigest ? 'the live state is not the one that the plan leads to' : after.unavailable.length ? 'the metric source is not available' : [...c.watched].map(([ref, limit]) => proof(ref, limit)).find((x) => x !== null) ?? null;
    if (why === null) { this.#move(c, 'resolved', 'three good values'); c.closedAt = this.#now(); } else if (c.incident.state === 'executed') this.#move(c, 'unresolved', why);
    return c.incident;
  }
  /** Milliseconds from the alert to checked recovery, or null while it is open. */
  recoveryMs(id: string): number | null { const c = this.#case(id); return c.closedAt === null ? null : c.closedAt - c.incident.startedAt; }
}
