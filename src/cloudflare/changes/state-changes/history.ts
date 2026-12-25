// Database migrations and Durable Object classes. Nothing here applies either.
// It decides whether a person may, and gives that person a packet. The rules are
// the product's own (scripts/deployment/history.ts); a test compares them.
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { iso, parseTime, planChange, refFor, type Binding, type ChangePlan, type Environment, type PlannerContext } from '../planner/index.ts';

export interface Migration { readonly name: string; readonly sha256: string }
export interface Finding { readonly code: string; readonly field: string }

const numberOf = (name: string): number | null => { const m = /^(\d+)_/.exec(name); return m ? Number(m[1]) : null; };
/** Two old files of the product share a number. No other pair may. */
export const HISTORIC_DUPLICATES: readonly string[] = ['0004_generation_jobs_objects.sql', '0004_scene_stage.sql'];

/** What a commit's migration files do to a recorded history, and which ones are new. */
export function compareD1(base: readonly Migration[], files: readonly Migration[]): { findings: Finding[]; additions: string[] } {
  const findings: Finding[] = [];
  const now = new Map(files.map((f) => [f.name, f.sha256]));
  const known = new Set(base.map((b) => b.name));
  const added = files.filter((f) => !known.has(f.name));
  const renamed = new Set<string>();
  for (const b of base) {
    const digest = now.get(b.name);
    if (digest === b.sha256) continue;
    const twin = digest === undefined ? added.find((f) => f.sha256 === b.sha256 && !renamed.has(f.name)) : undefined;
    if (twin) renamed.add(twin.name);
    findings.push({ code: digest !== undefined ? 'MIGRATION_EDITED' : twin ? 'MIGRATION_RENAMED' : 'MIGRATION_DELETED', field: b.name });
  }
  const newest = Math.max(-1, ...base.map((b) => numberOf(b.name) ?? -1));
  const additions = added.filter((f) => !renamed.has(f.name)).map((f) => f.name);
  for (const name of additions) { const n = numberOf(name); if (n !== null && n < newest) findings.push({ code: 'MIGRATION_ORDER', field: name }); }
  return { findings, additions };
}

const operations = (entry: unknown): string => { if (!isPlainObject(entry)) return canonicalJson(entry ?? null); const { tag: _tag, ...rest } = entry; return canonicalJson(rest); };
/** Changes of a Durable Object history that is not simply longer. */
export function compareClasses(base: readonly unknown[], candidate: readonly unknown[]): string[] {
  const same = (a: unknown, b: unknown): boolean => b !== undefined && canonicalJson(a) === canonicalJson(b);
  if (base.every((e, i) => same(e, candidate[i]))) return [];
  if (base.every((e) => candidate.some((c) => same(e, c)))) return ['DO_HISTORY_ORDER'];
  const codes = base.flatMap((e, i) => {
    const now = candidate[i];
    if (same(e, now)) return [];
    if (now === undefined) return ['DO_HISTORY_REMOVED'];
    if (operations(now) === operations(e)) return ['DO_HISTORY_TAG'];
    return (now as { tag?: unknown } | null)?.tag === (e as { tag?: unknown } | null)?.tag ? ['DO_HISTORY_OPERATION'] : ['DO_HISTORY_REMOVED'];
  });
  return [...new Set(codes)];
}

export interface ClassBinding { readonly name: string; readonly className: string; readonly worker: string; readonly storage: 'sqlite' | 'kv' }
export interface WorkerShape { /** Its own name, to tell its classes from those of others. */ readonly name?: string; readonly classes: readonly unknown[]; readonly bindings: readonly Binding[]; readonly classBindings: readonly ClassBinding[] }
export interface Compatibility {
  /** `migration`: only a full deploy can do it, no earlier version can come back, and it has its own approval. */
  readonly status: 'compatible' | 'migration' | 'incompatible';
  readonly findings: readonly string[];
  /** Versions from before this change cannot serve again. */
  readonly blocksRollback: boolean;
}
const HOLDS_DATA: ReadonlySet<string> = new Set(['d1', 'r2', 'kv', 'queue', 'durable-object']);

