// Counts how the findings of every case compare with a set of labels.
import { CASES, dataOf, type Labels, lineOf, setup, worldOf } from './support.ts';

export interface Score {
  readonly by: string; readonly cases: number; readonly cleanCases: number; readonly truePositives: number; readonly falsePositives: number; readonly falseNegatives: number;
  readonly recall: number; readonly criticalExpected: number; readonly criticalFound: number; readonly cleanCasesWithADeviation: number; readonly falsePositiveRate: number;
  /** Cases where any class or severity differs, also when the counts above agree. */
  readonly differing: readonly { readonly id: string; readonly labelled: readonly string[]; readonly found: readonly string[] }[];
}
let made: Promise<ReadonlyMap<string, readonly string[]>> | null = null;
export const findingsOfAll = (): Promise<ReadonlyMap<string, readonly string[]>> => (made ??= (async () => {
  const all = new Map<string, readonly string[]>();
  for (const c of CASES) { const s = setup(worldOf(c.change)); all.set(c.id, dataOf(await s.assess()).findings.map((f) => lineOf(f, s.names)).sort()); }
  return all;
})());

const share = (n: number, of: number): number => (of === 0 ? 0 : Math.round((n / of) * 10_000) / 10_000);
/** A deviation is found when the rule, the target and the subject agree. */
export function score({ by, labels }: Labels, found: ReadonlyMap<string, readonly string[]>): Score {
  const deviations = (lines: readonly string[]): Map<string, string> => new Map(lines.filter((l) => l.startsWith('deviation|')).map((l) => { const [, severity, ...what] = l.split('|'); return [what.join('|'), severity!]; }));
  const differing: { id: string; labelled: string[]; found: string[] }[] = [];
  let cleanCases = 0, tp = 0, fp = 0, fn = 0, criticalExpected = 0, criticalFound = 0, dirty = 0;
  for (const [id, lines] of found) {
    const labelled = (labels[id] ?? []).map((l) => l.join('|')).sort();
    if (!Object.hasOwn(labels, id)) throw new Error(`no label for ${id}`);
    const [want, got] = [deviations(labelled), deviations(lines)];
    for (const [key, severity] of want) {
      if (got.has(key)) tp += 1; else fn += 1;
      if (severity === 'critical') { criticalExpected += 1; if (got.has(key)) criticalFound += 1; }
    }
    fp += [...got.keys()].filter((k) => !want.has(k)).length;
    if (!labelled.length) { cleanCases += 1; if (got.size) dirty += 1; }
    if (labelled.join('\n') !== lines.join('\n')) differing.push({ id, labelled, found: [...lines] });
  }
  return {
    by, cases: found.size, cleanCases, truePositives: tp, falsePositives: fp, falseNegatives: fn, recall: share(tp, tp + fn), criticalExpected, criticalFound, cleanCasesWithADeviation: dirty, falsePositiveRate: share(dirty, cleanCases), differing,
  };
}
