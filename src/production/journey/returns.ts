/**
 * A deliverable that comes back, compared with the take that was sent and
 * with the design as it is now. Newer work always stays: a value that
 * changed on both sides is a conflict for a person, never an overwrite.
 */
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import { CHECKS, runOne, type Context } from './checks.ts';
import type { Decision, Field, JourneyScene, Take, Thing } from './contract.ts';
import { differences, freeze, pathOf, requireFrozen } from './takes.ts';

export interface Returned {
  /** The digest of the take that was sent out. */
  readonly sent: string;
  /** The application that wrote it. Null when it does not say. */
  readonly by: { readonly name: string; readonly version: string } | null;
  readonly rows: readonly { readonly id: string | null; readonly fields: Readonly<Partial<Record<Field, unknown>>>; readonly asset?: string | null; readonly deleted?: boolean }[];
}
export type RowState = 'ready' | 'unchanged' | 'keep-current' | 'conflict' | 'hold' | 'reject';
export interface Finding { readonly path: string; readonly state: RowState; readonly why: string; readonly sent?: unknown; readonly current?: unknown; readonly returned?: unknown }
export interface Preview { readonly sent: string; readonly current: string; readonly returned: string; readonly findings: readonly Finding[]; readonly decision: Decision }

const FIELDS: readonly Field[] = ['name', 'position', 'rotation', 'size', 'material'];
/** Within a micrometre or a millionth of a degree: what writing a number to a file can do to it. */
const same = (a: unknown, b: unknown) => (Array.isArray(a) && Array.isArray(b) && a.length === b.length ? a.every((x, k) => Math.abs(x - b[k]) <= 1e-6) : a === b);
const valid = (f: Field, v: unknown) => (f === 'name' ? typeof v === 'string' && v.length > 0 : f === 'material' ? v === null || (typeof v === 'string' && v.length > 0) : Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) && (f !== 'size' || v.every((x) => x > 0)));

export function previewReturn(sent: Take, current: Take, back: Returned, guarded: readonly string[] = []): Preview {
  requireFrozen(sent); requireFrozen(current);
  if (back.sent !== sent.digest) throw new Refusal('WRONG_TAKE', 'this does not answer the take that was sent');
  if (sent.scene.id !== current.scene.id || current.scene.revision < sent.scene.revision) throw new Refusal('STALE_TAKE', 'the current design is another one or older than the take that was sent');
  const findings: Finding[] = [], was = new Map(sent.scene.things.map((t) => [t.id, t])), now = new Map(current.scene.things.map((t) => [t.id, t])), count = new Map<string | null, number>();
  for (const r of back.rows) count.set(r.id, (count.get(r.id) ?? 0) + 1);
  if (!back.by) findings.push({ path: '', state: 'hold', why: 'it does not say which application wrote it' });
  back.rows.forEach((r, i) => {
    const path = r.id ? `things.${r.id}` : `row ${i + 1}`, a = r.id ? was.get(r.id) : undefined, b = r.id ? now.get(r.id) : undefined, stop = (why: string, state: RowState = 'hold') => { findings.push({ path, state, why }); };
    if (!r.id) return stop('it lost its id');
    if (count.get(r.id)! > 1) return stop('the id arrived more than once');
    if (!a) return stop('it was not in the take that was sent');
    if (!b) return stop('it has been removed since');
    if (r.deleted) return stop('a deletion needs its own review');
    if (r.asset !== undefined && r.asset !== a.asset) return stop(`it brings ${r.asset ?? 'no asset'} in place of ${a.asset ?? 'none'}, and nobody cleared that`, 'reject');
    for (const key of Object.keys(r.fields)) if (!FIELDS.includes(key as Field)) findings.push({ path: `${path}.${key}`, state: 'reject', why: 'this field may not come back' });
    for (const f of FIELDS) if (r.fields[f] !== undefined) {
      const at = pathOf(r.id, f), v = r.fields[f], say = (state: RowState, why: string) => findings.push({ path: at, state, why, sent: a[f], current: b[f], returned: v });
      if (!valid(f, v)) say('reject', 'the value is not usable');
      else if (same(v, b[f])) say('unchanged', 'it matches the design');
      else if (same(v, a[f])) say('keep-current', 'only the design changed');
      else if (guarded.some((g) => at === g || at.startsWith(`${g}.`))) say('reject', 'the field is protected');
      else if (!same(a[f], b[f])) say('conflict', 'both sides changed it');
      else say('ready', 'only the return changed it');
    }
  });
  for (const id of was.keys()) if (!count.has(id)) findings.push({ path: `things.${id}`, state: 'hold', why: 'it did not come back' });
  const has = (...s: RowState[]) => findings.some((f) => s.includes(f.state));
  return { sent: sent.digest, current: current.digest, returned: digestJson(back), findings, decision: has('reject') ? 'reject' : has('hold', 'conflict') ? 'hold' : 'accept' };
}

export interface Approval { readonly by: string; readonly current: string; readonly returned: string; readonly paths: readonly string[] }
/** Takes only the approved paths, and only those that nobody else has changed. The result is a new take; `undo` leads back. */
export function applyReturn(sent: Take, current: Take, back: Returned, approval: Approval, evidence: Context, guarded: readonly string[] = []): { readonly take: Take; readonly undo: readonly { readonly path: string; readonly value: unknown }[] } {
  const p = previewReturn(sent, current, back, guarded);
  if (!approval.by.trim()) throw new Refusal('NOT_APPROVED', 'nobody approved the return');
  if (approval.current !== p.current || approval.returned !== p.returned) throw new Refusal('STALE_APPROVAL', 'the approval was for another design or another file');
  if (!back.by) throw new Refusal('NO_RECEIVER', 'the return does not say which application wrote it');
  if (p.decision === 'reject') throw new Refusal('RETURN_REJECTED', p.findings.filter((f) => f.state === 'reject').map((f) => `${f.path}: ${f.why}`).join('; '));
  const wanted = new Set(approval.paths), chosen = p.findings.filter((f) => f.state === 'ready' && wanted.has(f.path));
  if (!wanted.size || chosen.length !== wanted.size) throw new Refusal('NOT_READY', 'the approval names something that cannot be taken');
  const next = freeze({ ...current.scene, revision: current.scene.revision + 1, things: current.scene.things.map((t): Thing => Object.assign({ ...t }, ...chosen.filter((f) => f.path.startsWith(`things.${t.id}.`) && FIELDS.some((k) => f.path === pathOf(t.id, k))).map((f) => ({ [f.path.slice(`things.${t.id}.`.length)]: f.returned })))) }, 'returned');
  const changed = differences(current.scene, next.scene);
  if (changed.length !== wanted.size || changed.some((c) => !wanted.has(c))) throw new Refusal('UNEXPECTED_CHANGE', changed.join(', '));
  const status = (s: JourneyScene) => new Map(CHECKS.map((c) => [c.id, runOne(c, s, evidence)])), before = status(current.scene), broke = [...status(next.scene)].filter(([id, [r]]) => r !== 'pass' && before.get(id)![0] === 'pass');
  if (broke.length) throw new Refusal('UNSAFE_APPLICATION', broke.map(([id, [, why]]) => `${id}: ${why}`).join('; '));
  return { take: next, undo: chosen.map((f) => ({ path: f.path, value: f.current })) };
}
