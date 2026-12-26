/** Finds hidden answers and canaries in anything a producer could read or wrote. Findings name the place, never the secret. */
import { byText } from './check.ts';
import { normaliseText } from './lineage.ts';
import type { Expected, Vault } from './oracle.ts';

/** Shorter answers occur by chance, so a search for them proves nothing. They are reported as unchecked. */
export const MIN_SEARCHABLE = 12;

export interface VisibleText {
  where: string;
  text: string;
}
export interface Exposure {
  leaks: { taskId: string; where: string }[];
  canary: string[];
  unchecked: string[];
}

const compact = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Forms a canary survives in: case and separators changed, hex- or base64-encoded at any byte offset. */
function canaryNeedles(canary: string): string[] {
  const token = compact(canary).replace(/^scenocanary/, '');
  const base64 = [0, 1, 2].map((pad) => {
    const b = Buffer.concat([Buffer.alloc(pad), Buffer.from(canary)]).toString('base64').replace(/=+$/, '');
    return compact(b.slice(pad ? 4 : 0, -4));
  });
  return [token, Buffer.from(canary).toString('hex'), ...base64];
}

function answerTexts(x: Expected): string[] {
  switch (x.kind) {
    case 'exact': return [x.answer];
    case 'set': return x.answers;
    // Numbers, thresholds and decisions are too short or too common to search for.
    default: return [];
  }
}

export function findExposure(vault: Vault, visible: readonly VisibleText[]): Exposure {
  const places = visible.map((v) => ({ where: v.where, norm: normaliseText(v.text), compact: compact(v.text) }));
  const leaks: Exposure['leaks'] = [], unchecked = new Set<string>();
  for (const a of vault.answers) {
    const texts = answerTexts(a.expected).map(normaliseText);
    if (!texts.length) unchecked.add(a.taskId);
    for (const t of texts) {
      if (t.length < MIN_SEARCHABLE) { unchecked.add(a.taskId); continue; }
      for (const p of places) if (p.norm.includes(t) && !leaks.some((l) => l.taskId === a.taskId && l.where === p.where)) leaks.push({ taskId: a.taskId, where: p.where });
    }
  }
  const needles = canaryNeedles(vault.canary);
  return {
    leaks: leaks.sort((x, y) => byText(x.taskId, y.taskId) || byText(x.where, y.where)),
    canary: places.filter((p) => needles.some((n) => p.compact.includes(n))).map((p) => p.where).sort(byText),
    unchecked: [...unchecked].sort(byText),
  };
}