/** Whether a Worker can go from one shape to another without losing sight of stored data. */
export function workerCompatibility(live: WorkerShape, next: WorkerShape): Compatibility {
  const findings: string[] = compareClasses(live.classes, next.classes);
  for (const b of live.classBindings) {
    const n = next.classBindings.find((x) => x.name === b.name);
    if (!n) findings.push('CLASS_BINDING_REMOVED');
    else if (n.className !== b.className || n.worker !== b.worker) findings.push('CLASS_REPLACED');
    else if (n.storage !== b.storage) findings.push('CLASS_STORAGE_CHANGED');
  }
  for (const b of live.bindings) {
    const n = next.bindings.find((x) => x.name === b.name);
    if (!n) { if (HOLDS_DATA.has(b.type)) findings.push('DATA_BINDING_REMOVED'); } else if (n.type !== b.type) findings.push('BINDING_TYPE_CHANGED');
    else if (n.ref !== b.ref && HOLDS_DATA.has(b.type)) findings.push('DATA_LEFT_BEHIND');
  }
  const added = next.classes.length > live.classes.length;
  // A new entry may only make classes. Deleting, renaming or handing one over moves or destroys what it stores.
  if (next.classes.slice(live.classes.length).some((e) => !isPlainObject(e) || Object.entries(e).some(([k, v]) => k !== 'tag' && !(k === 'new_classes' || k === 'new_sqlite_classes' || (Array.isArray(v) && !v.length))))) findings.push('CLASS_MOVED_OR_DELETED');
  const made = new Set(next.classes.flatMap((e) => (isPlainObject(e) ? [e['new_classes'], e['new_sqlite_classes'], ...(Array.isArray(e['renamed_classes']) ? e['renamed_classes'].map((r) => (isPlainObject(r) ? [r['to']] : [])) : [])] : [])).flat());
  if (next.name !== undefined && next.classBindings.some((b) => b.worker === next.name && !made.has(b.className))) findings.push('CLASS_NOT_CREATED');
  const codes = [...new Set(findings)].sort();
  if (codes.length) return { status: 'incompatible', findings: codes, blocksRollback: true };
  return added ? { status: 'migration', findings: ['DURABLE_OBJECT_MIGRATION'], blocksRollback: true } : { status: 'compatible', findings: [], blocksRollback: false };
}

/** A backup, and the test that restored exactly that backup somewhere else. */
export type Proof =
  | { readonly ref: string; readonly kind: 'backup'; readonly databaseRef: string; readonly environment: Environment; readonly verified: boolean; readonly takenAt: string; readonly expiresAt: string; readonly appliedDigest: string }
  | { readonly ref: string; readonly kind: 'restore-test'; readonly databaseRef: string; readonly environment: Environment; readonly verified: boolean; readonly takenAt: string; readonly expiresAt: string; readonly backupRef: string };
