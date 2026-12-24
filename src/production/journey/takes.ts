/** Freezing a take, making take B from one approved change, and finding what differs. */
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { Change, Field, JourneyScene, Take, Thing } from './contract.ts';

const freezeAll = <T>(x: T): T => { if (typeof x === 'object' && x !== null && !Object.isFrozen(x)) { Object.freeze(x); Object.values(x).forEach(freezeAll); } return x; };
export function freeze(scene: JourneyScene, label: string): Take {
  const ids = scene.things.map((t) => t.id);
  if (new Set(ids).size !== ids.length || ids.some((x) => !x)) throw new Refusal('DUPLICATE_ID', 'every object needs its own id');
  const copy = freezeAll(structuredClone(scene));
  return Object.freeze({ label, digest: digestJson(copy), scene: copy });
}
export function requireFrozen(t: Take): Take { if (digestJson(t.scene) !== t.digest) throw new Refusal('TAKE_CHANGED', `take ${t.label} is not what its digest says`); return t; }

/** Every path whose value differs. Objects are found by id, so reordering them is not a change. */
export function differences(a: JourneyScene, b: JourneyScene): string[] {
  const out: string[] = [], walk = (x: unknown, y: unknown, at: string) => {
    if (typeof x !== 'object' || typeof y !== 'object' || x === null || y === null || Array.isArray(x) !== Array.isArray(y)) { if (!Object.is(x, y)) out.push(at); return; }
    if (Array.isArray(x)) { if (digestJson(x) !== digestJson(y)) out.push(at); return; }
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], at ? `${at}.${k}` : k);
  };
  const byId = (s: JourneyScene) => ({ ...s, revision: 0, things: Object.fromEntries(s.things.map((t) => [t.id, t])) });
  walk(byId(a), byId(b), '');
  return out.sort();
}
export const pathOf = (thing: string, field: Field) => `things.${thing}.${field}`;

/** Protected fields are paths such as `things.wall.size`, or a whole branch such as `film`. */
export function applyChange(a: Take, change: Change, guarded: readonly string[]): Take {
  requireFrozen(a);
  if (change.base !== a.digest) throw new Refusal('STALE_TAKE', 'the change was approved for another take');
  if (!change.approvedBy.trim()) throw new Refusal('NOT_APPROVED', 'nobody approved the change');
  const at = pathOf(change.thing, change.field), thing = a.scene.things.find((t) => t.id === change.thing);
  if (!thing) throw new Refusal('UNKNOWN_REFERENCE', `there is no ${change.thing}`);
  if (guarded.some((g) => at === g || at.startsWith(`${g}.`))) throw new Refusal('PROTECTED_FIELD', `${at} is protected`);
  const vector = change.field === 'position' || change.field === 'rotation' || change.field === 'size', v = change.to;
  if (vector ? !(Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) && (change.field !== 'size' || v.every((x) => x > 0))) : !((typeof v === 'string' && v) || (v === null && change.field === 'material'))) throw new Refusal('MALFORMED_CHANGE', `${at} cannot take that value`);
  if (digestJson(thing[change.field]) === digestJson(v)) throw new Refusal('NOTHING_CHANGED', `${at} already has that value`);
  const b = freeze({ ...a.scene, revision: a.scene.revision + 1, things: a.scene.things.map((t): Thing => (t === thing ? { ...t, [change.field]: v } : t)) }, 'B');
  const changed = differences(a.scene, b.scene);
  if (changed.length !== 1 || changed[0] !== at) throw new Refusal('UNEXPECTED_CHANGE', changed.join(', '));
  return b;
}
