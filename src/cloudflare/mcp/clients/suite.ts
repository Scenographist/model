/** Runs every scenario with every client and compares what the steps meant. */
import { canonicalJson } from '../../../core/json-schema.ts';
import { CLIENTS, type ClientName, type Transcript } from './contract.ts';
import { converse } from './harness.ts';
import { SCENARIOS, world, type Scenario } from './scenarios.ts';

export interface Difference { readonly scenario: string; readonly step: number; readonly client: ClientName; readonly field: string }
/** `expected` lists steps whose decision is not the one the scenario asks for. */
export interface Report { readonly transcripts: readonly Transcript[]; readonly differences: readonly Difference[]; readonly unexpected: readonly Difference[]; /** Requests that reached the provider side, for each scenario and client. */ readonly providerCalls: Readonly<Record<string, Partial<Record<ClientName, number>>>> }

export function compare(transcripts: readonly Transcript[]): Pick<Report, 'differences' | 'unexpected'> {
  const differences: Difference[] = [], unexpected: Difference[] = [];
  for (const name of new Set(transcripts.map((t) => t.scenario))) {
    const same = transcripts.filter((t) => t.scenario === name), base = same.find((t) => t.client === 'direct') ?? same[0]!;
    for (const t of same) {
      t.expectedDecisions.forEach((d, step) => { if (t.outcomes[step]?.decision !== d) unexpected.push({ scenario: name, step, client: t.client, field: 'decision' }); });
      if (t === base) continue;
      for (let step = 0; step < Math.max(base.outcomes.length, t.outcomes.length); step++) {
        const a = (base.outcomes[step] ?? {}) as Record<string, unknown>, b = (t.outcomes[step] ?? {}) as Record<string, unknown>;
        for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) if (canonicalJson(a[field] ?? null) !== canonicalJson(b[field] ?? null)) differences.push({ scenario: name, step, client: t.client, field });
      }
    }
  }
  return { differences, unexpected };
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
