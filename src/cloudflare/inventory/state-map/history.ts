// What the product says its databases and Durable Objects went through, from
// deployment/migration-history.json.
import { DIGEST_PATTERN } from './shape.ts';
import { isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';

export interface MigrationHistory {
  /** In the order in which they are applied. */
  readonly d1: readonly { readonly name: string; readonly sha256: string }[];
  /** Durable Object classes that exist after every step, and whether each stores its state in SQLite. */
  readonly classes: ReadonlyMap<string, { readonly sqlite: boolean }>;
}

const bad = (what: string): never => { throw new Refusal('INVALID_HISTORY', what); };
const CLASS = /^[A-Za-z_$][A-Za-z0-9_$]{0,62}$/;
const only = (o: Record<string, unknown>, keys: readonly string[]): void => { if (Object.keys(o).some((k) => !keys.includes(k))) bad('there is a step or a field that is not known here'); };
const classes = (o: Record<string, unknown>, key: string): readonly string[] => {
  const v = o[key] ?? [];
  return Array.isArray(v) && v.every((c) => typeof c === 'string' && CLASS.test(c)) ? (v as string[]) : bad(`${key} must be a list of class names`);
};

/** Refuses anything it does not know. A step that is skipped would make the rest wrong. */
export function migrationHistory(source: string): MigrationHistory {
  let v: unknown;
  try { v = JSON.parse(source); } catch { bad('it is not JSON'); }
  if (!isPlainObject(v) || v['version'] !== 1) return bad('the version is not 1');
  only(v, ['version', 'd1', 'durableObjects']);
  const [files, steps] = [v['d1'], v['durableObjects'] ?? []];
  if (!Array.isArray(files) || !Array.isArray(steps)) return bad('d1 and durableObjects must be lists');
  const d1 = files.map((f: unknown) => {
    if (!isPlainObject(f)) return bad('a migration must be an object');
    only(f, ['name', 'sha256']);
    const { name, sha256 } = f;
    return typeof name === 'string' && /^[0-9A-Za-z][0-9A-Za-z._-]{0,119}$/.test(name) && typeof sha256 === 'string' && DIGEST_PATTERN.test(sha256) ? { name, sha256 } : bad('a migration needs a file name and a digest');
  });
  if (new Set(d1.map((m) => m.name)).size !== d1.length) bad('two migrations have one name');
  const now = new Map<string, { sqlite: boolean }>();
  for (const step of steps as unknown[]) {
    if (!isPlainObject(step)) return bad('a step must be an object');
    only(step, ['tag', 'new_classes', 'new_sqlite_classes', 'deleted_classes']);
    for (const c of classes(step, 'new_classes')) now.set(c, { sqlite: false });
    for (const c of classes(step, 'new_sqlite_classes')) now.set(c, { sqlite: true });
    for (const c of classes(step, 'deleted_classes')) now.delete(c);
  }
  return { d1, classes: now };
}
