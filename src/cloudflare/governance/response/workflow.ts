import { digestJson, HEX64 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { EvidencePort, Incident, Observation, Packet, Plan, Receipt, State } from './contract.ts';
import { collect, describeIncident, incidentId, type Evidence } from './investigate.ts';
import { packet, plan } from './packet.ts';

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
/** Kept outside the workflow, by the host. The workflow can check a permission and cannot make one. */
export class PublishingDesk {
  #github: GitHubPort; #given = new WeakSet<object>(); #busy = new Map<string, Promise<Published>>(); #made = new Map<string, number>(); #open = new Set<string>(); #shown = new Map<string, Published>();
  constructor(github: GitHubPort) { this.#github = github; }
  /** A named person agrees to publish exactly this packet. */
  allow(p: Packet, person: string, now: number): Permission {
    if (!/^person:[A-Za-z0-9._-]+$/.test(person)) throw new Refusal('DENIED', 'only a person can allow this');
    const permission = Object.freeze({ digest: p.digest, person, expiresAt: now + 600_000 }); this.#given.add(permission); return permission;
  }
  /** After a lost answer, a person looked at GitHub and it is not there. Only then it may be sent again. */
  absent(marker: string, kind: 'issue' | 'pull', person: string): void {
    if (!/^person:[A-Za-z0-9._-]+$/.test(person)) throw new Refusal('DENIED', 'only a person can say this');
    this.#open.delete(`${kind} ${marker}`);
  }
  /** Looks first, then creates what is missing. A search can lag, so what was made or may have been made is remembered here. */
  publish(p: Packet, permission: unknown, now: number): Promise<Published> {
    const { digest, ...rest } = p, ok = typeof permission === 'object' && permission !== null && this.#given.has(permission) ? permission as Permission : null;
    if (!ok || ok.digest !== digest || digestJson(rest) !== digest || ok.expiresAt <= now) return Promise.reject(new Refusal('DENIED', 'there is no valid permission for this packet'));
    const running = this.#busy.get(p.marker); if (running) return running;
    const work = this.#publish(p).finally(() => this.#busy.delete(p.marker)); this.#busy.set(p.marker, work); return work;
  }
  /** Where this exact packet can be read, or null. An issue that shows an earlier plan does not count. */
  shown(p: Packet): Published | null { return this.#shown.get(p.digest) ?? null; }
  async #publish(p: Packet): Promise<Published> {
    let created = 0, upToDate = true;
    const find = async (kind: 'issue' | 'pull') => {
      const key = `${kind} ${p.marker}`, there = (await this.#github.search(p.marker)).filter((x) => x.kind === kind && x.marker === p.marker).sort((a, b) => a.number - b.number)[0];
      if (there) { this.#open.delete(key); this.#made.set(key, there.number); if (!there.body.includes(p.planRef)) upToDate = false; }
      return there?.number ?? this.#made.get(key) ?? null;
    };
    const ensure = async (kind: 'issue' | 'pull', make: () => Promise<number>): Promise<number> => {
      const key = `${kind} ${p.marker}`, there = await find(kind); if (there !== null) return there;
      if (this.#open.has(key)) throw new Refusal('UNKNOWN', 'an earlier answer was lost and GitHub shows nothing; a person has to look and say that it is absent');
      this.#open.add(key);
      try { const n = await make(); created++; this.#made.set(key, n); this.#open.delete(key); return n; } catch { const after = await find(kind); if (after !== null) return after; throw new Refusal('UNKNOWN', 'GitHub gave no answer and shows nothing yet; look again before sending'); }
    };
    const issue = await ensure('issue', () => this.#github.createIssue(p.issue, p.marker)), pull = p.draftPr ? await ensure('pull', () => this.#github.createDraft(p.draftPr!, p.marker)) : null;
    const out = { issue, pull, created, upToDate };
    if (upToDate) this.#shown.set(p.digest, out); else this.#shown.delete(p.digest);
    return out;
  }
}
/** `upToDate` is false when an issue or pull request was there already and shows an earlier plan. */
export interface Published { readonly issue: number; readonly pull: number | null; readonly created: number; readonly upToDate: boolean }
export interface Permission { readonly digest: string; readonly person: string; readonly expiresAt: number }

/** Three good values within a moment prove nothing. */
const PERIOD = 120_000;
interface Case { incident: Incident; evidence: Evidence; plan: Plan | null; packet: Packet | null; receipts: Receipt[]; /** Every resource with an alert, and its limit. */ watched: ReadonlyMap<string, number>; closedAt: number | null }
/** incident.investigate and remediation.plan, with their memory. Class L: it only computes. */
export class Response {
  #port: EvidencePort; #now: () => number; #cases = new Map<string, Case>(); #log: { at: number; id: string; from: State | null; to: State; why: string }[] = [];
  constructor(port: EvidencePort, now: () => number) { this.#port = port; this.#now = now; }
  get incidents(): readonly Incident[] { return [...this.#cases.values()].map((c) => c.incident); }
  get log(): readonly { at: number; id: string; from: State | null; to: State; why: string }[] { return [...this.#log]; }
  #case(id: string): Case { const c = this.#cases.get(id); if (!c) throw new Refusal('NOT_FOUND', 'no such incident'); return c; }
  #move(c: Case, to: State, why: string): void {
    const from = c.incident.state; if (!STEPS[from].includes(to)) throw new Refusal('WRONG_STATE', `an incident cannot go from ${from} to ${to}`);
    c.incident = { ...c.incident, state: to }; this.#log.push({ at: this.#now(), id: c.incident.id, from, to, why });
  }

  /** The same environment, release and symptom is the same incident. Another release is another one. */
  investigate(input: { alertRef: string; windowRef: string; releaseRef: string | null }): Incident {
    const evidence = collect(input, this.#port), old = this.#cases.get(incidentId(evidence.alert)) ?? null;
    // An expired plan is of no use: start again with fresh evidence. A question to a person does not expire.
    if (old?.plan && old.plan.action !== 'none' && old.plan.expiresAt <= this.#now() && ['proposed', 'published'].includes(old.incident.state)) this.#move(old, 'open', 'the plan expired');
    const next = describeIncident(evidence, old?.incident ?? null);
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
  /** What somebody did, on their own authority. It has to fit the plan, or a person's decision after an escalation. */
  executed(id: string, r: Receipt): void {
    const c = this.#case(id), p = c.plan;
    if (!p || r.planRef !== p.ref || !/^person:[A-Za-z0-9._-]+$/.test(r.by) || r.at > this.#now() || r.at < p.createdAt || !HEX64.test(r.beforeDigest) || !HEX64.test(r.afterDigest)) throw new Refusal('INVALID_RECEIPT', 'the receipt does not belong to this plan, its time and a person, or has no state digests');
    if (p.action !== 'none' && r.at > p.expiresAt) throw new Refusal('STALE', 'the plan had expired');
    if (p.stateDigest !== null && r.beforeDigest !== p.stateDigest) throw new Refusal('STALE', 'the resource had changed since the plan');
    this.#move(c, 'executed', r.outcome); c.receipts.push(r);
  }
  /** Decides by values from after the repair, for every resource that had an alert. Without enough of them the incident stays unresolved. */
  verify(id: string, after: { observations: readonly Observation[]; unavailable: readonly string[] }): Incident {
    const c = this.#case(id), r = c.receipts.at(-1), a = c.evidence.alert; if (!r || !['executed', 'unresolved'].includes(c.incident.state)) throw new Refusal('WRONG_STATE', 'there is no receipt to verify');
    const proof = (ref: string, limit: number): string | null => {
      const own = after.observations.filter((o) => o.environment === a.environment && o.metric === a.symptom && o.resourceRef === ref && o.at > r.at && o.at <= this.#now() && Number.isFinite(o.value)).sort((x, y) => x.at - y.at), last = own.slice(-3);
      return new Set(last.map((o) => o.at)).size < 3 ? 'too few values after the repair' : last.some((o) => o.value > limit) ? 'the values are still over the limit' : last[2]!.at - last[0]!.at < PERIOD ? 'the values cover too short a time' : null;
    };
    const why = r.outcome !== 'done' ? 'the repair failed' : r.beforeDigest === r.afterDigest ? 'the receipt shows no change' : after.unavailable.length ? 'the metric source is not available' : [...c.watched].map(([ref, limit]) => proof(ref, limit)).find((x) => x !== null) ?? null;
    if (why === null) { this.#move(c, 'resolved', 'three good values'); c.closedAt = this.#now(); } else if (c.incident.state === 'executed') this.#move(c, 'unresolved', why);
    return c.incident;
  }
  /** Milliseconds from the alert to checked recovery, or null while it is open. */
  recoveryMs(id: string): number | null { const c = this.#case(id); return c.closedAt === null ? null : c.closedAt - c.incident.startedAt; }
}