export interface MigrationPorts extends PlannerContext {
  readonly proofs: { get(ref: string): Promise<Proof | null> };
  /**
   * `names`: what the database says it applied, in order. Its own table holds no
   * digests, so those come from the receipts of earlier migrations.
   */
  readonly applied: { names(databaseRef: string): Promise<readonly string[] | null>; recorded(databaseRef: string): Promise<readonly Migration[]> };
}
export interface MigrationInput {
  readonly databaseRef: string;
  /** The planner's handle for the history of that database. */
  readonly targetRef: string;
  readonly desiredRef: string;
  readonly snapshotRef: string;
  readonly ownerRef: string;
  readonly files: readonly Migration[];
  readonly backupRef: string;
  readonly restoreRef: string;
}
export const MIGRATION_PACKET_ID = 'sceno.cloudflare.migration-packet/v1';
export interface MigrationPacket {
  readonly schema: typeof MIGRATION_PACKET_ID;
  readonly ref: string;
  readonly databaseRef: string;
  readonly environment: Environment;
  readonly sourceCommit: string;
  readonly applied: readonly string[];
  readonly appliedDigest: string;
  readonly setDigest: string;
  readonly steps: readonly { readonly step: number; readonly name: string; readonly sha256: string }[];
  readonly backupRef: string;
  readonly restoreRef: string;
  readonly planRef: string;
  readonly planDigest: string;
  /** People who must approve this packet. Approval of a Worker release does not count. */
  readonly humans: number;
  /** The product's own script. A person runs it with their own target and intent. */
  readonly script: 'db:migrate:remote';
  readonly expiresAt: string;
}
/** The newest backup may be this old when the packet is made. */
export const MAX_BACKUP_AGE_MS = 24 * 3_600_000;

async function history(databaseRef: string, ports: MigrationPorts): Promise<Migration[]> {
  const names = await ports.applied.names(databaseRef);
  if (names === null) throw new Refusal('HISTORY_UNKNOWN', 'the applied migrations could not be read');
  const recorded = new Map((await ports.applied.recorded(databaseRef)).map((m) => [m.name, m.sha256]));
  const unproven = names.filter((n) => !recorded.has(n)).length;
  if (unproven || new Set(names).size !== names.length) throw new Refusal('HISTORY_UNPROVEN', `${unproven} applied migration(s) have no receipt, so their content is not known`);
  return names.map((name) => ({ name, sha256: recorded.get(name) as string }));
}

