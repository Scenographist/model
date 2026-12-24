// The product's own gap finder decides what is a gap (`curriculum.mjs`). This reads
// its research requests as signals. Requests for more tasks, and requests that wait
// for a prerequisite, are not failures and give none.
import type { Rights } from '../ports.ts';
import type { Deficit, Severity, Signal } from './queue.ts';

/** `sceno.intelligence.research-request/v0`, as `routeResearch` returns it. */
export interface CurriculumRequest { readonly schema: string; readonly kind: string; readonly capability: string; readonly level: number; readonly evidence?: readonly string[] }
/** The product report has none of these. Whoever ran the tasks has to supply them, and a task without them is left out. */
export interface TaskFacts { readonly mechanism: string; readonly deficit: Deficit; readonly severity: Severity; readonly project: string; readonly producer: string; readonly verifiedBy: string; readonly receipt: string; readonly rights: Rights; readonly observedAt: number }

export function fromCurriculum(requests: readonly CurriculumRequest[], productSha: string, factsOf: (task: string) => TaskFacts | null): Signal[] {
  return requests.flatMap((r) => r.schema !== 'sceno.intelligence.research-request/v0' || r.kind !== 'research' ? [] : (r.evidence ?? []).flatMap((task) => {
    const facts = factsOf(task);
    return facts ? [{ ...facts, source: 'failed-task' as const, domain: r.capability, productSha, task, pull: null, standard: null }] : [];
  }));
}
