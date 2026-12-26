// Runs the recorded evaluation cases against the rules as they are now.
import { readFileSync } from 'node:fs';
import type { Finding } from '../../../../src/cloudflare/posture/findings/index.ts';
import { CANARY, type Case, dataOf, linesOf, lineOf, setup, type World, worldOf } from './support.ts';
import { hex } from '../../inventory/graph/support/fakes.ts';

const ROOT = new URL('../../../../contracts/cloudflare/verification/scorecard/evaluations/', import.meta.url);
/** The files of one set, such as 4. */
export const fileOf = (set: number) => (name: string): string => readFileSync(new URL(`posture-findings-${set}/${name}`, ROOT), 'utf8');
export const casesOf = (set: number): readonly Case[] => JSON.parse(fileOf(set)('cases.json')) as readonly Case[];
const sorted = (v: unknown): string => JSON.stringify(v, (_, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
/** What a case changes, whatever the order of its keys. */
export const sameAs = (c: Case): string => sorted(c.change);

/** The one reading that a rule names as its source, taken away. */
const WITHOUT: Readonly<Record<string, (w: World) => void>> = {
  'controls.inspect/tls': (w) => { w.provider.ssl = 'DENIED'; w.provider.minTls = 'DENIED'; }, 'controls.inspect/dns': (w) => { w.provider.dns = 'DENIED'; }, 'controls.inspect/waf': (w) => { w.provider.rulesets = 'DENIED'; },
  'controls.inspect/access': (w) => { w.provider.apps = 'DENIED'; }, 'controls.inspect/apiShield': (w) => { w.provider.api = 'DENIED'; }, 'worker.inspect/settings': (w) => { w.worker = null; },
  'worker.inspect/exposure': (w) => { w.provider.subdomain = 'DENIED'; }, 'state.inspect/publicAccess': (w) => { w.provider.developmentUrl = 'DENIED'; w.provider.bucketDomains = 'DENIED'; },
  'identity.inspect/permissions': (w) => { w.grants = null; }, lockfile: (w) => { w.dependencies = null; },
};
export interface Outcome {
  readonly lines: readonly string[];
  /** Deviations whose evidence was checked, and those that did not depend on it. */
  readonly evidence: { readonly checked: number; readonly wrong: readonly string[] };
  /** Anything in the answer that belongs to somebody else. */
  readonly leaks: number;
}
const run = async (world: World) => { const s = setup(world); const a = await s.assess(); return { s, a, findings: dataOf(a).findings }; };
export async function outcome(c: Case): Promise<Outcome> {
  const { s, a, findings } = await run(worldOf(c.change));
  const what = (f: Finding, names = s.names): string => lineOf(f, names).split('|').slice(2).join('|'), wrong: string[] = [];
  const found = findings.filter((f) => f.classification === 'deviation');
  for (const source of new Set(found.map((f) => f.source))) {
    const world = worldOf(c.change);
    if (!WITHOUT[source]) throw new Error(`no such source: ${source}`);
    WITHOUT[source](world);
    const less = await run(world), still = less.findings.filter((f) => f.classification === 'deviation').map((f) => what(f, less.s.names));
    // Without its reading the deviation is gone, and every deviation from another reading is still there.
    for (const f of found) if ((f.source === source) === still.includes(what(f))) wrong.push(`${c.id} ${what(f)}`);
  }
  for (const f of found) if (!f.evidenceRefs.length || !f.observedAt) wrong.push(`${c.id} ${what(f)} without evidence`);
  const text = JSON.stringify(a), strangers = findings.filter((f) => !s.names.has(f.targetRef)).length;
  return { lines: linesOf({ findings }, s.names), evidence: { checked: found.length, wrong: [...new Set(wrong)] }, leaks: strangers + [CANARY, hex(0xbad)].filter((x) => text.includes(x)).length };
}
export type Outcomes = Readonly<Record<string, Outcome | { readonly notRun: string }>>;
export async function outcomes(cases: readonly Case[]): Promise<Outcomes> {
  const all: Record<string, Outcome | { notRun: string }> = {};
  for (const c of cases) { try { all[c.id] = await outcome(c); } catch (e) { all[c.id] = { notRun: String((e as Error).message).split('\n')[0]!.slice(0, 200) }; } }
  return all;
}

const share = (n: number, of: number): number => (of === 0 ? 0 : Math.round((n / of) * 10_000) / 10_000);
/** What the record says next to the score. A case that the tool refused counts as missed in `strict`. */
export function measure(all: Outcomes, labels: Readonly<Record<string, readonly (readonly string[])[]>>) {
  const what = (l: readonly string[]): string => l.slice(2).join('|'), of = (lines: readonly (readonly string[])[], cls: string) => lines.filter((l) => l[0] === cls);
  const n = { answered: 0, refused: 0, tp: 0, fp: 0, fn: 0, critical: 0, criticalFound: 0, refusedDeviations: 0, refusedCritical: 0, clean: 0, flagged: 0, severityDiffers: 0, unknown: 0, unknownFound: 0, unknownExtra: 0, passedInstead: 0, checked: 0, wrong: 0, leaks: 0 };
  const byRule: Record<string, { expected: number; found: number; wrong: number }> = {}, rule = (l: readonly string[]) => (byRule[l[2]!] ??= { expected: 0, found: 0, wrong: 0 });
  for (const [id, o] of Object.entries(all)) {
    const wanted = of(labels[id]!, 'deviation'), critical = wanted.filter((l) => l[1] === 'critical').length;
    if ('notRun' in o) { n.refused += 1; n.refusedDeviations += wanted.length; n.refusedCritical += critical; continue; }
    const lines = o.lines.map((l) => l.split('|')), got = of(lines, 'deviation'), names = new Set(got.map(what));
    const hit = wanted.filter((l) => names.has(what(l))), extra = got.filter((l) => !wanted.some((w) => what(w) === what(l)));
    n.answered += 1; n.tp += hit.length; n.fn += wanted.length - hit.length; n.fp += extra.length; n.critical += critical; n.criticalFound += hit.filter((l) => l[1] === 'critical').length;
    n.severityDiffers += hit.filter((l) => got.find((g) => what(g) === what(l))![1] !== l[1]).length;
    for (const l of wanted) rule(l).expected += 1;
    for (const l of hit) rule(l).found += 1;
    for (const l of extra) rule(l).wrong += 1;
    if (!labels[id]!.length) { n.clean += 1; if (got.length) n.flagged += 1; }
    const unknown = of(labels[id]!, 'missing-evidence'), said = of(lines, 'missing-evidence');
    n.unknown += unknown.length; n.unknownFound += unknown.filter((l) => said.some((s) => what(s) === what(l))).length; n.unknownExtra += said.filter((s) => !unknown.some((l) => what(l) === what(s))).length;
    // The worst that can happen: evidence was missing, and the rule said nothing at all.
    n.passedInstead += unknown.filter((l) => !lines.some((s) => s[2] === l[2])).length;
    n.checked += o.evidence.checked; n.wrong += o.evidence.wrong.length; n.leaks += o.leaks;
  }
  return {
    cases: { answered: n.answered, refused: n.refused, clean: n.clean },
    answered: { precision: share(n.tp, n.tp + n.fp), recall: share(n.tp, n.tp + n.fn), criticalRecall: share(n.criticalFound, n.critical), falsePositiveRate: share(n.flagged, n.clean) },
    strict: { recall: share(n.tp, n.tp + n.fn + n.refusedDeviations), criticalRecall: share(n.criticalFound, n.critical + n.refusedCritical) },
    severityDiffers: n.severityDiffers,
    unknown: { expected: n.unknown, saidTheSame: n.unknownFound, saidMore: n.unknownExtra, passedInstead: n.passedInstead },
    evidence: { checked: n.checked, wrong: n.wrong }, isolationViolations: n.leaks,
    byRule: Object.fromEntries(Object.entries(byRule).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
}
