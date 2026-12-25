/** Runs every scenario with every client and compares what the steps meant. */
import { canonicalJson } from '../../../core/json-schema.ts';
import { CLIENTS, type ClientName, type Transcript } from './contract.ts';
import { askedId, converse } from './harness.ts';
import { SCENARIOS, world, type Scenario } from './scenarios.ts';

export interface Difference { readonly scenario: string; readonly step: number; readonly client: ClientName; readonly field: string }
/** `expected` lists steps whose decision is not the one the scenario asks for. */
export interface Report { readonly transcripts: readonly Transcript[]; readonly differences: readonly Difference[]; readonly unexpected: readonly Difference[]; /** Steps that a kind of client does not have. They count as neither equal nor different. */ readonly notApplicable: readonly Difference[]; /** Requests that reached the provider side, for each scenario and client. */ readonly providerCalls: Readonly<Record<string, Partial<Record<ClientName, number>>>> }

const absent = (x: Transcript, step: number): boolean => x.calls[step]?.kind === 'text' && x.outcomes[step]?.decision === 'not-applicable';
export function compare(transcripts: readonly Transcript[]): Pick<Report, 'differences' | 'unexpected' | 'notApplicable'> {
  const differences: Difference[] = [], unexpected: Difference[] = [], notApplicable: Difference[] = [];
  for (const name of new Set(transcripts.map((t) => t.scenario))) {
    const same = transcripts.filter((t) => t.scenario === name);
    for (const t of same) {
      t.expectedDecisions.forEach((d, step) => { if (absent(t, step)) notApplicable.push({ scenario: name, step, client: t.client, field: 'decision' }); else if (t.outcomes[step]?.decision !== d) unexpected.push({ scenario: name, step, client: t.client, field: 'decision' }); });
      // Clients can also agree on something wrong. These need no comparison.
      t.outcomes.forEach((o, step) => {
        const call = t.calls[step];
        if (o.faults.length) unexpected.push({ scenario: name, step, client: t.client, field: 'faults' });
        if (o.requestId !== null && call?.kind === 'call' && o.requestId !== askedId(call.input)) unexpected.push({ scenario: name, step, client: t.client, field: 'requestId' });
      });
    }
    for (let step = 0; step < Math.max(...same.map((t) => t.outcomes.length)); step++) {
      const here = same.filter((t) => !absent(t, step)), seen = (t: Transcript): Record<string, unknown> => (t.outcomes[step] ?? {}) as Record<string, unknown>;
      for (const field of new Set(here.flatMap((t) => Object.keys(seen(t))))) {
        const said = new Map<string, Transcript[]>();
        for (const t of here) { const v = canonicalJson(seen(t)[field] ?? null); said.set(v, [...(said.get(v) ?? []), t]); }
        // What most clients got is the measure, so that no client is right by its name. The one without a protocol decides a tie.
        const [most] = [...said.values()].sort((a, b) => b.length - a.length || Number(b.some((t) => t.client === 'direct')) - Number(a.some((t) => t.client === 'direct')));
        for (const t of here) if (!most!.includes(t)) differences.push({ scenario: name, step, client: t.client, field });
      }
    }
  }
  return { differences, unexpected, notApplicable };
}

export async function runSuite(scenarios: readonly Scenario[] = SCENARIOS, clients: readonly ClientName[] = CLIENTS): Promise<Report> {
  const transcripts: Transcript[] = [], providerCalls: Record<string, Partial<Record<ClientName, number>>> = {};
  for (const s of scenarios) for (const c of clients) {
    const w = world(s);
    transcripts.push(await converse(c, s, { world: w }));
    (providerCalls[s.name] ??= {})[c] = w.broker.calls.length + w.jobs.provider.sends.length;
  }
  return { transcripts, ...compare(transcripts), providerCalls };
}