export async function prepareMigration(input: MigrationInput, ports: MigrationPorts): Promise<{ packet: MigrationPacket; plan: ChangePlan }> {
  const now = ports.clock.now();
  const applied = await history(input.databaseRef, ports);
  const { findings, additions } = compareD1(applied, input.files);
  const numbers = input.files.map((f) => numberOf(f.name));
  // One pair in the product's past shares a number. That very pair may, and nothing else.
  const pair = canonicalJson(input.files.filter((f) => HISTORIC_DUPLICATES.some((h) => numberOf(h) === numberOf(f.name))).map((f) => f.name).sort()) === canonicalJson([...HISTORIC_DUPLICATES].sort());
  for (const name of additions) if (!(pair && HISTORIC_DUPLICATES.includes(name)) && numbers.filter((n) => n === numberOf(name)).length > 1) findings.push({ code: 'MIGRATION_NUMBER_DUPLICATE', field: name });
  // Wrangler runs them by number, so the packet has to list them that way.
  additions.forEach((name, i) => { const [n, last] = [numberOf(name), numberOf(additions[i - 1] ?? '')]; if (n !== null && last !== null && n < last) findings.push({ code: 'MIGRATION_ORDER', field: name }); });
  if (findings.length) throw new Refusal(findings[0]?.code ?? 'MIGRATION_ORDER', findings.map((f) => `${f.code}: ${/^\d{1,9}_[A-Za-z0-9_.-]{1,200}\.sql$/.test(f.field) ? f.field : 'a file'}`));
  // What is applied must be the start of what the commit has, in the same order.
  if (applied.some((m, i) => input.files[i]?.name !== m.name)) throw new Refusal('MIGRATION_ORDER', 'the database has these migrations in another order');
  if (!additions.length) throw new Refusal('NOTHING_PENDING', 'every migration is applied');

  const appliedDigest = digestJson(applied);
  const [backup, restore] = [await ports.proofs.get(input.backupRef), await ports.proofs.get(input.restoreRef)];
  const good = (p: Proof | null, ref: string): boolean => p !== null && p.ref === ref && p.verified && p.databaseRef === input.databaseRef && parseTime(p.takenAt) <= now && parseTime(p.expiresAt) > now;
  if (!good(backup, input.backupRef) || backup?.kind !== 'backup') throw new Refusal('BACKUP_MISSING', 'there is no verified, current backup of this database');
  if (backup.appliedDigest !== appliedDigest || now - parseTime(backup.takenAt) > MAX_BACKUP_AGE_MS) throw new Refusal('BACKUP_STALE', 'the backup is older than the state that would be changed');
  if (!good(restore, input.restoreRef) || restore?.kind !== 'restore-test' || restore.backupRef !== backup.ref || parseTime(restore.takenAt) < parseTime(backup.takenAt)) throw new Refusal('RESTORE_UNTESTED', 'nobody has shown that this very backup can be restored');

  const plan = await planChange({ action: 'update', kind: 'd1.migrations', targetRef: input.targetRef, desiredRef: input.desiredRef, snapshotRef: input.snapshotRef, ownerRef: input.ownerRef }, ports);
  const desired = await ports.desired.get(input.desiredRef) as { value: { databaseRef: string; sourceCommit: string; applied: { name: string; digest: string }[] }; recoveryRef: string | null };
  const snapshot = await ports.snapshots.get(input.snapshotRef);
  const as = (list: readonly Migration[]): string => canonicalJson(list.map((m) => ({ name: m.name, digest: m.sha256 })));
  if (desired.value.databaseRef !== input.databaseRef || desired.recoveryRef !== input.restoreRef || canonicalJson(desired.value.applied) !== as(input.files) || canonicalJson(snapshot?.value?.['applied'] ?? null) !== as(applied)) {
    throw new Refusal('PLAN_MISMATCH', 'the plan is not about these files, this history and this restore test');
  }
  if (backup.environment !== plan.target.environment || restore.environment !== plan.target.environment) throw new Refusal('BACKUP_MISSING', 'the proof is from another environment');
  if (plan.risk !== 'H' || plan.dispatch !== 'review-only') throw new Refusal('PLAN_MISMATCH', 'only added migrations have a packet');
  const steps = input.files.slice(applied.length).map((m, i) => ({ step: i + 1, name: m.name, sha256: m.sha256 }));
  const body = {
    schema: MIGRATION_PACKET_ID, databaseRef: input.databaseRef, environment: plan.target.environment, sourceCommit: desired.value.sourceCommit, applied: applied.map((m) => m.name), appliedDigest, setDigest: digestJson(steps), steps,
    backupRef: backup.ref, restoreRef: restore.ref, planRef: plan.ref, planDigest: plan.digest, humans: plan.approval.humans, script: 'db:migrate:remote',
    expiresAt: iso(Math.min(parseTime(plan.expiry), parseTime(backup.expiresAt), parseTime(restore.expiresAt))),
  } as const;
  return { packet: { ...body, ref: refFor('migration', body) }, plan };
}

export type MigrationStatus = { readonly status: 'not-started' | 'partial' | 'complete' | 'diverged' | 'unknown'; readonly done: number; readonly remaining: readonly string[] };
/**
 * What the database says after a person ran the packet, or after that run broke
 * off. `partial` is not repaired here: the rest needs a new backup, packet and
 * approval, because the database is no longer the one that was approved.
 */
export async function migrationStatus(packet: MigrationPacket, ports: Pick<MigrationPorts, 'applied'>): Promise<MigrationStatus> {
  const names = await ports.applied.names(packet.databaseRef).catch(() => null);
  const all = packet.steps.map((s) => s.name);
  if (names === null) return { status: 'unknown', done: 0, remaining: all };
  const wanted = [...packet.applied, ...all];
  if (names.length < packet.applied.length || names.length > wanted.length || names.some((n, i) => n !== wanted[i])) return { status: 'diverged', done: 0, remaining: all };
  const done = names.length - packet.applied.length;
  return { status: done === 0 ? 'not-started' : done === all.length ? 'complete' : 'partial', done, remaining: all.slice(done) };
}
