// What the judge of #344 says about edits of this request. The conditions were written from the request, and the judge
// does not know which edit the planner, the rail or a person gave.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { digestJson } from '../../../src/core/digest.ts';
import { fixture, type GalleryScene } from './gallery.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
interface Body { id: string; kind: string; at: number[]; size: number[]; locked?: boolean }
interface Control { readonly id: string; readonly what: string; readonly ops: readonly unknown[]; readonly verdict: string; readonly code: string | null }
export const conditions = JSON.parse(readFileSync(`${root}${fixture.outcome}`, 'utf8')) as { cases: [{ scene: { id: string; revision: number; bounds: number[]; objects: Body[] } }]; answers: Control[] };
export interface Judged { readonly verdict: string; readonly layer: string | null; readonly code: string | null; readonly conditions: readonly { kind: string; value: number | null; holds: boolean | null }[] }
export interface Outcome { readonly edit: Judged; readonly controls: readonly { readonly id: string; readonly verdict: string; readonly code: string | null }[] }

/** Whether the judge has the same bodies before it as the product. */
export function sameScene(s: GalleryScene): boolean {
  const { scene } = conditions.cases[0], xyz = (v: unknown): number[] => { const { x, y, z } = v as { x: number; y: number; z: number }; return [x, y, z]; };
  const theirs = s.objects.map((o) => { const z = o['size'] as { width: number; depth: number; height: number }; return { id: o.id, kind: o['kind'], at: xyz(o['position']), size: [z.width, z.depth, z.height], locked: o['locked'] === true, turned: xyz(o['rotation']).some(Boolean) }; });
  return scene.id === s.id && scene.revision === s.revision && digestJson(scene.bounds) === digestJson([s.bounds.width, s.bounds.depth, s.bounds.height]) && digestJson(theirs) === digestJson(scene.objects.map((o) => ({ ...o, locked: o.locked === true, turned: false })));
}
export function judgeEdit(python: string, ops: readonly unknown[]): Outcome {
  const r = spawnSync(python, ['-m', 'scenographist_ml.evaluation.judge_edits', `${root}${fixture.outcome}`], { input: JSON.stringify([ops, ...conditions.answers.map((a) => a.ops)]), encoding: 'utf8', env: { ...process.env, PYTHONPATH: `${root}ml/src` } });
  if (r.status !== 0) throw new Error(`the judge failed: ${r.stderr.slice(-2000)}`);
  const [edit, ...rest] = JSON.parse(r.stdout) as Judged[];
  return { edit: edit!, controls: conditions.answers.map(({ id }, i) => ({ id, verdict: rest[i]!.verdict, code: rest[i]!.code })) };
}
/** Everything that keeps the judgement from counting. */
export function outcomeProblems(o: Outcome): string[] {
  const wrong = conditions.answers.filter((a) => { const c = o.controls.find((x) => x.id === a.id); return c?.verdict !== a.verdict || c.code !== a.code; }).map((a) => `the judge is wrong about ${a.id}`);
  return [...(o.edit.verdict === 'right' && o.edit.conditions.length > 0 && o.edit.conditions.every((c) => c.holds === true) ? [] : [`the scene is not what was asked for: ${o.edit.code}`]), ...wrong];
}
