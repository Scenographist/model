/**
 * Groups tasks that share an origin. Two tasks belong to one group when they
 * share a source family, issue, patch or parent, or when their prompts are
 * exact or near duplicates. A group is the smallest unit a split may move.
 */
import { byText, digest } from './check.ts';
import type { TaskManifest } from './task.ts';

export const NEAR_DUPLICATE = Object.freeze({ shingle: 5, jaccard: 0.8, containment: 0.9, minShingles: 24 });

/** Compatibility-folded, lower case, punctuation removed, whitespace collapsed. */
export const normaliseText = (s: string): string =>
  s.normalize('NFKC').toLowerCase().replace(/[\p{Cf}]/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The same with every number masked: "a 0.9 m door" and "a 1.0 m door" are variants of one task. */
const template = (s: string): string => normaliseText(s).replace(/\p{N}+( \p{N}+)*/gu, '#');

export type DuplicateKind = 'exact' | 'template' | 'near';
export interface Duplicate {
  a: string;
  b: string;
  kind: DuplicateKind;
  similarity: number;
}

function shingles(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + NEAR_DUPLICATE.shingle <= s.length; i++) out.add(s.slice(i, i + NEAR_DUPLICATE.shingle));
  return out;
}

/** Every duplicate pair among prompts, in a stable order. */
export function findDuplicates(prompts: ReadonlyMap<string, string>): Duplicate[] {
  const items = Array.from(prompts, ([id, text]) => {
    const masked = template(text);
    return { id, text: normaliseText(text), masked, sh: shingles(masked) };
  }).sort((x, y) => byText(x.id, y.id));
  const out: Duplicate[] = [];
  items.forEach((x, i) => {
    for (const y of items.slice(i + 1)) {
      if (x.text === y.text) { out.push({ a: x.id, b: y.id, kind: 'exact', similarity: 1 }); continue; }
      if (x.masked === y.masked) { out.push({ a: x.id, b: y.id, kind: 'template', similarity: 1 }); continue; }
      const [small, large] = x.sh.size <= y.sh.size ? [x.sh, y.sh] : [y.sh, x.sh];
      if (small.size < NEAR_DUPLICATE.minShingles) continue;
      let shared = 0;
      for (const s of small) if (large.has(s)) shared++;
      const jaccard = shared / (small.size + large.size - shared), containment = shared / small.size;
      if (jaccard >= NEAR_DUPLICATE.jaccard || containment >= NEAR_DUPLICATE.containment)
        out.push({ a: x.id, b: y.id, kind: 'near', similarity: Math.max(jaccard, containment) });
    }
  });
  return out;
}

export interface LineageGroup {
  /** Stable name derived from the members. */
  key: string;
  taskIds: string[];
  /** Why the members are one group. */
  links: string[];
}

/** `owner/repo#12` and its address are one issue. */
const issueName = (s: string): string => normaliseText(s.replace(/^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+).*$/i, '$1#$2'));
/** Two spellings of one origin: a shortened commit and the full one, or a bare `#12` and any issue 12. The second can join too much, never too little. */
function aliases(keys: readonly string[]): [string, string][] {
  const patches = keys.filter((k) => /^patch:[0-9a-f]{7,40}$/.test(k)).sort(byText), issues = keys.filter((k) => k.startsWith('issue:')), out: [string, string][] = [];
  patches.forEach((k, i) => { for (const x of patches.slice(i + 1)) { if (!x.startsWith(k)) break; out.push([k, x]); } });
  for (const k of issues.filter((x) => /^issue:\d+$/.test(x))) for (const x of issues) if (x !== k && x.endsWith(` ${k.slice(6)}`)) out.push([k, x]);
  return out;
}

export function lineageKeys(t: TaskManifest): string[] {
  const l = t.lineage;
  return [
    `family:${normaliseText(l.sourceFamily)}`,
    ...(l.issue === null ? [] : [`issue:${issueName(l.issue)}`]),
    ...l.patches.map((p) => `patch:${p.toLowerCase()}`),
    ...(t.inputDigest === null ? [] : [`input:${t.inputDigest}`]),
    `prompt:${t.promptDigest}`,
    `task:${t.id}`,
    ...(l.variantOf === null ? [] : [`task:${l.variantOf}`]),
  ];
}

export function lineageGroups(tasks: readonly TaskManifest[], duplicates: readonly Duplicate[] = []): LineageGroup[] {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while ((parent.get(r) ?? r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const join = (a: string, b: string) => {
    const [x, y] = [find(a), find(b)].sort(byText);
    parent.set(y!, x!);
  };
  const uses = new Map<string, number>();
  for (const t of tasks) for (const k of new Set(lineageKeys(t))) { join(`task:${t.id}`, k); uses.set(k, (uses.get(k) ?? 0) + 1); }
  const same = aliases([...uses.keys()]);
  for (const [a, b] of same) { join(a, b); for (const k of [a, b]) uses.set(k, uses.get(k)! + 1); }
  for (const d of duplicates) join(`task:${d.a}`, `task:${d.b}`);
  const groups = new Map<string, TaskManifest[]>();
  for (const t of tasks) {
    const r = find(`task:${t.id}`);
    groups.set(r, [...(groups.get(r) ?? []), t]);
  }
  return Array.from(groups.values(), (members) => {
    const taskIds = members.map((t) => t.id).sort(byText);
    const links = new Set(members.flatMap(lineageKeys).filter((k) => (uses.get(k) ?? 0) > 1));
    for (const d of duplicates) if (taskIds.includes(d.a) && taskIds.includes(d.b)) links.add(`${d.kind}-duplicate:${d.a}~${d.b}`);
    return { key: digest(taskIds).slice(0, 16), taskIds, links: [...links].sort(byText) };
  }).sort((a, b) => byText(a.taskIds[0]!, b.taskIds[0]!));
}

/**
 * Groups for counting, not for splitting: tasks that share an issue, patch,
 * parent, input or prompt are one task. Two tasks from the same area of the
 * product stay distinct.
 */
export const distinctTasks = (tasks: readonly TaskManifest[], duplicates: readonly Duplicate[] = []): string[][] =>
  lineageGroups(tasks.map((t) => ({ ...t, lineage: { ...t.lineage, sourceFamily: `task ${t.id}` } })), duplicates).map((g) => g.taskIds);
